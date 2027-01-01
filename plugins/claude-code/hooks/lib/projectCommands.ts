// The Projects slash commands (ticket, plan, chat, needs me, why, quiz state). Pure: the client and
// git are injected by register.ts. Reading commands never write; approving a plan and posting to
// the chat start paid agent work, so each does nothing without --yes and says first what it would do.

import { ApiError, type GitApproveClient } from "./api.ts";
import {
  chatText,
  isTicketKey,
  lineAccountText,
  needsMeText,
  planApproveConfirmText,
  planText,
  planToken,
  quizRequirementText,
  ticketKeysInBranch,
  ticketText,
  ticketWebUrl,
  unadopted,
  type TicketDetailLite,
} from "./projects.ts";

export interface ProjectCommandDeps {
  client: () => Promise<GitApproveClient>;
  repo: string | null;
  branch: string | null;
  /** The branch's GitApprove pull request, when there is one. */
  pr: () => Promise<{ id: string; number: number } | null>;
  /** git in the session's checkout; null where it cannot run. */
  git: (args: string[]) => Promise<{ exitCode: number; stdout: string } | null>;
}

const NO_TICKET =
  "No ticket found for this branch. Name one (for example PAY-12): a branch is linked to a ticket by its key in the branch name or by the ticket's pull request.";

const notFound = (e: unknown) => e instanceof ApiError && e.status === 404;

/** The ticket named, else the one of the branch: by its key, then by the branch's pull request. */
export async function findTicket(
  d: Pick<ProjectCommandDeps, "branch" | "repo" | "pr">,
  c: GitApproveClient,
  key: string | null,
): Promise<TicketDetailLite | null> {
  if (key) return c.getTicket(key.toUpperCase());
  for (const k of ticketKeysInBranch(d.branch)) {
    try {
      return await c.getTicket(k);
    } catch (e) {
      // A branch like `fix/utf-8` only looks like a key.
      if (!notFound(e)) throw e;
    }
  }
  const pr = d.repo ? await d.pr() : null;
  if (!pr) return null;
  const page = await c.listTickets({ repo: d.repo, limit: 100 });
  const hit = page.tickets.find((t) => t.pullRequests.some((p) => p.number === pr.number));
  return hit ? c.getTicket(hit.key) : null;
}

const words = (arg: string) => arg.split(/\s+/).filter(Boolean);
const takeKey = (w: string[]): string | null =>
  w[0] && isTicketKey(w[0]) ? w.shift()!.toUpperCase() : null;

const hidden = (webBase: string, key: string) =>
  `${key} was filed from outside the organization and no member has taken it on, so its text is not shown here: ${ticketWebUrl(webBase, key)}`;

/** A PR's quiz requirement, or null (none, or this key cannot read it). */
async function quizLine(c: GitApproveClient, prId: string): Promise<string | null> {
  const state = await c.getQuiz(prId).catch(() => null);
  return quizRequirementText(state?.requirement);
}

export async function ticketCommand(d: ProjectCommandDeps, arg: string): Promise<string> {
  const w = words(arg);
  const key = takeKey(w);
  if (w.length) return "Usage: /gitapprove-ticket [KEY]";
  const c = await d.client();
  const ticket = await findTicket(d, c, key);
  if (!ticket) return NO_TICKET;
  const output = await c.getTicketOutput(ticket.id).catch(() => null);
  const out = ticketText(ticket, c.baseUrl, { output, forModel: true });
  // The quiz line belongs to the branch's pull request, so only when the ticket links it.
  const pr = ticket.pullRequests.length ? await d.pr() : null;
  const quiz =
    pr && ticket.pullRequests.some((p) => p.number === pr.number) ? await quizLine(c, pr.id) : null;
  return quiz ? `${out}\n${quiz}` : out;
}

export async function planCommand(d: ProjectCommandDeps, arg: string): Promise<string> {
  const usage = "Usage: /gitapprove-plan [KEY] [approve <version> --yes]";
  const w = words(arg);
  const key = takeKey(w);
  const approve = w[0]?.toLowerCase() === "approve";
  const token = approve ? (w.slice(1).find((x) => x !== "--yes") ?? null) : null;
  const yes = approve && w.slice(1).includes("--yes");
  if (w.length && (!approve || w.slice(1).some((x) => x !== "--yes" && x !== token))) return usage;
  const c = await d.client();
  const ticket = await findTicket(d, c, key);
  if (!ticket) return NO_TICKET;
  if (unadopted(ticket)) return hidden(c.baseUrl, ticket.key);
  const page = await c.getTicketPlan(ticket.id);
  const shown = planText(ticket.key, page);
  if (!approve) return `${shown}\n\n${ticketWebUrl(c.baseUrl, ticket.key)}`;
  const plan = page.plan;
  if (!plan || plan.status !== "waiting")
    return `${ticket.key} has no plan waiting for approval.\n\n${shown}`;
  if (!ticket.may.approve) return `You cannot approve ${ticket.key}'s plan.`;
  const confirm = planApproveConfirmText(
    ticket.key,
    plan,
    page.questions.filter((q) => q.status === "open").length,
  );
  // Without --yes, or with a version that is not the one now waiting: show it, send nothing.
  if (!yes || token !== planToken(plan)) {
    const changed =
      yes && token ? `The plan changed since ${token}; nothing was sent. Read it again.\n\n` : "";
    return `${changed}${shown}\n\n${confirm}`;
  }
  await c.approveTicketPlan(ticket.id, plan.id, plan.revision);
  return `Approved ${ticket.key}'s plan (${token}). The agent is building it.\n${ticketWebUrl(c.baseUrl, ticket.key)}`;
}

