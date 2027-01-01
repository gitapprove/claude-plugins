/// <reference path="../types/claude-code-shim.d.ts" />
// GitApprove Claude Code mod: wiring only. Logic lives in ./lib/*.ts (pure, tested from
// scripts/test-claude-mod.ts); every mods API call whose shape is unverified goes through
// ./cc.ts. This file imports nothing outside the plugin and no npm packages.
//
// Writes: the mod writes to GitHub or GitApprove only on a button press in the pane or on
// the /gitapprove-fix command, /gitapprove-stack queue (merges every member of the stack), and /gitapprove-merge-queue add or remove (add merges the PR into its base
// branch once the checks pass, so it must be named), and /gitapprove-fork create|pr (a fork on the git
// remote and a local git remote pointing at it, or a pull request from it, declared as written in
// this session). The poll, the guards, the band, /gitapprove-pr conflicts,
// /gitapprove-search, /gitapprove-pages, /gitapprove-alerts, /gitapprove-architecture,
// /gitapprove-automations and the Runs tab only read; the git remote hook only warns.
// /gitapprove-alert-fix commits code and opens a pull request, so it is not immediate and does
// nothing without --yes; so does /gitapprove-resolve-conflicts, whose agent commits to the PR's
// branch. /gitapprove-runs
// rerun, cancel and dispatch start or stop compute, so each is not immediate, must be named, and
// does nothing without --yes. /gitapprove-products switches the organization's products
// (billing), so it is not immediate and a switch does nothing without --yes. /gitapprove-plan
// approve starts the agent (billed) and /gitapprove-chat with a message posts under your name, so
// neither is immediate and neither writes without --yes; /gitapprove-ticket, /gitapprove-needs-me,
// /gitapprove-why and /gitapprove-pr quiz only read.

import {
  bashCommand,
  commandArgs,
  envGet,
  hostOf,
  makeFetch,
  openPane,
  passThrough,
  resolveElements,
  runArgv,
  sessionCwd,
  storeGet,
  storeSet,
  toast,
  withContext,
} from "./cc.ts";
import {
  ApiError,
  createClient,
  resolveBaseUrl,
  DEFAULT_BASE_URL,
  evidenceLogsError,
  followupError,
  isFollowupKind,
  quizError,
  redact,
  type FiledFollowup,
  type FollowupAvailability,
  type GitApproveClient,
  type LocalFile,
  type QuizState,
} from "./lib/api.ts";
import {
  chatCommand,
  needsMeCommand,
  planCommand,
  quizStateCommand,
  ticketCommand,
  whyCommand,
  type ProjectCommandDeps,
} from "./lib/projectCommands.ts";
import {
  claudeAuthor,
  conflictAgentText,
  conflictsText,
  resolveConfirmText,
  sessionLink,
  withSessionTrailer,
} from "./lib/agentWorkflow.ts";
import {
  onSameServer,
  pollDeviceSignIn,
  revokeDeviceKey,
  startDeviceSignIn,
  type DeviceSend,
  type DeviceToken,
} from "./lib/deviceLogin.ts";
import { formatEvidenceLogs, parseLogArgs } from "./lib/evidenceLogs.ts";
import { formatFixAllLog, readFixAllLog } from "./lib/fixAllLog.ts";
import {
  parseQueueArgs,
  queueAddedText,
  queueError,
  queueRemovedText,
  queueStatusText,
} from "./lib/queue.ts";
import { parseStackArgs, stackQueuedText, stackText } from "./lib/stack.ts";
import {
  parseVersionArgs,
  versionConfirmText,
  versionListText,
  versionText,
} from "./lib/versions.ts";
import {
  forkCreatedText,
  forkIdFromUrl,
  forkPrText,
  createRemoteResolver,
  forkPreviewText,
  gitHosts,
  gitNetworkUse,
  gitRemoteArgv,
  helperInstalled,
  helperMissingText,
  hostInCommand,
  parseForkArgs,
  remoteHostIn,
} from "./lib/gitRemote.ts";
import { parseSearchArgs, searchText } from "./lib/search.ts";
import { parseProductsArgs, productConfirmText, productsText } from "./lib/products.ts";
import { pagesText } from "./lib/pages.ts";
import { depAlertsText, depFixConfirmText, depFixDoneText, parseDepFixArgs } from "./lib/deps.ts";
import {
  anyRunActive,
  cancelConfirmText,
  cancelDoneText,
  jobCancelDoneText,
  jobConfirmText,
  jobRerunDoneText,
  cleanLogLine,
  dispatchConfirmText,
  dispatchDoneText,
  findJob,
  isRunsWrite,
  logPageMore,
  newLogLines,
  parseRunsArgs,
  rerunConfirmText,
  rerunDoneText,
  runDetailText,
  runsError,
  runsListText,
  runWebUrl,
  RUNS_POLL_MS,
} from "./lib/runs.ts";
import { buildContext, shouldEnrich } from "./lib/enrich.ts";
import {
  collectLocalFiles as collectLocal,
  discoverUntracked as discoverUntrackedFiles,
  refreshGitInfo,
  skipText,
  type GitInfo,
} from "./lib/collect.ts";
import { byteLength, fitBody, hashFiles } from "./lib/git.ts";
import {
  classify,
  decide,
  hasForcePush,
  type CachedPrState,
  type GuardContext,
} from "./lib/guards.ts";
import {
  addNote,
  canConvertWithChunks,
  deleteNote,
  listNotes,
  normalizeNotes,
  notesKey,
  notesPrompt,
  serializeNotes,
  type Note,
} from "./lib/notes.ts";
import {
  applyQuizAnswer,
  canvasToMarkdown,
  existingFollowupLine,
  findNode,
  followupKinds,
  nodeTarget,
  quizView,
  renderPane,
  type PaneActions,
  type PaneData,
} from "./lib/pane.ts";
import {
  LIST_PAGES_BACKGROUND,
  LIST_PAGES_PANE_OPEN,
  POLL_MS,
  PollScheduler,
  PrResolutionCache,
  RUN_NOT_FOUND,
  shouldPollRun,
} from "./lib/poll.ts";
import { automationRunsText, automationsText, mapText, violationsText } from "./lib/automations.ts";
import {
  checkNotesBudget,
  normalizeNotesIndex,
  normalizeOutlineIndex,
  NOTES_INDEX_KEY,
  OUTLINE_INDEX_KEY,
  planOutlineCache,
  STORE_FULL_NOTE,
  withNotesEntry,
} from "./lib/storage.ts";
import {
  bandText,
  initialPaneState,
  paneReducer,
  type PaneAction,
  type PaneState,
  type Section,
  type Tab,
} from "./lib/state.ts";

export const PANE_ID = "gitapprove";
export { POLL_MS };

/** Reported to the approval page, and to the server with every request. */
const MOD_VERSION = "0.1.1";
/** Where a browser sign-in's key is kept, in the mod's own store. */
export const SIGN_IN_KEY = "signIn";

export const COMMANDS = [
  {
    name: "gitapprove",
    description: "Open the GitApprove review pane for this branch's PR (or a PR number)",
    immediate: true,
  },
  { name: "gitapprove-inbox", description: "GitApprove: PRs waiting on you", immediate: true },
  {
    name: "gitapprove-login",
    description: "GitApprove: sign in by approving this computer in your browser",
    immediate: false,
  },
  {
    name: "gitapprove-logout",
    description: "GitApprove: sign out, revoking the key browser sign-in made",
    immediate: false,
  },
  {
    name: "gitapprove-explain",
    description: "GitApprove: explain a review thread (thread key)",
    immediate: true,
  },
  {
    name: "gitapprove-preflight",
    description: "GitApprove: outline of your uncommitted changes",
    immediate: true,
  },
  {
    name: "gitapprove-split",
    description: "GitApprove: split status for a PR, or propose a local split",
    immediate: true,
  },
  {
    name: "gitapprove-followup",
    description:
      "GitApprove: follow-ups for a thread: <thread-key> [pr|jira|linear] [comment-node-id] (a PR commits code)",
    immediate: false,
  },
  {
    name: "gitapprove-evidence-logs",
    description:
      "GitApprove: evidence run logs for this PR: [base|head] [install|run|egress] (default head run)",
    immediate: true,
  },
  {
    name: "gitapprove-evidence-run",
    description:
      "GitApprove: run evidence on the newest commit of this branch's PR (uses evidence time; needs --yes)",
    immediate: false,
  },
  {
    name: "gitapprove-fix",
    description:
      "GitApprove: run fix-all on this branch's PR (commits to the PR branch); `log` prints what the run started here did",
    immediate: false,
  },
  {
    name: "gitapprove-ai-review",
    description: "GitApprove: AI review of this branch's PR (billed, posts comments; needs --yes)",
    immediate: false,
  },
  {
    name: "gitapprove-merge-queue",
    description:
      "GitApprove merge queue for this branch's PR: [status|add|remove] (add merges the PR once the checks pass)",
    immediate: false,
  },
  {
    name: "gitapprove-version",
    description:
      "GitApprove: a different version of this branch's PR: [list|new <preset or instructions>|build <id>|stop <id>|close <id> original|version] (writes ask for --yes)",
    immediate: false,
  },
  {
    name: "gitapprove-stack",
    description:
      "GitApprove stack of this branch's PR: [status|queue] (queue merges every member of the stack once it passes)",
    immediate: false,
  },
  {
    name: "gitapprove-runs",
    description:
      "GitApprove Actions runs of this branch: [list|view <n>|logs <job>|rerun <n>|cancel <n>|rerun-job <job>|cancel-job <job>|dispatch <workflow>] (every write asks for --yes)",
    immediate: false,
  },
  {
    name: "gitapprove-fork",
    description:
      "GitApprove: fork this repository on the git remote for this session and add a git remote for it, or open a pull request from the fork's branch: [create | pr <title>]",
    immediate: false,
  },
  {
    name: "gitapprove-search",
    description:
      "GitApprove: search the org's code, symbols, repositories or PRs: <query> [--type code|symbol|repo|pr] [--repo owner/name] [--regex] [--cursor c]",
    immediate: true,
  },
  {
    name: "gitapprove-architecture",
    description:
      "GitApprove: architecture rule violations on this repository's default branch, or `map` for its architecture map (read only)",
    immediate: true,
  },
  {
    name: "gitapprove-automations",
    description:
      "GitApprove: the organization's automations, or one's runs: [automation id] (read only)",
    immediate: true,
  },
  {
    name: "gitapprove-pages",
    description:
      "GitApprove Pages: this repository's site (address, visibility, current deployment) and the preview of this branch's PR (read only)",
    immediate: true,
  },
  {
    name: "gitapprove-products",
    description:
      "GitApprove: the organization's products and prices: [status | <product> on|off] (on and off change billing and need --yes)",
    immediate: false,
  },
  {
    name: "gitapprove-alerts",
    description: "GitApprove: this repository's open dependency alerts (read only)",
    immediate: true,
  },
  {
    name: "gitapprove-alert-fix",
    description:
      "GitApprove: fix a dependency alert, or all fixable alerts in one manual run: <number>|all --yes (commits code and opens pull requests)",
    immediate: false,
  },
  {
    name: "gitapprove-pr",
    description:
      "GitApprove: this branch's PR: conflicts (the files that conflict with the base branch) or quiz (the quiz requirement); read only",
    immediate: true,
  },
  {
    name: "gitapprove-resolve-conflicts",
    description:
      "GitApprove: have the agent resolve this branch's PR conflicts and commit the merge: --yes to start (billed), status to see how it goes",
    immediate: false,
  },
  {
    name: "gitapprove-ticket",
    description:
      "GitApprove: this branch's ticket, or [KEY]: status, agent, output verdict, quiz (read only)",
    immediate: true,
  },
  {
    name: "gitapprove-plan",
    description:
      "GitApprove: a ticket's plan: [KEY] [approve <version> --yes] (approving starts the agent, which is billed)",
    immediate: false,
  },
  {
    name: "gitapprove-chat",
    description:
      "GitApprove: a ticket's engineering chat: [KEY] [message --yes] (posting can start the agent)",
    immediate: false,
  },
  {
    name: "gitapprove-needs-me",
    description: "GitApprove: what only you can do now (read only)",
    immediate: true,
  },
  {
    name: "gitapprove-why",
    description:
      "GitApprove: who wrote a line and why: <file>:<line> (ticket, decision, messages; read only)",
    immediate: true,
  },
] as const;

interface PrState {
  id: string;
  number: number;
  title: string;
  repo: string | null;
  branch: string | null;
  headSha: string | null;
  ciStatus: string | null;
  unresolved: number | null;
  awaitingYou: number | null;
}

export function register(on: CcOn): void {
  // ---- module state (one module instance per Claude Code process) ----
  let ui: PaneState = initialPaneState();
  let git: GitInfo = { cwd: null, repo: null, branch: null, defaultBranch: null, isRepo: false };
  let current: PrState | null = null;
  let client: GitApproveClient | null = null;
  let clientError: string | null = null;
  let envSecrets: (string | undefined)[] = [];
  let idCounter = 0;
  let pollStarted = false;
  let polling = false;
  const now = () => Date.now();
  const sched = new PollScheduler(now);
  const resolver = new PrResolutionCache(now);
  let fixAllPrId: string | null = null;
  let fixAllSince = 0;
  let quizChecking = false; // one answer in flight at a time (a double press sends one)
  let helperWarned = false; // the missing credential helper is pointed out once per session
  let helperChecking = false;
  const data: PaneData = {
    hasApiKey: false,
    hasGithubToken: false,
    webBase: DEFAULT_BASE_URL,
    repo: null,
    branch: null,
    currentPrId: null,
    queue: null,
    pr: null,
    chunks: null,
    risk: null,
    burn: null,
    guidance: null,
    criteria: null,
    deps: null,
    evidence: null,
    logs: null,
    inbox: null,
    explain: null,
    fixAll: null,
    followup: null,
    quiz: { prId: null, state: null, choice: null, last: null },
    split: null,
    splitConfirm: false,
    splitMessage: null,
    preflight: null,
    runs: null,
    prActions: null,
    local: {
      outline: null,
      files: [],
      skipped: [],
      note: null,
      untracked: [],
      includeUntracked: false,
      includeSensitive: false,
      baseBranch: null,
    },
    expanded: [],
    selectedNode: null,
    notes: [],
    notice: null,
  };

  const dispatch = (a: PaneAction) => {
    ui = paneReducer(ui, a);
  };
  const activePrId = () => ui.selectedPrId ?? current?.id ?? null;
  const errText = (e: unknown) =>
    e instanceof ApiError
      ? e.message
      : redact(e instanceof Error ? e.message : "Something went wrong.", envSecrets);
  const invalidate = (io: CcApi) => {
    try {
      void io.ui.invalidate("ui.render");
    } catch {
      // not drawable
    }
  };

  async function getClient(io: CcApi): Promise<GitApproveClient | null> {
    if (client) return client;
    const [envKey, token, base] = await Promise.all([
      envGet(io, "GITAPPROVE_API_KEY"),
      envGet(io, "GITAPPROVE_GITHUB_TOKEN"),
      envGet(io, "GITAPPROVE_BASE_URL"),
    ]);
    // GITAPPROVE_API_KEY wins over the browser sign-in.
    const key = envKey ?? (await storedKey(io, base));
    envSecrets = [key, token];
    data.hasApiKey = !!key;
    data.hasGithubToken = !!token;
    try {
      client = createClient({
        fetch: makeFetch(io),
        baseUrl: base,
        apiKey: key,
        githubToken: token,
        clientName: `gitapprove-claude-code/${MOD_VERSION}`,
      });
      data.webBase = client.baseUrl;
      clientError = null;
    } catch (e) {
      clientError = errText(e);
      client = null;
    }
    return client;
  }
  async function need(io: CcApi): Promise<GitApproveClient> {
    const c = await getClient(io);
    if (!c) throw new ApiError(0, clientError ?? "GitApprove client is not available.");
    return c;
  }

  // ---- sign-in by browser approval (/gitapprove-login) ----
  type SignIn = { apiKey: string; baseUrl: string; org: string; expiresAt: number | null };
  const storedSignIn = async (io: CcApi): Promise<SignIn | null> => {
    const v = (await storeGet(io, SIGN_IN_KEY)) as Partial<SignIn> | null | undefined;
    return v && typeof v.apiKey === "string" && typeof v.baseUrl === "string"
      ? (v as SignIn)
      : null;
  };
  /** A stored key is used only with the server that issued it. */
  const storedKey = async (io: CcApi, base: string | undefined): Promise<string | undefined> => {
    const saved = await storedSignIn(io);
    try {
      return saved && saved.baseUrl === resolveBaseUrl(base) ? saved.apiKey : undefined;
    } catch {
      return undefined; // a bad base URL: createClient says so
    }
  };
  const sendOver =
    (io: CcApi): DeviceSend =>
    async (url, body) => {
      const res = await makeFetch(io)(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      return {
        status: res.status,
        text: await res.text(),
        retryAfterSeconds: Number(res.headers?.get("retry-after")) || undefined,
      };
    };
  const hostWord = async (io: CcApi, argv: string[]): Promise<string> => {
    const out = await runArgv(io, argv, null).catch(() => null);
    return out?.exitCode === 0 ? out.stdout.trim() : "";
  };
  let waiting: { cancel(): void } | null = null;
  const stopWaiting = () => {
    waiting?.cancel();
    waiting = null;
  };

  async function signIn(io: CcApi): Promise<string> {
    stopWaiting();
    const base = resolveBaseUrl(await envGet(io, "GITAPPROVE_BASE_URL"));
    const [host, system] = await Promise.all([
      hostWord(io, ["hostname"]),
      hostWord(io, ["uname", "-sm"]),
    ]);
    const send = sendOver(io);
    const started = await startDeviceSignIn(send, base, {
      clientId: "gitapprove-claude-code",
      clientVersion: MOD_VERSION,
      deviceName: host || "this computer",
      platform: system || "Windows",
    });
    if (!(await envGet(io, "SSH_CONNECTION")) && onSameServer(started.link, base)) {
      const opener = !system
        ? ["rundll32", "url.dll,FileProtocolHandler", started.link]
        : [system.startsWith("Darwin") ? "open" : "xdg-open", started.link];
      void runArgv(io, opener, null).catch(() => undefined); // the link is in the reply either way
    }
    // The wait outlasts this command: one poll per interval until it is settled.
    let interval = started.intervalSeconds;
    let waited = 0;
    let pause = 0;
    let busy = false;
    const step = async () => {
      waited += 1;
      if (busy || waited * started.intervalSeconds < interval + pause) return;
      busy = true;
      waited = 0;
      pause = 0;
      try {
        const poll = await pollDeviceSignIn(send, base, started, interval);
        if (poll.state === "wait") {
          interval = poll.intervalSeconds;
          pause = poll.pauseSeconds ?? 0;
          return;
        }
        stopWaiting();
        if (poll.state === "failed") return toast(io, `GitApprove: ${poll.message}`);
        await finishSignIn(io, base, poll.token);
      } finally {
        busy = false;
      }
    };
    waiting = io.clock.every(started.intervalSeconds * 1000, () => {
      void step().catch(() => undefined);
    }) as { cancel(): void };
    return `To sign in, open ${started.link}\nand check the code there is ${started.userCode}. Approve it within ${Math.ceil(started.expiresInSeconds / 60)} minutes; a pop-up here confirms it. Then run /gitapprove to open the pane.`;
  }

  async function finishSignIn(io: CcApi, base: string, token: DeviceToken) {
    const previous = await storedSignIn(io);
    const saved: SignIn = {
      apiKey: token.key,
      baseUrl: base,
      org: token.org.slug,
      expiresAt: token.expiresAt,
    };
    if (!(await storeSet(io, SIGN_IN_KEY, saved))) {
      await revokeDeviceKey(sendOver(io), base, token.key);
      return toast(io, "GitApprove: the sign-in could not be saved, so its key was revoked.");
    }
    if (previous && previous.apiKey !== token.key)
      await revokeDeviceKey(sendOver(io), previous.baseUrl, previous.apiKey);
    client = null;
    await getClient(io);
    startPolling(io);
    invalidate(io);
    toast(io, `GitApprove: signed in to ${token.org.slug}. Run /gitapprove to open the pane.`);
  }

  async function signOut(io: CcApi): Promise<string> {
    stopWaiting();
    const saved = await storedSignIn(io);
    const env = await envGet(io, "GITAPPROVE_API_KEY");
    const still = env ? " GITAPPROVE_API_KEY is set, so that key is still used." : "";
    if (!saved) return `No browser sign-in to remove.${still}`;
    const why = await revokeDeviceKey(sendOver(io), saved.baseUrl, saved.apiKey);
    await io.store.delete(SIGN_IN_KEY);
    client = null;
    invalidate(io);
    return why
      ? `Removed the stored key, but could not revoke it (${why}). Revoke it at ${saved.baseUrl}/account#api-keys (as an outside collaborator, ${saved.baseUrl}/shared).${still}`
      : `Signed out: the key was revoked and removed.${still}`;
  }

  // ---- git (read-only commands) ----
  let remoteLookup: (
    id: string,
  ) => Promise<{ repoFullName: string; cloneUrl: string | null }> = async () => {
    throw new Error("no client");
  };
  const resolveRemote = createRemoteResolver((id) => remoteLookup(id), now);
  const run = (io: CcApi) => (argv: string[], cwd: string | null) => runArgv(io, argv, cwd);
  async function refreshGit(io: CcApi, full: boolean): Promise<GitInfo> {
    const cwd = git.cwd ?? (await sessionCwd(io));
    // A checkout of a repository on GitApprove's git remote has no GitHub origin: its remote's
    // ids are looked up (clone-url route) once and remembered.
    const hosts = gitHosts(await envGet(io, "GITAPPROVE_GIT_HOST").catch(() => undefined));
    remoteLookup = async (id) => (await need(io)).getCloneUrl(id);
    git = await refreshGitInfo(run(io), cwd, git, full, { hosts, resolve: resolveRemote });
    if (git.isRepo) {
      data.repo = git.repo;
      data.branch = git.branch;
    }
    return git;
  }

  /** What the Projects commands need about the checkout and its pull request. */
  async function projectDeps(io: CcApi): Promise<ProjectCommandDeps> {
    await refreshGit(io, false).catch(() => undefined);
    syncCurrent();
    const { repo, branch } = git;
    return {
      client: () => need(io),
      repo,
      branch,
      // The poll's answer, else one lookup: asked only by the commands that need the PR.
      pr: async () => {
        if (current) return { id: current.id, number: current.number };
        if (!repo || !branch) return null;
        const c = await need(io);
        const pr = await c.findPrForBranch(repo, branch, LIST_PAGES_PANE_OPEN).catch(() => null);
        return pr ? { id: pr.id, number: pr.number } : null;
      },
      git: async (args) =>
        git.cwd ? await run(io)(["git", ...args], git.cwd).catch(() => null) : null,
    };
  }

  // ---- notes ----
  async function loadNotes(io: CcApi) {
    if (!git.repo || !git.branch) {
      data.notes = [];
      return;
    }
    const raw = await storeGet(io, notesKey(git.repo, git.branch));
    data.notes = listNotes(normalizeNotes(raw), git.repo, git.branch);
  }

  // ---- loading data per tab ----
  async function section<T>(
    io: CcApi,
    name: Section,
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    dispatch({ type: "loading", section: name });
    invalidate(io);
    try {
      const r = await fn();
      dispatch({ type: "loaded", section: name });
      return r;
    } catch (e) {
      dispatch({ type: "failed", section: name, error: errText(e) });
      return undefined;
    } finally {
      invalidate(io);
    }
  }

  /** Re-read the open follow-up panel (after a refresh or a filing); a failure closes nothing. */
  async function reloadFollowup(c: GitApproveClient, id: string) {
    const open = data.followup;
    if (!open) return;
    try {
      const availability = await c.getThreadFollowup(id, open.key);
      if (data.followup?.key === open.key)
        data.followup = { key: open.key, availability, confirm: null };
    } catch (e) {
      throw followupError(e);
    }
  }

  /** Keep a pick and the feedback on screen only while the attempt is the same one. */
  function setQuizState(id: string, state: QuizState) {
    const same = data.quiz.prId === id && data.quiz.state?.attemptId === state.attemptId;
    data.quiz = {
      prId: id,
      state,
      choice: same ? data.quiz.choice : null,
      last: same ? data.quiz.last : null,
    };
  }

  async function loadPr(io: CcApi, name: Section) {
    const id = activePrId();
    if (!id) {
      data.pr = null;
      return;
    }
    await section(io, name, async () => {
      const c = await need(io);
      const [
        pr,
        chunks,
        risk,
        burn,
        guidance,
        evidence,
        criteria,
        ciTier,
        deps,
        depSummary,
        attestations,
        prActions,
        mergeRequirements,
      ] = await Promise.all([
        c.getPr(id),
        c.getChunks(id).catch(() => null),
        c.getChunkRisk(id).catch(() => null),
        c.getCiBurn(id).catch(() => null),
        c.getGuidance(id).catch(() => null),
        c.getEvidence(id).catch(() => null),
        c.getAcceptanceCriteria(id).catch(() => null),
        c.getCiTier(id).catch(() => null),
        c.getPrDependencies(id).catch(() => null),
        c.getDependencySummary(id).catch(() => null),
        c.getPrAttestations(id).catch(() => null),
        c.getPrActions(id).catch(() => null),
        c.getMergeRequirements(id).catch(() => null),
      ]);
      // Alerts are the repository's: a key without secret-scanning:read, or a role below
      // maintain, shows nothing.
      data.secretAlerts = pr.repoFullName
        ? await c.countOpenSecretAlerts(pr.repoFullName).catch(() => null)
        : null;
      // A key without code-scanning:read shows nothing.
      data.codeScanning = await c.getPrCodeScanning(id).catch(() => null);
      data.mergeRequirements = mergeRequirements;
      data.pr = pr;
      data.chunks = chunks;
      data.risk = risk;
      data.burn = burn;
      data.guidance = guidance;
      data.evidence = evidence;
      data.criteria = criteria;
      data.ciTier = ciTier;
      data.deps = deps;
      data.depSummary = depSummary;
      data.attestations = attestations;
      data.prActions = prActions;
    });
  }

  async function loadTab(io: CcApi, tab: Tab) {
    await getClient(io);
    switch (tab) {
      case "queue":
        await section(io, "queue", async () => {
          data.queue = await (await need(io)).getAwaiting();
        });
        break;
      case "pr":
      case "checks":
        await loadPr(io, tab);
        break;
      case "threads": {
        const id = activePrId();
        if (!id) break;
        await section(io, "threads", async () => {
          const c = await need(io);
          data.inbox = await c.getInbox(id, ui.filter);
          await reloadFollowup(c, id);
        });
        break;
      }
      case "split": {
        const id = activePrId();
        if (!id) break;
        if (!data.pr || data.pr.id !== id) await loadPr(io, "split");
        await section(io, "split", async () => {
          data.split = await (await need(io)).getSplit(id);
        });
        break;
      }
      case "local":
        await loadNotes(io);
        await discoverUntracked(io);
        break;
      case "runs":
        await section(io, "runs", () => fetchRuns(io));
        ensureRunsTimer(io);
        break;
      case "quiz": {
        const id = activePrId();
        if (!id) break;
        if (!data.pr || data.pr.id !== id) await loadPr(io, "quiz");
        await section(io, "quiz", async () => {
          let state;
          try {
            state = await (await need(io)).getQuiz(id);
          } catch (e) {
            throw quizError(e);
          }
          setQuizState(id, state);
        });
        break;
      }
    }
    invalidate(io);
  }

  // ---- Actions runs (read-only here; the writes are /gitapprove-runs commands) ----
  const runsSched = new PollScheduler(now);
  let runsTimerStarted = false;
  let runsReading = false;
  /** Read the current branch's runs, and the jobs of the latest one, into the Runs tab. */
  async function fetchRuns(io: CcApi): Promise<void> {
    const c = await need(io);
    const g = await refreshGit(io, false);
    if (!g.isRepo || !g.repo || !g.branch) {
      data.runs = null;
      return;
    }
    const repo = g.repo;
    const branch = g.branch;
    try {
      const list = await c.listRuns(repo, { branch, limit: 20 });
      const first = list.runs[0];
      const latest = first ? await c.getRun(repo, first.number).catch(() => null) : null;
      if (git.repo !== repo || git.branch !== branch) return; // the branch moved while we waited
      data.runs = { repo, branch, list, latest, at: now() };
      runsSched.success();
    } catch (e) {
      throw runsError(e);
    }
  }
  /** While the Runs tab is open and a run is going, re-read every RUNS_POLL_MS; idle otherwise. */
  function ensureRunsTimer(io: CcApi) {
    if (runsTimerStarted) return;
    runsTimerStarted = true;
    try {
      void io.clock.every(RUNS_POLL_MS, () => {
        if (ui.tab !== "runs" || runsReading || !runsSched.canPoll()) return;
        if (!data.runs || !anyRunActive(data.runs.list.runs)) return;
        runsReading = true;
        void fetchRuns(io)
          .catch((e) => {
            const err = e as { status?: number; retryAfterMs?: number | null };
            runsSched.failure(err?.status ?? null, err?.retryAfterMs ?? null);
          })
          .finally(() => {
            runsReading = false;
            invalidate(io);
          });
      });
    } catch {
      runsTimerStarted = false;
    }
  }

  /** /gitapprove-runs: reads answer at once; every write needs --yes. */
  async function runsCommand(io: CcApi, arg: string): Promise<{ text: string }> {
    const parsed = parseRunsArgs(arg);
    if ("error" in parsed) return { text: parsed.error };
    // Without --yes a write only says what it would do: nothing is sent.
    if (parsed.action === "rerun" && !parsed.yes)
      return { text: rerunConfirmText(parsed.number, parsed.failedOnly) };
    if (parsed.action === "cancel" && !parsed.yes)
      return { text: cancelConfirmText(parsed.number) };
    if ((parsed.action === "rerun-job" || parsed.action === "cancel-job") && !parsed.yes)
      return { text: jobConfirmText(parsed) };
    await refreshGit(io, false).catch(() => undefined);
    if (parsed.action === "dispatch" && !parsed.yes) {
      const ref = parsed.ref ?? git.branch;
      if (!ref) return { text: "Not on a branch: name one with --ref <branch>." };
      return {
        text: dispatchConfirmText({ workflow: parsed.workflow, ref, inputs: parsed.inputs }),
      };
    }
    const repo = git.repo;
    if (!repo) return { text: "This checkout has no GitApprove repository (no GitHub origin)." };
    const c = await need(io);
    try {
      switch (parsed.action) {
        case "list": {
          const branch = parsed.all ? null : git.branch;
          const list = await c.listRuns(repo, { branch, workflow: parsed.workflow, limit: 30 });
          return { text: runsListText({ repo, branch }, list, now()) };
        }
        case "view": {
          const detail = await c.getRun(repo, parsed.number);
          if (!detail) return { text: `Run #${parsed.number} was not found.` };
          const url = runWebUrl(data.webBase, detail.run, data.repo);
          return { text: runDetailText(detail, now()) + (url ? `\n${url}` : "") };
        }
        case "logs": {
          let number = parsed.run;
          if (number === null) {
            const latest = (await c.listRuns(repo, { branch: git.branch, limit: 1 })).runs[0];
            if (!latest) return { text: `No Actions runs for ${repo} ${git.branch ?? ""}.`.trim() };
            number = latest.number;
          }
          const detail = await c.getRun(repo, number);
          if (!detail) return { text: `Run #${number} was not found.` };
          const found = findJob(detail.jobs, parsed.job);
          if ("error" in found) return { text: found.error };
          // The whole log, page by page: this text reaches the model, so it is never cut.
          const out: string[] = [
            `Run #${number} ${cleanLogLine(detail.run.workflowName)}, job ${found.job.name} (${found.job.id}), ${found.job.conclusion ?? found.job.status}`,
          ];
          let since = 0;
          for (;;) {
            const page = await c.getJobLogs(repo, found.job.id, since);
            const lines = newLogLines(page, since);
            for (const l of lines) out.push(l.text);
            if (lines.length) since = lines[lines.length - 1]!.n;
            if (!lines.length || !logPageMore(page)) break;
          }
          if (since === 0) out.push("(no log lines yet)");
          else if (!found.job.completedAt)
            out.push(`(the job is still running; ${since} lines so far)`);
          return { text: out.join("\n") };
        }
        case "rerun": {
          const r = await c.rerunRun(repo, parsed.number, parsed.failedOnly);
          return { text: rerunDoneText(parsed.number, r) };
        }
        case "cancel": {
          await c.cancelRun(repo, parsed.number);
          return { text: cancelDoneText(parsed.number) };
        }
        case "rerun-job":
        case "cancel-job": {
          let number = parsed.run;
          if (number === null) {
            const latest = (await c.listRuns(repo, { branch: git.branch, limit: 1 })).runs[0];
            if (!latest) return { text: `No Actions runs for ${repo} ${git.branch ?? ""}.`.trim() };
            number = latest.number;
          }
          const detail = await c.getRun(repo, number);
          if (!detail) return { text: `Run #${number} was not found.` };
          const found = findJob(detail.jobs, parsed.job);
          if ("error" in found) return { text: found.error };
          if (parsed.action === "rerun-job") {
            await c.rerunJob(repo, found.job.id);
            return { text: jobRerunDoneText(found.job.name, number) };
          }
          await c.cancelJob(repo, found.job.id);
          return { text: jobCancelDoneText(found.job.name, number) };
        }
        case "dispatch": {
          const ref = parsed.ref ?? git.branch;
          if (!ref) return { text: "Not on a branch: name one with --ref <branch>." };
          const r = await c.dispatchWorkflow(repo, parsed.workflow, {
            ref,
            inputs: parsed.inputs,
          });
          return { text: dispatchDoneText(parsed.workflow, ref, r.number) };
        }
      }
    } catch (e) {
      throw runsError(e, isRunsWrite(parsed));
    }
  }

  // ---- current PR state ----
  const clearCurrent = (io: CcApi | null) => {
    current = null;
    data.currentPrId = null;
    if (io) invalidate(io);
  };
  /** Drop the cached PR when the branch or repo it belongs to is no longer the checkout's. */
  const syncCurrent = () => {
    if (current && (current.branch !== git.branch || current.repo !== git.repo)) clearCurrent(null);
  };

  // ---- poll: current branch's PR, inbox counts, CI, toasts ----
  // Cheap by design (see lib/poll.ts): every 5 minutes, cached branch -> PR id, one list page,
  // backoff on 429 / errors. `paneOpen` (the user opened the pane) may read three list pages.
  async function pollOnce(io: CcApi, opts: { paneOpen?: boolean } = {}) {
    const c = await getClient(io);
    if (!c || !data.hasApiKey) return;
    if (polling || !sched.canPoll()) return; // a backoff holds for the timer, the pane and Refresh
    polling = true;
    try {
      const g = await refreshGit(io, false);
      syncCurrent();
      if (!g.isRepo || !g.repo || !g.branch) return clearCurrent(io);
      const repo = g.repo;
      const branch = g.branch;
      let res = resolver.lookup(repo, branch);
      if (res.kind === "miss") {
        const found = await c.findPrForBranch(
          repo,
          branch,
          opts.paneOpen ? LIST_PAGES_PANE_OPEN : LIST_PAGES_BACKGROUND,
        );
        if (found) resolver.setPr(repo, branch, found.id);
        else resolver.setNone(repo, branch);
        res = found ? { kind: "pr", id: found.id } : { kind: "none" };
      }
      if (res.kind !== "pr") {
        sched.success();
        return clearCurrent(io);
      }
      const id = res.id;
      const pr = await c.getPr(id); // headSha and checks are refreshed on every poll
      const prev = current && current.id === id ? current : null;
      let counts: { unresolved: number; awaitingYou: number } | null = null;
      try {
        const view = await c.getInbox(id, "all");
        counts = { unresolved: view.counts.unresolved, awaitingYou: view.counts.awaitingYou };
      } catch (e) {
        // rate limit and "gone" are handled below; anything else only loses the counts
        if (e instanceof ApiError && (e.status === 429 || e.status === 404)) throw e;
        counts = null;
      }
      if (git.branch !== branch || git.repo !== repo) return; // the branch moved while we waited
      const next: PrState = {
        id,
        number: pr.number,
        title: pr.title,
        repo,
        branch,
        headSha: pr.headSha ?? null,
        ciStatus: pr.ciStatus ?? null,
        unresolved: counts ? counts.unresolved : (prev?.unresolved ?? null),
        awaitingYou: counts ? counts.awaitingYou : (prev?.awaitingYou ?? null),
      };
      if (prev) {
        const flip = (a: string | null, b: string | null) =>
          (a === "passing" && b === "failing") || (a === "failing" && b === "passing");
        if (flip(prev.ciStatus, next.ciStatus))
          toast(
            io,
            `GitApprove: checks on PR #${next.number} turned ${next.ciStatus === "failing" ? "red" : "green"}.`,
          );
        if ((next.awaitingYou ?? 0) > (prev.awaitingYou ?? 0))
          toast(io, `GitApprove: new reply waiting on you in PR #${next.number}.`);
      }
      current = next;
      data.currentPrId = next.id;
      // keep the fix-all run status fresh (a read) until it is terminal
      if (fixAllActive()) await refreshFixAll(io);
      sched.success();
      invalidate(io);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        // the cached PR id is wrong or the PR is gone: forget it, resolve again next tick
        resolver.invalidate();
        clearCurrent(io);
      } else {
        sched.failure(
          e instanceof ApiError ? e.status : null,
          e instanceof ApiError ? (e.retryAfterMs ?? null) : null,
        );
      }
    } finally {
      polling = false;
    }
  }

  const fixAllActive = () =>
    !!data.fixAll?.runId && !!fixAllPrId && shouldPollRun(data.fixAll.status, fixAllSince, now());
  function startFixAllTracking(prId: string, run: { runId: string; status: string }) {
    fixAllPrId = prId;
    fixAllSince = now();
    data.fixAll = { runId: run.runId, status: run.status, detail: "commits land on the PR branch" };
  }

  async function refreshFixAll(io: CcApi) {
    const prev = data.fixAll;
    if (!prev?.runId || !fixAllPrId) return;
    try {
      // the route answers { run }, not the run
      const res = await (await need(io)).getFixAllRun(fixAllPrId, prev.runId);
      const status = res?.run?.status;
      data.fixAll = {
        runId: prev.runId,
        status: typeof status === "string" && status ? status : "unknown",
        detail: "",
      };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404)
        data.fixAll = { runId: prev.runId, status: RUN_NOT_FOUND, detail: "" };
      else throw e;
    }
  }

  // ---- local outline ----
  /** The untracked files, for the Local tab's toggle. */
  async function discoverUntracked(io: CcApi) {
    const g = await refreshGit(io, false);
    if (!g.isRepo) {
      data.local.untracked = [];
      return;
    }
    data.local.untracked = await discoverUntrackedFiles(run(io), g.cwd);
    data.local.baseBranch = g.defaultBranch;
  }

  async function collectLocalFiles(
    io: CcApi,
    includeUntracked: boolean,
    includeSensitive: boolean,
  ): Promise<{ files: LocalFile[]; skipped: string[]; baseSha: string | null }> {
    const g = await refreshGit(io, true);
    if (!g.isRepo) throw new Error("This directory is not a git repository.");
    const c = await collectLocal(run(io), g, includeUntracked, includeSensitive);
    data.local.untracked = c.untracked;
    data.local.baseBranch = g.defaultBranch;
    return { files: c.files, skipped: c.skipped, baseSha: c.baseSha };
  }

  async function buildOutline(io: CcApi) {
    data.local.note = "Collecting local changes…";
    await section(io, "local", async () => {
      const c = await need(io);
      const collected = await collectLocalFiles(
        io,
        data.local.includeUntracked,
        data.local.includeSensitive,
      );
      const skipped = collected.skipped;
      // Keep the whole JSON body under 3.9 MiB (the most a hook can send safely): largest first.
      const request = fitBody({
        ...(git.repo ? { repoFullName: git.repo } : {}),
        ...(collected.baseSha ? { baseSha: collected.baseSha } : {}),
        files: collected.files,
      });
      const files = request.body.files;
      skipped.push(...request.skipped.map(skipText));
      data.local.skipped = skipped;
      data.local.files = files.map((f) => ({ filename: f.filename, patch: f.patch }));
      const leftOut = request.skipped.length
        ? ` ${request.skipped.length} file(s) left out to keep the request under 3.9 MiB: ${request.skipped
            .slice(0, 3)
            .map((x) => x.filename)
            .join(", ")}${request.skipped.length > 3 ? ", …" : ""}.`
        : "";
      if (!files.length) {
        data.local.outline = null;
        data.local.note = `No local changes to outline.${leftOut}`;
        return;
      }
      const hash = hashFiles(files);
      const cacheKey = `gitapprove:outline:${hash}`;
      const cached = (await storeGet(io, cacheKey)) as
        { nodes?: unknown; diffHash?: unknown } | undefined;
      if (cached && Array.isArray(cached.nodes) && typeof cached.diffHash === "string") {
        data.local.outline = cached as never;
        data.local.note = `Outline from the local cache (same diff).${leftOut}`;
      } else {
        const outline = await c.localMatryoshka(request.body);
        data.local.outline = outline;
        data.local.note = `Outline built for ${files.length} file(s).${leftOut}`;
        // cache: at most 5 outlines and 1 MiB in all (lib/storage.ts)
        const plan = planOutlineCache(
          normalizeOutlineIndex(await storeGet(io, OUTLINE_INDEX_KEY)),
          {
            key: cacheKey,
            bytes: byteLength(JSON.stringify(outline)),
          },
        );
        if (plan.store && (await storeSet(io, cacheKey, outline))) {
          for (const old of plan.evict)
            await Promise.resolve(io.store.delete(old)).catch(() => undefined);
          await storeSet(io, OUTLINE_INDEX_KEY, plan.index);
        }
      }
      data.expanded = [];
      data.selectedNode = null;
    });
    if (ui.sections.local.error) data.local.note = null;
    await loadNotes(io);
  }

  /** Save one key's notes inside the 1 MiB cap; false (with the reason) when it did not fit. */
  async function saveNotes(
    io: CcApi,
    key: string,
    notes: Note[],
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const value = serializeNotes(notes);
    const bytes = byteLength(JSON.stringify(value));
    const index = normalizeNotesIndex(await storeGet(io, NOTES_INDEX_KEY));
    const budget = checkNotesBudget(index, key, bytes);
    if (!budget.ok) return budget;
    if (!(await storeSet(io, key, value))) return { ok: false, reason: STORE_FULL_NOTE };
    await storeSet(io, NOTES_INDEX_KEY, withNotesEntry(index, key, bytes));
    return { ok: true };
  }

  /** "Filed jira PROJ-1: <url> (thread reply posted)". */
  const followupFiledText = (f: FiledFollowup) =>
    `Filed ${f.kind}${f.externalId ? ` ${f.externalId}` : ""}${f.url ? `: ${f.url}` : ""}${f.replyPosted ? " (thread reply posted)" : ""}.`;

  // ---- actions ----
  function makeActions(io: CcApi): PaneActions {
    const notice = (m: string | null) => {
      data.notice = m;
      invalidate(io);
    };
    const write = async (
      name: Section,
      ok: string,
      fn: (c: GitApproveClient, id: string) => Promise<unknown>,
    ) => {
      const id = activePrId();
      if (!id) return notice("No PR selected.");
      const r = await section(io, name, async () => fn(await need(io), id));
      if (ui.sections[name].error === null && r !== undefined) notice(ok);
      else if (ui.sections[name].error) notice(null);
    };
    const reload = (tab: Tab) => void loadTab(io, tab);
    return {
      setTab(tab) {
        dispatch({ type: "tab", tab });
        data.splitConfirm = false;
        invalidate(io);
        reload(tab);
      },
      refresh() {
        reload(ui.tab);
        // an immediate poll (fix-all status included), unless a backoff is running
        void pollOnce(io).then(
          () => invalidate(io),
          () => undefined,
        );
      },
      selectPr(id) {
        dispatch({ type: "selectPr", prId: id });
        Object.assign(data, {
          pr: null,
          chunks: null,
          risk: null,
          burn: null,
          guidance: null,
          criteria: null,
          ciTier: null,
          deps: null,
          attestations: null,
          mergeRequirements: null,
          secretAlerts: null,
          codeScanning: null,
          evidence: null,
          logs: null,
          inbox: null,
          split: null,
          explain: null,
          followup: null,
          quiz: { prId: null, state: null, choice: null, last: null },
          preflight: null,
          splitConfirm: false,
        });
        dispatch({ type: "tab", tab: "threads" });
        invalidate(io);
        reload("threads");
      },
      setFilter(filter) {
        dispatch({ type: "filter", filter: filter as never });
        reload("threads");
      },
      reply(key, text) {
        const body = text.trim();
        if (!body) return;
        void write("threads", "Reply posted.", async (c, id) => {
          await c.replyToThread(id, key, body);
          data.inbox = await c.getInbox(id, ui.filter);
          return true;
        });
      },
      resolve(key) {
        void write("threads", "Thread resolved.", async (c, id) => {
          await c.resolveThread(id, key);
          data.inbox = await c.getInbox(id, ui.filter);
          return true;
        });
      },
      unresolve(key) {
        void write("threads", "Thread reopened.", async (c, id) => {
          await c.unresolveThread(id, key);
          data.inbox = await c.getInbox(id, ui.filter);
          return true;
        });
      },
      explain(key) {
        const id = activePrId();
        if (!id) return;
        void section(io, "threads", async () => {
          const r = await (await need(io)).explainThread(id, key);
          const md = r.explanation ? canvasToMarkdown(r.explanation) : "";
          data.explain = {
            key,
            markdown:
              md ||
              "No explanation has been generated for this thread yet. Generate it on the web.",
          };
        });
      },
      followup(key) {
        if (data.followup?.key === key) {
          data.followup = null;
          return invalidate(io);
        }
        data.followup = { key, availability: null, confirm: null };
        void write("threads", "", async (c, id) => {
          await reloadFollowup(c, id);
          return true;
        });
      },
      fileFollowup(key, commentNodeId, kind) {
        const open = data.followup;
        if (!open || open.key !== key) return;
        if (kind === "pr" && open.confirm?.commentNodeId !== commentNodeId) {
          // First press: ask. A follow-up PR commits code to a new branch.
          open.confirm = { commentNodeId };
          return notice(null);
        }
        open.confirm = null;
        const id = activePrId();
        if (!id) return notice("No PR selected.");
        void (async () => {
          const filed = await section(io, "threads", async () => {
            const c = await need(io);
            let record: FiledFollowup;
            try {
              record = await c.fileThreadFollowup(id, key, { kind, commentNodeId });
            } catch (e) {
              throw followupError(e);
            }
            // refresh the thread and the panel; the filing stands even if the refresh fails
            try {
              data.inbox = await c.getInbox(id, ui.filter);
              await reloadFollowup(c, id);
            } catch {
              // the next refresh shows it
            }
            return record;
          });
          notice(filed ? followupFiledText(filed) : null);
        })();
      },
      fixAll() {
        void write("threads", "Fix all started.", async (c, id) => {
          const r = await c.startFixAll(id);
          startFixAllTracking(id, r);
          return r;
        });
      },
      quizStart(retake) {
        void write("quiz", "", async (c, id) => {
          let state: QuizState;
          try {
            state = await c.startQuiz(id, { retake });
          } catch (e) {
            throw quizError(e);
          }
          data.quiz = { prId: id, state, choice: null, last: null };
          return true;
        });
      },
      quizChoose(display) {
        const view = data.quiz.state ? quizView(data.quiz.state, data.quiz.last) : null;
        if (view?.kind !== "question" || !Number.isInteger(display) || display < 0 || display > 3)
          return;
        data.quiz.choice = display;
        invalidate(io);
      },
      quizCheck() {
        const st = data.quiz.state;
        const choice = data.quiz.choice;
        const view = st ? quizView(st, data.quiz.last) : null;
        if (quizChecking) return;
        if (!st?.attemptId || choice === null || view?.kind !== "question") return;
        const attemptId = st.attemptId;
        const index = view.index;
        quizChecking = true;
        void write("quiz", "", async (c, id) => {
          let result;
          try {
            result = await c.answerQuiz(id, attemptId, index, choice);
          } catch (e) {
            throw quizError(e);
          }
          // the pane may have moved to another attempt or PR while the request ran
          if (data.quiz.state?.attemptId === attemptId && data.quiz.prId === id) {
            data.quiz = {
              prId: id,
              state: applyQuizAnswer(data.quiz.state, result),
              choice: null,
              last: result,
            };
          }
          return true;
        }).finally(() => {
          quizChecking = false;
        });
      },
      quizNext() {
        data.quiz.last = null;
        data.quiz.choice = null;
        invalidate(io);
      },
      evidenceLogs(side, kind) {
        const id = activePrId();
        if (!id) return;
        data.logs = { prId: id, side, kind, response: null };
        invalidate(io);
        void section(io, "pr", async () => {
          let response;
          try {
            response = await (await need(io)).getEvidenceLogs(id, side, kind);
          } catch (e) {
            throw evidenceLogsError(e);
          }
          // the pane may have moved to another PR or another pick while the request ran
          if (data.logs?.prId === id && data.logs.side === side && data.logs.kind === kind)
            data.logs = { prId: id, side, kind, response };
        });
      },
      splitPlan() {
        data.splitConfirm = false;
        void write("split", "Split planned.", async (c, id) => {
          await c.planSplit(id);
          data.split = await c.getSplit(id);
          return true;
        });
      },
      splitBuild() {
        data.splitConfirm = false;
        void write("split", "Split build queued.", async (c, id) => {
          await c.buildSplit(id);
          data.split = await c.getSplit(id);
          return true;
        });
      },
      splitPublish() {
        if (!data.splitConfirm) {
          // First press: preflight only (no writes). Refusals are shown verbatim.
          void write("split", "", async (c, id) => {
            const pre = await c.splitPreflight(id);
            data.preflight = pre;
            data.splitConfirm = pre.ok;
            data.splitMessage = pre.ok
              ? `Ready to create ${pre.pieces?.length ?? "the"} stacked PRs${pre.branches?.length ? ` (${pre.branches.join(", ")})` : ""}. Press again to confirm.`
              : null;
            return true;
          });
          return;
        }
        data.splitConfirm = false;
        void write("split", "Publish started.", async (c, id) => {
          await c.publishSplit(id);
          data.split = await c.getSplit(id);
          data.splitMessage = "Published (or publishing): see the pieces above.";
          return true;
        });
      },
      buildOutline() {
        void buildOutline(io);
      },
      toggleSensitive() {
        data.local.includeSensitive = !data.local.includeSensitive;
        invalidate(io);
      },
      toggleUntracked() {
        data.local.includeUntracked = !data.local.includeUntracked;
        // Turning untracked files off forgets the choice to send secret-looking ones.
        if (!data.local.includeUntracked) data.local.includeSensitive = false;
        invalidate(io);
      },
      toggleNode(id) {
        data.selectedNode = id;
        data.expanded = data.expanded.includes(id)
          ? data.expanded.filter((x) => x !== id)
          : [...data.expanded, id];
        invalidate(io);
      },
      addNote(text) {
        void (async () => {
          if (!git.repo || !git.branch) return notice("Not on a git branch.");
          const key = notesKey(git.repo, git.branch);
          const all = normalizeNotes(await storeGet(io, key));
          const node =
            data.selectedNode && data.local.outline
              ? findNode(data.local.outline.nodes, data.selectedNode)
              : null;
          const target = node ? nodeTarget(node) : null;
          const r = addNote(
            all,
            { repo: git.repo, branch: git.branch, file: target?.file, line: target?.line, text },
            Date.now(),
            `n${Date.now().toString(36)}${idCounter++}`,
          );
          if (!r.ok) return notice(r.reason);
          const saved = await saveNotes(io, key, r.notes);
          if (!saved.ok) return notice(saved.reason);
          await loadNotes(io);
          notice("Note saved locally.");
        })();
      },
      deleteNote(id) {
        void (async () => {
          if (!git.repo || !git.branch) return;
          const key = notesKey(git.repo, git.branch);
          const saved = await saveNotes(
            io,
            key,
            deleteNote(normalizeNotes(await storeGet(io, key)), id),
          );
          if (!saved.ok) data.notice = saved.reason;
          await loadNotes(io);
          invalidate(io);
        })();
      },
      sendNotes() {
        if (!git.repo || !git.branch || !data.notes.length) return;
        const text = notesPrompt(data.notes, {
          repo: git.repo,
          branch: git.branch,
          pr: current?.number ?? null,
        });
        try {
          void io.prompt.submit({ text });
          notice("Notes sent to Claude.");
        } catch (e) {
          notice(errText(e));
        }
      },
      convertNote(id) {
        const note = data.notes.find((n) => n.id === id);
        if (!note || !note.file) return;
        void (async () => {
          try {
            // Only the current branch's PR: the note belongs to this branch's local changes.
            await refreshGit(io, false).catch(() => undefined);
            syncCurrent();
            const cur = current;
            if (!cur) return notice("Can't convert: this branch has no PR.");
            if (activePrId() !== cur.id)
              return notice("Can't convert: the pane shows another PR, not this branch's.");
            const c = await need(io);
            // the PR's own diff, on demand: chunk ranges are the only v1 route with line numbers
            const chunks = await c.getChunks(cur.id).catch(() => null);
            const ok = canConvertWithChunks(note, chunks);
            if (!ok.ok) return notice(`Can't convert: ${ok.reason}`);
            await c.postComment(cur.id, {
              filename: note.file as string,
              ...(note.line ? { line: note.line, side: "RIGHT" as const } : {}),
              body: note.text,
            });
            if (git.repo && git.branch) {
              const key = notesKey(git.repo, git.branch);
              const saved = await saveNotes(
                io,
                key,
                deleteNote(normalizeNotes(await storeGet(io, key)), id),
              );
              await loadNotes(io);
              return notice(
                saved.ok
                  ? "Posted to GitHub as you; note removed."
                  : "Posted to GitHub as you; the local note could not be removed.",
              );
            }
            notice("Posted to GitHub as you.");
          } catch (e) {
            notice(errText(e));
          }
        })();
      },
    };
  }

  // ---- headless text ----
  function followupText(av: FollowupAvailability): string {
    if (!av.items.length) return "Nothing in this thread calls for a follow-up.";
    const out: string[] = [];
    for (const it of av.items) {
      const can = followupKinds(it, av.targets).map((k) => k.kind);
      out.push(
        `${it.isRoot ? "Root" : "Reply"} ${it.commentNodeId}${it.authorLogin ? ` by @${it.authorLogin}` : ""}: ${it.excerpt}`,
        `  can file: ${can.join(", ") || "nothing"}   filed: ${it.filed.join(", ") || "none"}`,
      );
    }
    for (const [k, why] of Object.entries(av.reasons ?? {})) out.push(`  ${k}: ${why}`);
    if (av.targets?.jira) out.push(`Jira project: ${av.targets.jira}`);
    if (av.targets?.linear) out.push(`Linear team: ${av.targets.linear}`);
    for (const f of av.existing)
      out.push(`${existingFollowupLine(f)}: ${f.url ?? "(no link)"} (comment ${f.commentNodeId})`);
    out.push("File with /gitapprove-followup <thread-key> <pr|jira|linear> [comment-node-id].");
    return out.join("\n");
  }
  function plainText(tab: Tab): string {
    const out: string[] = [];
    if (!data.hasApiKey)
      out.push("Not signed in. Run /gitapprove-login, or set GITAPPROVE_API_KEY.");
    for (const s of Object.values(ui.sections)) if (s.error) out.push(`Error: ${s.error}`);
    if (tab === "queue")
      out.push(
        ...(data.queue?.length
          ? data.queue.map(
              (p) =>
                `#${p.number} ${p.title}: ${p.awaitingYou} awaiting, ${p.unresolved} unresolved`,
            )
          : ["Nothing is waiting on you."]),
      );
    else if (tab === "threads" && data.inbox)
      out.push(
        `${data.inbox.counts.unresolved} unresolved, ${data.inbox.counts.awaitingYou} awaiting you`,
        ...data.inbox.threads.map((t) => `${t.key} ${t.path ?? ""}${t.line ? `:${t.line}` : ""}`),
      );
    else if (tab === "runs")
      out.push(
        data.runs
          ? runsListText({ repo: data.runs.repo, branch: data.runs.branch }, data.runs.list, now())
          : "No Actions runs loaded for this branch.",
      );
    else if (tab === "split" && data.split) {
      const live = data.split.real ?? data.split.virtual;
      out.push(
        live ? `Split ${live.status}: ${live.pieces.map((p) => p.title).join("; ")}` : "No split.",
      );
    } else if (data.pr) {
      out.push(
        `#${data.pr.number} ${data.pr.title} (${data.pr.state}), checks ${data.pr.ciStatus}`,
      );
      if (data.guidance) out.push(`${data.guidance.recommendation}: ${data.guidance.headline}`);
    } else out.push("No GitApprove PR for this branch.");
    return out.join("\n") || "GitApprove: nothing to show.";
  }

  // ---- guards ----
  const cachedPr = (): CachedPrState | null =>
    current
      ? {
          number: current.number,
          repo: current.repo,
          headBranch: current.branch,
          unresolved: current.unresolved,
          ciStatus: current.ciStatus,
        }
      : null;
  const cachedGuardCtx = (): GuardContext => ({
    defaultBranch: git.defaultBranch,
    currentBranch: git.branch,
    pr: cachedPr(),
  });
  async function guardContext(io: CcApi): Promise<GuardContext> {
    // Local git only (no network): the branch can change between polls.
    try {
      await refreshGit(io, false);
      syncCurrent();
    } catch {
      // use the cache
    }
    return cachedGuardCtx();
  }

  // ---- git remote: warn once when the agent's git uses it without the credential helper ----
  let gitHostsNow = gitHosts(undefined);
  const helperIsInstalled = async (io: CcApi, host: string) => {
    const out = await runArgv(io, gitRemoteArgv.credentialConfig(), git.cwd).catch(() => null);
    return out?.exitCode === 0 && helperInstalled(out.stdout, host);
  };
  async function warnIfHelperMissing(io: CcApi, command: string): Promise<void> {
    if (helperWarned || helperChecking) return;
    gitHostsNow = gitHosts(await envGet(io, "GITAPPROVE_GIT_HOST").catch(() => undefined));
    const use = gitNetworkUse(command, gitHostsNow);
    if (!use) return;
    helperChecking = true;
    try {
      let host = hostInCommand(command, gitHostsNow);
      if (!host && use === "remote") {
        const remotes = await runArgv(io, gitRemoteArgv.remotes(), git.cwd).catch(() => null);
        host = remotes?.exitCode === 0 ? remoteHostIn(remotes.stdout, gitHostsNow) : null;
      }
      if (!host || (await helperIsInstalled(io, host))) return;
      helperWarned = true;
      toast(io, helperMissingText(host));
    } finally {
      helperChecking = false;
    }
  }

  let polledByTimer = false;
  /** Start the PR poll once there is a key and a checkout. */
  function startPolling(io: CcApi) {
    if (polledByTimer || !data.hasApiKey || !git.isRepo) return;
    polledByTimer = true;
    const tick = () => void pollOnce(io).catch(() => undefined); // every POLL_MS (5 min)
    void io.clock.every(POLL_MS, tick);
    tick();
  }

  // ---- events ----
  on("session.start", async ($, e, next) => {
    const io = hostOf($);
    client = null;
    for (const c of COMMANDS) {
      try {
        void io.command.register({
          name: c.name,
          description: c.description,
          immediate: c.immediate,
        });
      } catch {
        // a command that cannot register must not stop the mod
      }
    }
    if (!pollStarted) {
      pollStarted = true;
      try {
        await getClient(io);
        await refreshGit(io, true);
        startPolling(io);
      } catch {
        // never block session start
      }
    }
    return next(e);
  }).catch(async (_$, e, next) => next(e));

  for (const c of COMMANDS) {
    on("command.run", { command: c.name }, async ($, e) => {
      const io = hostOf($);
      const arg = commandArgs(e);
      const actions = makeActions(io);
      const show = async (
        tab: Tab,
        prep?: () => Promise<void> | void,
      ): Promise<Record<string, unknown>> => {
        dispatch({ type: "tab", tab });
        await getClient(io);
        await refreshGit(io, false).catch(() => undefined);
        syncCurrent();
        await prep?.();
        const drawn = await openPane(io, PANE_ID, "GitApprove");
        // opening the pane refreshes the PR state at once (a backoff still holds) and may read
        // up to three list pages to find the branch's PR
        void pollOnce(io, { paneOpen: true }).catch(() => undefined);
        if (drawn) {
          void loadTab(io, tab);
          return {};
        }
        await loadTab(io, tab);
        return { text: plainText(tab) };
      };
      const selectArg = async () => {
        if (!arg) return;
        if (/^\d+$/.test(arg)) {
          const found = await (
            await need(io)
          )
            .findPrByNumber(Number(arg), git.repo)
            .catch(() => null);
          if (found) dispatch({ type: "selectPr", prId: found.id });
        } else dispatch({ type: "selectPr", prId: arg });
        Object.assign(data, {
          pr: null,
          chunks: null,
          risk: null,
          burn: null,
          guidance: null,
          criteria: null,
          ciTier: null,
          deps: null,
          attestations: null,
          mergeRequirements: null,
          secretAlerts: null,
          codeScanning: null,
          evidence: null,
          logs: null,
          inbox: null,
          split: null,
          quiz: { prId: null, state: null, choice: null, last: null },
        });
      };
      try {
        switch (c.name) {
          case "gitapprove-login":
            return { text: await signIn(io) };
          case "gitapprove-logout":
            return { text: await signOut(io) };
          case "gitapprove":
            return await show("pr", selectArg);
          case "gitapprove-inbox":
            return await show("queue");
          case "gitapprove-explain":
            return await show("threads", async () => {
              if (arg) actions.explain(arg);
            });
          case "gitapprove-preflight":
            return await show("local", () => actions.buildOutline());
          case "gitapprove-split":
            if (!arg && !current) {
              void io.prompt.submit({
                text: "Please propose how to split my uncommitted and unpushed work into small stacked pull requests. Show me the grouping first, and create branches and PRs only for the groups I approve.",
              });
              return { text: "Asked Claude to propose a local split." };
            }
            return await show("split", selectArg);
          case "gitapprove-followup": {
            const [key, kind, commentNodeId] = arg.split(/\s+/).filter(Boolean);
            if (!key)
              return {
                text: "Usage: /gitapprove-followup <thread-key> [pr|jira|linear] [comment-node-id]",
              };
            if (kind !== undefined && !isFollowupKind(kind))
              return { text: `Invalid kind "${kind}". Use pr, jira or linear.` };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            const c = await need(io);
            try {
              if (!kind) {
                const av = await c.getThreadFollowup(id, key, commentNodeId);
                return { text: followupText(av) };
              }
              // A ticket is filed by this command; a PR commits code, so the command is not
              // immediate (as /gitapprove-fix is) and the kind must be named.
              const filed = await c.fileThreadFollowup(id, key, { kind, commentNodeId });
              return { text: followupFiledText(filed) };
            } catch (e) {
              throw followupError(e);
            }
          }
          case "gitapprove-evidence-logs": {
            const parsed = parseLogArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            let res;
            try {
              res = await (await need(io)).getEvidenceLogs(id, parsed.side, parsed.kind);
            } catch (e) {
              throw evidenceLogsError(e);
            }
            // Whole, never cut (AGENTS.md, Model context): this text reaches the model.
            return { text: formatEvidenceLogs(res) };
          }
          case "gitapprove-evidence-run": {
            if (arg.trim() && arg.trim() !== "--yes")
              return { text: "Usage: /gitapprove-evidence-run --yes" };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            // It uses billed evidence time: without --yes it sends nothing.
            if (arg.trim() !== "--yes")
              return {
                text: "This runs evidence on the pull request's newest commit on GitApprove and uses your organization's evidence time. Run /gitapprove-evidence-run --yes to start it.",
              };
            const r = await (await need(io)).startEvidenceRun(id);
            return { text: `Evidence run ${r.runId} is queued.` };
          }
          case "gitapprove-merge-queue": {
            const parsed = parseQueueArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            const number = current?.id === id ? current.number : null;
            const c = await need(io);
            try {
              if (parsed.action === "status")
                return { text: queueStatusText(number, await c.getPrQueue(id)) };
              // add merges the PR once the checks pass and remove abandons a batch under test, so
              // neither is immediate (as /gitapprove-fix is) and the action must be named.
              if (parsed.action === "add")
                return { text: queueAddedText(number, await c.queuePr(id)) };
              const r = await c.unqueuePr(id);
              return { text: queueRemovedText(number, r.removed) };
            } catch (e) {
              throw queueError(e);
            }
          }
          case "gitapprove-version": {
            const parsed = parseVersionArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            const c = await need(io);
            if (parsed.action === "list")
              return { text: versionListText(await c.listPrVersions(id)) };
            // Every write is named and confirmed: it spends money or commits code.
            if (!parsed.yes) {
              const { budget } = await c.listPrVersions(id);
              return { text: versionConfirmText(parsed, budget) };
            }
            if (parsed.action === "new") {
              const r = await c.createPrVersion(id, parsed.request);
              const head = r.existing ? "A version is already in progress:\n" : "";
              return { text: head + versionText(r.version) };
            }
            const r =
              parsed.action === "build"
                ? await c.buildPrVersion(id, parsed.id)
                : parsed.action === "stop"
                  ? await c.stopPrVersion(id, parsed.id)
                  : await c.closePrVersionSide(id, parsed.id, parsed.side);
            return { text: versionText(r.version) };
          }
          case "gitapprove-stack": {
            const parsed = parseStackArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            const number = current?.id === id ? current.number : null;
            const c = await need(io);
            try {
              const { stack } = await c.getPrStack(id);
              if (parsed.action === "status" || !stack) return { text: stackText(number, stack) };
              // queue merges every member once the stack passes: not immediate, and named.
              return { text: stackQueuedText(await c.queueStack(stack.id)) };
            } catch (e) {
              throw queueError(e);
            }
          }
          case "gitapprove-runs":
            return await runsCommand(io, arg);
          case "gitapprove-fork": {
            const parsed = parseForkArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            await refreshGit(io, false).catch(() => undefined);
            if (parsed.action === "preview" || !git.repo)
              return { text: forkPreviewText(git.repo) };
            if (parsed.action === "pr") {
              // Opening a pull request is a write: not immediate, and the action is named.
              const url = await run(io)(gitRemoteArgv.forkRemoteUrl(), git.cwd).catch(() => null);
              const forkId = url?.exitCode === 0 ? forkIdFromUrl(url.stdout) : null;
              if (!forkId || !git.branch)
                return {
                  text: "No gitapprove-fork remote for this checkout, or no branch: run /gitapprove-fork create, push this branch to gitapprove-fork, then try again.",
                };
              const c = await need(io);
              const session = sessionLink(
                await envGet(io, "CLAUDE_CODE_REMOTE_SESSION_ID"),
                await envGet(io, "CLAUDE_CODE_BRIDGE_SESSION_ID"),
              );
              const opened = await c.createNativePr({
                repoId: git.repo,
                title: parsed.title,
                head: git.branch,
                ...(git.defaultBranch ? { base: git.defaultBranch } : {}),
                headRepo: forkId,
                author: claudeAuthor(session),
              });
              const link = session
                ? `Linked it to this session: ${session}`
                : "No session link: this session has no claude.ai address the mod can read.";
              return { text: [forkPrText(opened), link].join("\n") };
            }
            // Creating a fork is a write, so it is not immediate and must be named (as /gitapprove-fix).
            const fork = await (await need(io)).createFork(git.repo, "Claude Code session");
            let remote: "added" | "updated" | "failed" = "failed";
            if (fork.cloneUrl) {
              const r = run(io);
              const exists =
                (await r(gitRemoteArgv.forkRemoteUrl(), git.cwd).catch(() => null))?.exitCode === 0;
              const set = await r(
                exists
                  ? gitRemoteArgv.setForkRemote(fork.cloneUrl)
                  : gitRemoteArgv.addForkRemote(fork.cloneUrl),
                git.cwd,
              ).catch(() => null);
              if (set?.exitCode === 0) remote = exists ? "updated" : "added";
            }
            const host = fork.cloneUrl ? hostInCommand(fork.cloneUrl, gitHostsNow) : null;
            const helper = host ? { host, installed: await helperIsInstalled(io, host) } : null;
            return { text: forkCreatedText(git.repo, fork, remote, helper) };
          }
          case "gitapprove-products": {
            const parsed = parseProductsArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            const c = await need(io);
            // A switch changes billing: without --yes it only says what it would do, with the
            // price and today's seats read first, and nothing is sent.
            if (parsed.action === "status" || !parsed.yes) {
              const { products } = await c.getOrgProducts();
              if (parsed.action === "status") return { text: productsText(products) };
              const product = products.find((p) => p.id === parsed.id);
              return {
                text: product
                  ? productConfirmText(product, parsed.on)
                  : `There is no product "${parsed.id}". The products: ${products.map((p) => p.id).join(", ")}.`,
              };
            }
            const { products } = await c.setOrgProduct({ id: parsed.id, on: parsed.on });
            return { text: productsText(products.filter((p) => p.id === parsed.id)) };
          }
          case "gitapprove-ticket":
            return { text: await ticketCommand(await projectDeps(io), arg) };
          case "gitapprove-plan":
            return { text: await planCommand(await projectDeps(io), arg) };
          case "gitapprove-chat":
            return { text: await chatCommand(await projectDeps(io), arg) };
          case "gitapprove-needs-me":
            return { text: await needsMeCommand(await projectDeps(io)) };
          case "gitapprove-why":
            return { text: await whyCommand(await projectDeps(io), arg) };
          case "gitapprove-pr": {
            if (arg.toLowerCase() === "quiz")
              return { text: await quizStateCommand(await projectDeps(io)) };
            if (arg.toLowerCase() !== "conflicts")
              return { text: "Usage: /gitapprove-pr conflicts|quiz" };
            await refreshGit(io, false).catch(() => undefined);
            syncCurrent();
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            const number = current?.id === id ? current.number : null;
            const conflicts = await (await need(io)).getPrConflicts(id);
            return { text: conflictsText(conflicts, number) };
          }
          case "gitapprove-resolve-conflicts": {
            // A billed write that commits to the PR's branch: not immediate, and without --yes it
            // only says what it would do; nothing is sent.
            const word = arg.trim().toLowerCase();
            if (!["", "--yes", "status"].includes(word))
              return { text: "Usage: /gitapprove-resolve-conflicts [--yes | status]" };
            await refreshGit(io, false).catch(() => undefined);
            syncCurrent();
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            const number = current?.id === id ? current.number : null;
            if (word === "")
              return {
                text: `${resolveConfirmText(number === null ? "this pull request" : `PR #${number}`)} Nothing was sent: run /gitapprove-resolve-conflicts --yes to start it.`,
              };
            const c = await need(io);
            if (word === "--yes") await c.startConflictAgent(id);
            return { text: conflictAgentText(await c.getConflictAgent(id), number) };
          }
          case "gitapprove-alerts": {
            // Read only (deps:read): immediate. Dismissing is not offered here (it hides a risk).
            await refreshGit(io, false).catch(() => undefined);
            if (!git.repo)
              return { text: "This checkout has no GitApprove repository (no GitHub origin)." };
            const page = await (await need(io)).listDependencyAlerts(git.repo);
            return { text: depAlertsText(git.repo, page) };
          }
          case "gitapprove-alert-fix": {
            // A write that commits code and opens a pull request: not immediate, and without
            // --yes it only says what it would do; nothing is sent.
            const parsed = parseDepFixArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            await refreshGit(io, false).catch(() => undefined);
            if (!git.repo)
              return { text: "This checkout has no GitApprove repository (no GitHub origin)." };
            if (!parsed.yes) return { text: depFixConfirmText(git.repo, parsed) };
            const c = await need(io);
            const r =
              parsed.action === "fix"
                ? await c.fixDependencyAlert(git.repo, parsed.number)
                : await c.fixAllDependencyAlerts(git.repo);
            return { text: depFixDoneText(git.repo, r) };
          }
          case "gitapprove-search": {
            // Read only (GET /api/v1/search, `read` scope): immediate, nothing changes.
            const parsed = parseSearchArgs(arg);
            if ("error" in parsed) return { text: parsed.error };
            const r = await (await need(io)).search(parsed);
            return { text: searchText(parsed, r) };
          }
          case "gitapprove-architecture": {
            // Read only (`read` scope): the default branch's violations.
            await refreshGit(io, false).catch(() => undefined);
            const repo = git.repo;
            if (!repo)
              return { text: "This checkout has no GitApprove repository (no GitHub origin)." };
            const c = await need(io);
            if (arg.trim() === "map")
              return { text: mapText(repo, await c.getArchitectureMap(repo)) };
            return { text: violationsText(repo, await c.getArchitectureViolations(repo)) };
          }
          case "gitapprove-automations": {
            // Read only (automations:read).
            const c = await need(io);
            const id = arg.trim();
            if (!id)
              return { text: automationsText((await c.listAutomations()).automations, c.baseUrl) };
            const r = await c.listAutomationRuns(id);
            return { text: automationRunsText(id, r.runs, c.baseUrl, r.nextCursor !== null) };
          }
          case "gitapprove-pages": {
            // Read only (pages:read for the site, read for the PR): immediate, nothing changes.
            await refreshGit(io, false).catch(() => undefined);
            const repo = git.repo;
            if (!repo)
              return { text: "This checkout has no GitApprove repository (no GitHub origin)." };
            const c = await need(io);
            const state = await c.getPagesSite(repo);
            let pr = null;
            if (git.branch) {
              const id =
                current && current.repo === repo && current.branch === git.branch
                  ? current.id
                  : (await c.findPrForBranch(repo, git.branch, LIST_PAGES_PANE_OPEN))?.id;
              if (id) pr = await c.getPr(id);
            }
            return { text: pagesText(repo, state, pr) };
          }
          case "gitapprove-ai-review": {
            if (arg.trim() && arg.trim() !== "--yes")
              return { text: "Usage: /gitapprove-ai-review --yes" };
            const id = activePrId();
            if (!id) return { text: "No GitApprove PR for this branch." };
            // It posts comments and is billed: without --yes it sends nothing.
            if (arg.trim() !== "--yes")
              return {
                text: "This asks GitApprove to review the pull request and post its findings as comments, billed to your organization. Run /gitapprove-ai-review --yes to start it.",
              };
            const r = await (await need(io)).startAiReview(id);
            return {
              text: `AI review ${r.existing ? "already exists" : "started"} (status: ${r.run.state}).`,
            };
          }
          case "gitapprove-fix": {
            if (arg.trim() === "log") {
              const runId = data.fixAll?.runId;
              const prId = fixAllPrId;
              if (!runId || !prId) return { text: "No fix-all run was started from this session." };
              const c = await need(io);
              // Whole, never cut (AGENTS.md, Model context): this text reaches the model.
              return {
                text: formatFixAllLog(
                  await readFixAllLog((after) => c.getFixAllLog(prId, runId, after)),
                ),
              };
            }
            // This command commits code: an argument it does not know starts nothing.
            if (arg.trim()) return { text: "Usage: /gitapprove-fix [log]" };
            const id = current?.id;
            if (!id) return { text: "No GitApprove PR for this branch." };
            const r = await (await need(io)).startFixAll(id);
            startFixAllTracking(id, r);
            return {
              text: `Fix-all started on PR #${current?.number} (run ${r.runId}, ${r.status}). Commits will land on the PR branch.`,
            };
          }
        }
      } catch (err) {
        return { text: `GitApprove: ${errText(err)}` };
      }
      return {};
    }).catch(async () => ({ text: "GitApprove: something went wrong." }));
  }

  on("ui.render", { component: "Pane" }, async ($, e, next) => {
    const io = hostOf($);
    if (e.requestId !== PANE_ID) return next(e);
    const h = await resolveElements(io, e);
    const props = (e.props ?? {}) as { bodyColumns?: unknown };
    const cols = typeof props.bodyColumns === "number" ? props.bodyColumns : 80;
    return renderPane(h, ui, data, makeActions(io), cols);
  }).catch(async (_$, e, next) => next(e));

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const io = hostOf($);
    const props = (e.props ?? {}) as { columns?: unknown; bodyColumns?: unknown };
    const cols =
      typeof props.bodyColumns === "number"
        ? props.bodyColumns
        : typeof props.columns === "number"
          ? props.columns
          : 80;
    const text = bandText(current, cols);
    if (!text) return next(e);
    const h = await resolveElements(io, e);
    const others = await next(e);
    return h.Box({
      flexDirection: "column",
      children: [others, h.Text({ wrap: "truncate", dimColor: true, children: [text] })].filter(
        (x) => x !== undefined && x !== null,
      ),
    });
  }).catch(async (_$, e, next) => next(e));

  // The commit trailer Claude writes: add this session's link, so GitApprove records it on each
  // commit (lib/provenance.ts reads `Claude-Session:`). Nothing is added where the person turned
  // commit attribution or its session link off, the session has no claude.ai address, or a
  // session is already named.
  on("attribution.text", { kind: "commit" }, async ($, e, next) => {
    const result = (await next(e)) as { text: string };
    const io = hostOf($);
    const attribution = (await io.settings.read({ key: "attribution" })) as
      { sessionUrl?: unknown } | null | undefined;
    if (attribution?.sessionUrl === false) return result;
    const session = sessionLink(
      await envGet(io, "CLAUDE_CODE_REMOTE_SESSION_ID"),
      await envGet(io, "CLAUDE_CODE_BRIDGE_SESSION_ID"),
    );
    return { ...result, text: withSessionTrailer(result.text, session) };
  }).catch(async (_$, e, next) => next(e));

  on("tool.call", { tool: "Bash" }, async ($, e, next) => {
    const io = hostOf($);
    void warnIfHelperMissing(io, bashCommand(e)).catch(() => undefined);
    const cs = classify(bashCommand(e));
    if (!cs.length) return next(e);
    const d = decide(cs, await guardContext(io));
    if (d.action === "deny") return { deny: d.reason };
    return next(e);
  }).catch(async (_$, e) => {
    try {
      const cmd = bashCommand(e);
      if (hasForcePush(cmd) && decide(classify(cmd), cachedGuardCtx()).action === "deny")
        return {
          deny: "GitApprove's guard could not check this force-push to the default branch, so it was blocked.",
        };
    } catch {
      // fall through
    }
    return passThrough();
  });

  const decisionOf = (r: unknown): string | null =>
    r && typeof r === "object" && typeof (r as { decision?: unknown }).decision === "string"
      ? (r as { decision: string }).decision
      : null;

  on("tool.check", async ($, e, next) => {
    const io = hostOf($);
    const cs = classify(bashCommand(e));
    if (!cs.length) return next(e);
    // Ask the rest of the chain first: a deny (ours elsewhere, or another mod's or the user's
    // rules) is never weakened, and an ask is never replaced.
    const base = await next(e);
    const baseDecision = decisionOf(base);
    if (baseDecision === "deny") return base;
    const d = decide(cs, await guardContext(io));
    if (d.action === "deny") return { decision: "deny" };
    if (d.action === "ask") {
      toast(io, d.reason);
      return baseDecision === "ask" ? base : { decision: "ask" };
    }
    return base;
  }).catch(async (_$, e) => {
    // We cannot call next here. Never weaken: a command our guard would deny stays denied, and
    // only a command the guards care about is asked; never prompt for everything.
    try {
      const cs = classify(bashCommand(e));
      if (!cs.length) return passThrough();
      if (decide(cs, cachedGuardCtx()).action === "deny") return { decision: "deny" };
      return { decision: "ask" };
    } catch {
      return passThrough();
    }
  });

  on("prompt.submit", async ($, e, next) => {
    const io = hostOf($);
    const prompt = typeof e.text === "string" ? e.text : "";
    if (current && shouldEnrich(prompt)) {
      // the checkout may have moved to another branch since the last poll (local git only)
      await refreshGit(io, false).catch(() => undefined);
      syncCurrent();
    }
    if (current && shouldEnrich(prompt))
      return withContext(
        next,
        e,
        buildContext({
          repo: current.repo,
          branch: current.branch,
          number: current.number,
          id: current.id,
          headSha: current.headSha,
          ciStatus: current.ciStatus,
          unresolved: current.unresolved,
          awaitingYou: current.awaitingYou,
        }),
      );
    return next(e);
  }).catch(async () => passThrough());
}

export type { Note };