export async function chatCommand(d: ProjectCommandDeps, arg: string): Promise<string> {
  // --yes counts only at the start or the end, so a message may mention it.
  let rest = arg.trim();
  let yes = false;
  const flag = /^--yes(?=\s|$)|(?:^|\s)--yes$/;
  while (flag.test(rest)) {
    rest = rest.replace(flag, "").trim();
    yes = true;
  }
  const first = /^\S*/.exec(rest)![0];
  const key = isTicketKey(first) ? first.toUpperCase() : null;
  const message = key ? rest.slice(first.length).trim() : rest;
  const c = await d.client();
  const ticket = await findTicket(d, c, key);
  if (!ticket) return NO_TICKET;
  if (!message) {
    if (unadopted(ticket)) return hidden(c.baseUrl, ticket.key);
    const page = await c.listTicketMessages(ticket.id, { limit: 100 });
    return `${chatText(ticket.key, page.messages, page.more)}\n\n${ticketWebUrl(c.baseUrl, ticket.key)}`;
  }
  if (!ticket.may.comment) return `You cannot post to ${ticket.key}'s engineering chat.`;
  if (!yes)
    return [
      `This posts to ${ticket.key}'s engineering chat under your name. A message to the agent can start it, which is billed to your organization.`,
      "",
      message,
      "",
      `To post: /gitapprove-chat ${ticket.key} ${message} --yes`,
    ].join("\n");
  await c.postTicketMessage(ticket.id, message);
  return `Posted to ${ticket.key}.\n${ticketWebUrl(c.baseUrl, ticket.key)}`;
}

export async function needsMeCommand(d: ProjectCommandDeps): Promise<string> {
  const c = await d.client();
  return needsMeText(await c.getNeedsMe(), c.baseUrl);
}

/** /gitapprove-why <file>:<line>: who wrote a line of the checked-out commit, and why. */
export async function whyCommand(d: ProjectCommandDeps, arg: string): Promise<string> {
  const usage = "Usage: /gitapprove-why <file>:<line>";
  const m = /^(.+):([1-9]\d{0,6})$/.exec(arg.trim());
  if (!m) return usage;
  if (!d.repo) return "This checkout has no GitApprove repository (no GitHub origin).";
  // `ls-files --full-name` turns a path typed from a subdirectory into the repository's path.
  const file = m[1]!.replace(/^['"]|['"]$/g, "");
  const listed = await d.git(["ls-files", "--full-name", "-z", "--", file]);
  const paths = listed?.exitCode === 0 ? listed.stdout.split("\0").filter(Boolean) : [];
  if (paths.length !== 1) return `${file} is not one tracked file in this checkout.`;
  const status = await d.git(["status", "--porcelain", "--", file]);
  if (!status || status.exitCode !== 0) return "git could not be run in this checkout.";
  // The account is for the committed file: with local edits its line numbers may not match.
  if (status.stdout.trim())
    return `${file} has uncommitted changes, so its line numbers may not match the commit. Commit or stash them first.`;
  const head = await d.git(["rev-parse", "HEAD"]);
  const oid = head?.exitCode === 0 ? head.stdout.trim() : "";
  if (!oid) return "git could not read the checked-out commit.";
  const c = await d.client();
  try {
    const { account } = await c.getLineHistory(d.repo, paths[0]!, Number(m[2]), oid);
    return lineAccountText(account, c.baseUrl);
  } catch (e) {
    if (notFound(e))
      return `GitApprove has no history for ${paths[0]} at ${oid.slice(0, 7)}. Push the commit, then ask again.`;
    throw e;
  }
}

/** /gitapprove-pr quiz: whether the quiz is required here and where you stand. */
export async function quizStateCommand(d: ProjectCommandDeps): Promise<string> {
  const pr = await d.pr();
  if (!pr) return "No GitApprove PR for this branch.";
  const c = await d.client();
  const state = await c.getQuiz(pr.id);
  return [
    quizRequirementText(state.requirement) ?? "The approval rules require no quiz here.",
    state.status === "ready"
      ? state.attemptStatus === "completed"
        ? "You finished the quiz."
        : `Your quiz is in progress (${state.answers?.length ?? 0} of ${state.total ?? 0} answered).`
      : state.status === "declined"
        ? "No quiz was generated for this head."
        : "You have not started the quiz (the pane's Quiz tab).",
  ].join("\n");
}
