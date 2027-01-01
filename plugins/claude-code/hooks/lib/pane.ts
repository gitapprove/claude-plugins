/// <reference path="../../types/claude-code-shim.d.ts" />
// Pane body builder. No `$` here: it receives the resolved element functions (Box, Text,
// Button, Markdown, Input, Select, Link) and an actions object, and returns an element tree.
// Only those documented elements and props are used; every string is truncated to the width.

import type {
  AwaitingPr,
  ChunkFile,
  ChunkRisk,
  CiBurn,
  FollowupAvailability,
  FollowupItem,
  FollowupKind,
  AcceptanceCriteria,
  CiTier,
  Guidance,
  PrAttestations,
  MergeRequirements,
  OpenSecretAlerts,
  PrCodeScanning,
  InboxView,
  LocalOutline,
  MatryoshkaNodeLite,
  PrDetail,
  PublishPreflight,
  QuizAnswerResult,
  QuizCitation,
  QuizState,
  SplitStateLite,
} from "./api.ts";
import { attestationLine, pullWebUrl, repoWebPath } from "./api.ts";
import { quizRequirementText } from "./projects.ts";
import type { Note } from "./notes.ts";
import { previewEnvText } from "./pages.ts";
import {
  formatEvidenceLogs,
  LOG_PICKS,
  type EvidenceLogsResponse,
  type LogKind,
  type LogSide,
  parseLogKind,
  parseLogSide,
  notRunText,
  olderText,
} from "./evidenceLogs.ts";
import {
  runLine,
  runWebUrl,
  runsListText,
  statusMark,
  statusWord,
  type RunDetail,
  type RunList,
  type PrActions,
  prActionsText,
} from "./runs.ts";
import { FILTERS, TABS, TAB_LABELS, truncate, type PaneState, type Tab } from "./state.ts";
import { prDepsLines, type PrDependencyReview, type PrDependencySummary } from "./deps.ts";
import { isSensitivePath } from "./git.ts";

export const BILLING_NOTE =
  "Outlines bill to your GitApprove plan; sending notes to Claude uses your Claude plan.";
const EVIDENCE_WORDS = {
  supported: "evidence supports",
  contradicted: "evidence contradicts",
  partly: "evidence shows part",
  "not-evidenced": "not evidenced",
} as const;

/** Lines of an evidence log the pane shows; the slash command prints the rest. */
export const MAX_LOG_PANE_LINES = 150;

/** Text from the server that carries a name from a commit message: no control characters. */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

export interface PaneData {
  hasApiKey: boolean;
  hasGithubToken: boolean;
  webBase: string;
  repo: string | null;
  branch: string | null;
  currentPrId: string | null;
  queue: AwaitingPr[] | null;
  pr: PrDetail | null;
  chunks: ChunkFile[] | null;
  /** The PR's stored AI risk ranking; the PR tab lists chunks by it when ranked. */
  risk?: ChunkRisk | null;
  /** The PR's agent CI burn (read-only); the Checks tab shows it when a budget applies. */
  burn?: CiBurn | null;
  guidance: Guidance | null;
  /** The linked tickets' acceptance criteria with the stored check and evidence standing. */
  criteria?: AcceptanceCriteria | null;
  /** The PR's CI tier under Optimize CI (null when off or not loaded). */
  ciTier?: CiTier | null;
  /** Test attestations of the PR (section 39; read only). */
  attestations?: PrAttestations | null;
  /** The PR's dependency review (read only); nothing is shown when it touches no manifest. */
  deps?: PrDependencyReview | null;
  depSummary?: PrDependencySummary | null;
  evidence: Record<string, unknown> | null;
  /** The evidence logs shown under Evidence: the PR, the pick, and what was loaded. */
  logs?: {
    prId: string;
    side: LogSide;
    kind: LogKind;
    response: EvidenceLogsResponse | null;
  } | null;
  inbox: InboxView | null;
  /** What the base branch's rulesets ask of the shown PR's merge (read only). */
  mergeRequirements?: MergeRequirements | null;
  /** The repository's open secret alerts; null when the key or role cannot read them. */
  secretAlerts?: OpenSecretAlerts | null;
  /** The PR's open code scanning alerts; null when the key cannot read them. */
  codeScanning?: PrCodeScanning | null;
  explain: { key: string; markdown: string } | null;
  fixAll: { runId: string | null; status: string; detail: string } | null;
  /** The thread whose follow-up panel is open (Threads tab), and what it loaded. */
  followup: {
    key: string;
    availability: FollowupAvailability | null;
    /** A follow-up PR commits code: the comment whose first press asked for a confirmation. */
    confirm: { commentNodeId: string } | null;
  } | null;
  /** Quiz me for the shown PR (the Quiz tab). */
  quiz: {
    /** The PR the state belongs to. */
    prId: string | null;
    state: QuizState | null;
    /** The option (display position 0-3) picked for the current question, not yet checked. */
    choice: number | null;
    /** The answer just checked: its feedback shows until the reader moves on. */
    last: QuizAnswerResult | null;
  };
  split: SplitStateLite | null;
  splitConfirm: boolean;
  splitMessage: string | null;
  preflight: PublishPreflight | null;
  local: {
    outline: LocalOutline | null;
    files: { filename: string; patch?: string | null }[];
    skipped: string[];
    note: string | null;
    /** Untracked files that would be sent when included. */
    untracked: string[];
    /** The "Include untracked files" toggle. Off by default. */
    includeUntracked: boolean;
    includeSensitive: boolean;
    /** Default branch the merge base is taken with, or null (diff against HEAD). */
    baseBranch: string | null;
  };
  expanded: string[];
  selectedNode: string | null;
  notes: Note[];
  notice: string | null;
  /** Actions runs of the current branch (the Runs tab, read-only): the list and the latest run's jobs. */
  runs?: {
    repo: string;
    branch: string;
    list: RunList;
    latest: RunDetail | null;
    at: number;
  } | null;
  /** The shown pull request's Actions runs and checks per context (the Checks tab). */
  prActions?: PrActions | null;
}

export interface PaneActions {
  setTab(tab: Tab): void;
  refresh(): void;
  selectPr(id: string): void;
  setFilter(filter: string): void;
  reply(key: string, text: string): void;
  resolve(key: string): void;
  unresolve(key: string): void;
  explain(key: string): void;
  fixAll(): void;
  /** Open (or close) the follow-up panel of a thread. */
  followup(key: string): void;
  /** File a follow-up. kind "pr" commits code: the first press only asks, the second files. */
  fileFollowup(key: string, commentNodeId: string, kind: FollowupKind): void;
  /** Start the quiz (may generate the questions: AI credits) or, with retake, a fresh attempt. */
  quizStart(retake: boolean): void;
  /** Pick an option (display position 0-3) for the current question. */
  quizChoose(display: number): void;
  /** Send the picked option for the current question. */
  quizCheck(): void;
  /** Move on from a checked question's feedback. */
  quizNext(): void;
  /** Load one evidence log of the PR (the Logs select or the l key). */
  evidenceLogs(side: LogSide, kind: LogKind): void;
  splitPlan(): void;
  splitBuild(): void;
  splitPublish(): void;
  buildOutline(): void;
  toggleUntracked(): void;
  toggleSensitive(): void;
  toggleNode(id: string): void;
  addNote(text: string): void;
  deleteNote(id: string): void;
  sendNotes(): void;
  convertNote(id: string): void;
}

// ---------------------------------------------------------------------------
// Pure helpers (tested)
// ---------------------------------------------------------------------------

export interface TreeRow {
  node: MatryoshkaNodeLite;
  depth: number;
}

/** Visible rows of the outline: a node's children show only while it is expanded. */
export function flattenTree(
  nodes: MatryoshkaNodeLite[],
  expanded: string[],
  maxRows = 80,
): { rows: TreeRow[]; hidden: number } {
  const open = new Set(expanded);
  const rows: TreeRow[] = [];
  let hidden = 0;
  const walk = (list: MatryoshkaNodeLite[], depth: number) => {
    for (const node of list) {
      if (rows.length >= maxRows) hidden++;
      else rows.push({ node, depth });
      if (node.children?.length && open.has(node.id)) walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return { rows, hidden };
}

export function findNode(nodes: MatryoshkaNodeLite[], id: string): MatryoshkaNodeLite | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = n.children ? findNode(n.children, id) : null;
    if (inner) return inner;
  }
  return null;
}

/** The file and line a node stands for: its first validated range, else a `path:line` detail. */
export function nodeTarget(node: MatryoshkaNodeLite): { file: string; line?: number } | null {
  const r = node.ranges?.[0];
  if (r) return { file: r.file, line: r.startLine };
  const m = /^(.+?):(\d+)(?:-\d+)?$/.exec(node.detail ?? "");
  if (m) return { file: m[1], line: Number(m[2]) };
  return null;
}

/** Text of an explanation canvas (shape is not fixed here: collect its text fields). */
export function canvasToMarkdown(explanation: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      for (const k of ["title", "heading", "text", "body", "markdown", "summary", "code"]) {
        if (typeof o[k] === "string" && o[k]) out.push(o[k] as string);
      }
      for (const k of ["canvas", "blocks", "items", "children", "steps", "explanation"]) walk(o[k]);
    }
  };
  walk(explanation);
  return out.join("\n\n");
}

/** The buttons for one follow-up comment: the kinds still available, named by their target. */
export function followupKinds(
  item: Pick<FollowupItem, "available">,
  targets: FollowupAvailability["targets"],
): { kind: FollowupKind; label: string }[] {
  const out: { kind: FollowupKind; label: string }[] = [];
  if (item.available.pr) out.push({ kind: "pr", label: "Open PR" });
  if (item.available.jira)
    out.push({ kind: "jira", label: targets.jira ? `Jira ${targets.jira}` : "Jira" });
  if (item.available.linear)
    out.push({ kind: "linear", label: targets.linear ? `Linear ${targets.linear}` : "Linear" });
  return out;
}

/** "A".."D" for an option's display position. */
export const quizLetter = (display: number): string => "ABCD"[display] ?? String(display + 1);

/** Shown in the Quiz tab before the first start. */
export const QUIZ_CREDITS_NOTE =
  "Starting may use AI credits the first time for a PR head. Answering and retaking are free.";

/** One citation as `file:line`. */
export const quizCitationText = (c: QuizCitation): string =>
  c.line ? `${c.file}:${c.line}` : c.file;

/**
 * What the Quiz tab shows for a ready quiz. `feedback`: a question just answered (its right or
 * wrong and its explanation). `question`: the next unanswered one. `summary`: the attempt is
 * complete and its feedback has been seen. The score belongs to `summary` only.
 */
export type QuizView =
  | { kind: "feedback"; index: number; result: QuizAnswerResult }
  | { kind: "question"; index: number }
  | { kind: "summary" }
  | { kind: "none" };

/**
 * The state after one answer, without another request: the question's explanation and citations
 * open, the answer is recorded, and the cursor moves on. An answer already recorded is kept.
 */
export function applyQuizAnswer(state: QuizState, r: QuizAnswerResult): QuizState {
  const questions = (state.questions ?? []).map((q, i) =>
    i === r.questionIndex ? { ...q, explanation: r.explanation, citations: r.citations } : q,
  );
  const answers = (state.answers ?? []).filter((x) => x.questionIndex !== r.questionIndex);
  answers.push({
    questionIndex: r.questionIndex,
    chosenDisplay: r.chosenDisplay,
    correct: r.correct,
    correctDisplay: r.correctDisplay,
  });
  answers.sort((x, y) => x.questionIndex - y.questionIndex);
  return {
    ...state,
    questions,
    answers,
    currentIndex: r.nextQuestionIndex ?? r.total,
    ...(r.completed ? { attemptStatus: "completed" as const, score: r.score, total: r.total } : {}),
  };
}

export function quizView(state: QuizState, last: QuizAnswerResult | null): QuizView {
  const total = state.questions?.length ?? 0;
  if (last && last.questionIndex >= 0 && last.questionIndex < total)
    return { kind: "feedback", index: last.questionIndex, result: last };
  if (state.attemptStatus === "completed") return { kind: "summary" };
  const index = state.currentIndex ?? 0;
  return index >= 0 && index < total ? { kind: "question", index } : { kind: "none" };
}

/** Only web links are shown as links. */
export const isWebUrl = (u: string | null | undefined): u is string =>
  typeof u === "string" && /^https?:\/\/[^\s]+$/i.test(u);

/** One line for a filed follow-up (the link goes on a Link below it). */
export function existingFollowupLine(f: {
  kind: string;
  externalId: string | null;
  title: string | null;
}): string {
  const id = f.externalId
    ? ` ${f.kind === "pr" && /^\d+$/.test(f.externalId) ? "#" : ""}${f.externalId}`
    : "";
  return `Filed ${f.kind}${id}${f.title ? `: ${f.title}` : ""}`;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

export function renderPane(
  h: CcElements,
  state: PaneState,
  d: PaneData,
  a: PaneActions,
  columns: number,
): CcNode {
  const width = Math.max(20, columns);
  const text = (s: string, props: Record<string, unknown> = {}) =>
    h.Text({ wrap: "truncate", ...props, children: [truncate(s, width)] });
  const btn = (
    key: string,
    label: string,
    onPress: () => void,
    extra: Record<string, unknown> = {},
  ) => h.Button({ key, label: truncate(label, width), onPress, ...extra });
  const head = (s: string) => text(s, { bold: true });
  const dim = (s: string) => text(s, { dimColor: true });

  const section = state.sections[state.tab as keyof typeof state.sections];
  const tabs = h.Box({
    flexDirection: "row",
    columnGap: 1,
    children: TABS.map((t, i) =>
      btn(
        `tab-${t}`,
        state.tab === t ? `[${i + 1} ${TAB_LABELS[t]}]` : `${i + 1} ${TAB_LABELS[t]}`,
        () => a.setTab(t),
        {
          hotkey: String(i + 1),
          plain: true,
        },
      ),
    ),
  });

  const body: CcNode[] = [];
  if (!d.hasApiKey && state.tab !== "local")
    body.push(
      text("Not signed in to GitApprove. Run /gitapprove-login (or set GITAPPROVE_API_KEY).", {
        color: "yellow",
      }),
    );
  if (section?.error) body.push(text(`Error: ${section.error}`, { color: "red" }));
  if (section?.loading) body.push(dim("Loading…"));

  switch (state.tab) {
    case "queue":
      body.push(...queueTab());
      break;
    case "pr":
      body.push(...prTab());
      break;
    case "threads":
      body.push(...threadsTab());
      break;
    case "checks":
      body.push(...checksTab());
      break;
    case "split":
      body.push(...splitTab());
      break;
    case "local":
      body.push(...localTab());
      break;
    case "quiz":
      body.push(...quizTab());
      break;
    case "runs":
      body.push(...runsTab());
      break;
  }

  return h.Box({
    flexDirection: "column",
    children: [
      tabs,
      d.notice ? text(d.notice, { color: "cyan" }) : null,
      h.Box({ flexDirection: "column", children: body.filter((x) => x !== null) }),
      dim(BILLING_NOTE),
    ].filter((x) => x !== null),
  });

  // --- tabs ---

  function queueTab(): CcNode[] {
    const out: CcNode[] = [head("Awaiting you")];
    if (!d.queue) return [...out, dim("Not loaded."), btn("q-refresh", "Refresh", a.refresh)];
    if (!d.queue.length) out.push(dim("Nothing is waiting on you."));
    for (const p of d.queue.slice(0, 20))
      out.push(
        btn(
          `q-${p.prId}`,
          `#${p.number} ${p.title} · ${p.awaitingYou} awaiting · ${p.unresolved} unresolved`,
          () => a.selectPr(p.prId),
        ),
      );
    out.push(btn("q-refresh", "Refresh", a.refresh));
    return out;
  }

  function prTab(): CcNode[] {
    const pr = d.pr;
    if (!pr)
      return [
        d.branch
          ? dim(`No GitApprove PR found for ${d.repo ?? "this repo"} ${d.branch}.`)
          : dim("Not in a git branch."),
        btn("pr-refresh", "Refresh", a.refresh),
      ];
    const out: CcNode[] = [
      head(`#${pr.number} ${pr.title}`),
      text(
        `${pr.state} · ${pr.headBranch ?? "?"} → ${pr.baseBranch ?? "?"} · +${pr.additions} −${pr.deletions} in ${pr.changedFiles} files · checks ${pr.ciStatus ?? "unknown"}`,
      ),
    ];
    if (pr.openCommentsHold) out.push(text(`Auto-approve: ${pr.openCommentsHold}.`));
    if (pr.recommendation) {
      out.push(text(`${pr.recommendation.headline}. Not an approval.`));
      for (const l of pr.recommendation.lines) out.push(text(`  ${l.filename}:${l.line}`));
    }
    // The PR's GitApprove Pages preview, while one is ready.
    if (isWebUrl(pr.previewUrl))
      out.push(h.Link({ href: pr.previewUrl, label: `Pages preview: ${pr.previewUrl}` }));
    const previewEnv = previewEnvText(pr.previewEnvironment);
    if (previewEnv) out.push(text(previewEnv));
    if (d.guidance) {
      out.push(head(`Guidance: ${d.guidance.recommendation} — ${d.guidance.headline}`));
      for (const b of d.guidance.bullets.slice(0, 6)) out.push(text(`• ${b}`));
    }
    // Most risky first when the PR has an AI risk ranking (what to review first); otherwise every
    // chunk in file and line order. The pane reads a stored ranking and never makes one.
    const ranked = d.risk?.status === "ranked" || d.risk?.status === "partial" ? d.risk.chunks : [];
    const chunkRows = (d.chunks ?? []).flatMap((f) => f.chunks.map((c) => ({ f: f.filename, c })));
    if (ranked.length) {
      out.push(head(`Chunks by risk (${ranked.length})`));
      for (const c of ranked)
        out.push(text(`${c.rank}. ${c.filename}:${c.startLine} ${c.symbol} · ${c.tags.join(",")}`));
      if (d.risk?.unrankedChunks)
        out.push(dim(`${d.risk.unrankedChunks} chunk(s) of generated files are not ranked.`));
    } else if (chunkRows.length) {
      out.push(head(`Chunks (${chunkRows.length})`));
      if (d.risk?.status === "not_ranked")
        out.push(dim("No risk ranking yet: file and line order."));
      for (const { f, c } of chunkRows)
        out.push(
          text(
            `${f}${c.startLine ? `:${c.startLine}` : ""} ${c.symbol ?? ""} · ${(c.tags ?? []).join(",")}`,
          ),
        );
    }
    out.push(...rulesLines(pr));
    out.push(...criteriaLines(d.criteria ?? null));
    for (const [i, line] of prDepsLines(d.deps, d.depSummary).entries())
      out.push(i === 0 ? head(line) : text(line));
    out.push(evidenceLine(d.evidence));
    out.push(...evidenceLogsPanel(pr.id));
    out.push(
      h.Link({
        href: pullWebUrl(d.webBase, pr),
        label: "Open the Matryoshka outline on the web",
      }),
    );
    out.push(
      h.Link({
        href: `${pullWebUrl(d.webBase, pr)}?tab=architecture`,
        label: "Open the Architecture tab on the web",
      }),
    );
    out.push(btn("pr-refresh", "Refresh", a.refresh));
    return out;
  }

  /**
   * Merge requirements from the base branch's rulesets and the repository's open secret alerts.
   * Read only: rules are edited, bypassed and alerts resolved on the web or with the CLI.
   */
  function rulesLines(pr: PrDetail): CcNode[] {
    const out: CcNode[] = [];
    const rules = d.mergeRequirements;
    if (rules?.requirements.length) {
      out.push(head(`Merge requirements: ${rules.allowed ? "ready to merge" : "blocked"}`));
      const mark = { met: "[x]", unmet: "[ ]", pending: "[~]" };
      for (const r of rules.requirements)
        out.push(text(clean(`${mark[r.state]} ${r.message} (${r.rulesetName})`)));
      out.push(
        h.Link({
          href: pullWebUrl(d.webBase, pr),
          label: "Open the merge control on the web",
        }),
      );
    }
    const alerts = d.secretAlerts;
    if (alerts?.count && alerts.repoId) {
      out.push(text(`Open secret alerts in this repository: ${alerts.count}`, { color: "red" }));
      out.push(
        h.Link({
          href: `${d.webBase}${repoWebPath(pr.repoFullName)}/security`,
          label: "Open the alerts on the web",
        }),
      );
    }
    const scan = d.codeScanning;
    if (scan && !scan.current)
      out.push(text("Code scanning has not reported on this commit yet.", { dimColor: true }));
    if (scan?.alerts.length) {
      out.push(head(`Code scanning alerts: ${scan.alerts.length}`));
      for (const a of scan.alerts)
        out.push(
          text(
            clean(
              `#${a.number} ${a.severity ?? a.level}${a.isNew ? " (new)" : ""} ${a.path}${a.startLine ? `:${a.startLine}` : ""} ${a.tool} ${a.ruleId}: ${a.message}`,
            ),
          ),
        );
      out.push(
        h.Link({
          href: `${d.webBase}${repoWebPath(pr.repoFullName)}/security?view=code`,
          label: "Open code scanning on the web",
        }),
      );
    }
    return out;
  }

  /**
   * The acceptance criteria of the PR's tickets and description: the stored check's verdict and what
   * the evidence run shows for each, with the findings that contradict one. Read only; the pane
   * starts no check.
   */
  function criteriaLines(ac: AcceptanceCriteria | null): CcNode[] {
    if (!ac) return [];
    const out: CcNode[] = [];
    for (const t of ac.tickets) {
      if (!t.criteria.length) continue;
      out.push(head(`Acceptance criteria: ${t.key}${t.summary ? ` ${t.summary}` : ""}`));
      if (!t.checked) out.push(dim("Not checked at this commit yet."));
      if (t.evidenceRun?.state === "pending")
        out.push(dim("Evidence is still running; the check runs again when it finishes."));
      else if (t.checked && !t.current)
        out.push(dim("A newer evidence run finished; the check runs again with it."));
      for (const c of t.criteria) {
        const verdict = c.verdict ? (c.judged ? c.verdict : "not judged") : "unchecked";
        const ev = c.captureEvidence ? ` · ${EVIDENCE_WORDS[c.captureEvidence.status]}` : "";
        out.push(text(`[${verdict}${ev}] ${c.criterion}`));
        if (c.concern) out.push(text(`  to confirm: ${c.concern}`));
        for (const i of c.captureEvidence?.items ?? [])
          if (i.finding) out.push(text(`  finding (${i.file}:${i.startLine}): ${i.finding}`));
      }
    }
    const unloaded = ac.beyondCriteria?.unloadedTickets ?? [];
    if (unloaded.length)
      out.push(
        dim(
          `Tickets that could not be loaded: ${unloaded.join(", ")}. Changes beyond the criteria are not checked until every linked ticket loads.`,
        ),
      );
    const beyond = ac.beyondCriteria?.result;
    if (beyond) {
      out.push(head("Beyond the acceptance criteria (advisory)"));
      if (beyond.stale) out.push(dim("Checked against an earlier head or criteria."));
      if (beyond.incomplete) out.push(dim("The check did not cover the whole diff."));
      else if (!beyond.changes.length)
        out.push(dim("Nothing found beyond what the criteria call for."));
      for (const c of beyond.changes)
        out.push(text(`${c.file}${c.line ? `:${c.line}` : ""}: ${c.change}`));
    }
    return out;
  }

  function evidenceLine(ev: Record<string, unknown> | null): CcNode {
    if (!ev) return dim("Evidence: not loaded.");
    if (ev.enabled !== true) return dim("Evidence: off for this organization.");
    const run = (ev.run ?? null) as {
      status?: string;
      stale?: boolean;
      blockers?: Array<{ kind?: string; name?: string; host?: string; port?: number }>;
      claims?: Array<{ status?: string }>;
      droppedArtifacts?: Array<{ count?: number }>;
      findings?: Array<{ finding?: string }>;
      cases?: {
        counts?: { total?: number; mismatch?: number };
        cases?: Array<{ result?: string; title?: string; expected?: string; actualHead?: string }>;
      };
      verdict?: { label?: string; summary?: string } | null;
      overview?: {
        items?: Array<{ ciArtifacts?: unknown[] }>;
        phase?: string;
        counts?: { total?: number; pending?: number };
        chunks?: { total?: number; evidence?: number };
      } | null;
    } | null;
    // Files the run did not save (a recording or terminal output over a limit, a failed check).
    const notSaved = (run?.droppedArtifacts ?? []).reduce(
      (n, d) => n + (typeof d.count === "number" && d.count > 1 ? d.count : 1),
      0,
    );
    // Findings: captures that contradict the pull request, or an unchanged item that differs.
    const findings = run?.findings?.length ?? 0;
    // Backend cases: how many, and each mismatch with what was expected and what head answered.
    const counts = run?.stale ? null : (run?.cases?.counts ?? null);
    const mismatched = (run?.cases?.cases ?? []).filter((c) => c.result === "mismatch");
    const cases = counts?.total
      ? ` · cases: ${counts.total}, ${counts.mismatch ?? 0} mismatched${mismatched
          .map((c) => ` · mismatch: ${c.title}: expected ${c.expected}, head ${c.actualHead}`)
          .join("")}`
      : "";
    // How many of the pull request's claims (ticket criteria, description) the run's evidence shows.
    const claims = run?.claims ?? [];
    const claimsShown = claims.filter((c) => c.status === "shown").length;
    // How many changed chunks have evidence, and while the run is in flight how many items are decided.
    const ov = run?.stale ? null : (run?.overview ?? null);
    const coverage =
      ov?.chunks?.total && ov.phase === "done"
        ? ` · chunks with evidence: ${ov.chunks.evidence ?? 0}/${ov.chunks.total}`
        : ov?.phase === "capturing" && ov.counts?.total
          ? ` · items decided: ${ov.counts.total - (ov.counts.pending ?? 0)}/${ov.counts.total}`
          : "";
    // Items shown with a file of a CI run at the head.
    const fromCi = (ov?.items ?? []).filter((i) => i.ciArtifacts?.length).length;
    const ci = fromCi ? ` · shown with CI artifacts: ${fromCi}` : "";
    // Setup problems the run's logs suggest (variables, services, hosts), named, not explained.
    const blocked = (run?.blockers ?? [])
      .map((b) =>
        b.kind === "missing-variable"
          ? b.name
          : b.kind === "unreachable-service"
            ? `${b.host}:${b.port}`
            : b.host,
      )
      .filter((n): n is string => typeof n === "string")
      .slice(0, 4);
    // The run's verdict leads; a run with nothing to show says why in the verdict's own words.
    const verdict = run?.stale ? null : (run?.verdict ?? null);
    const notRun = notRunText(ev);
    if (notRun) return text(`Evidence: ${notRun}. /gitapprove-evidence-run --yes runs it.`);
    const older = olderText(ev);
    return text(
      run
        ? `Evidence: ${verdict?.label ? `${verdict.label}. ` : ""}${verdict?.label === "Nothing to show" ? `${verdict.summary ?? ""} ` : ""}${run.status}${blocked.length ? ` · setup problems: ${blocked.join(", ")}` : ""}${findings > 0 && !run?.stale ? ` · ${findings} finding${findings === 1 ? "" : "s"} to review` : ""}${cases}${coverage}${ci}${claims.length && !run?.stale ? ` · claims shown: ${claimsShown}/${claims.length}` : ""}${notSaved > 0 && !run?.stale ? ` · ${notSaved} artifact${notSaved === 1 ? " was" : "s were"} not saved` : ""}${older ? ` · until then: ${older}` : ""}`
        : ev.repoEnabled === false
          ? "Evidence: off for this repository (`evidence: { enabled: false }` in .gitapprove.yaml, or that file could not be read)."
          : "Evidence: no run yet.",
    );
  }

  /** The Logs picker, the l key, and the loaded log as plain text (lines are not truncated). */
  function evidenceLogsPanel(prId: string): CcNode[] {
    const L = d.logs?.prId === prId ? d.logs : null;
    const side: LogSide = L?.side ?? "head";
    const kind: LogKind = L?.kind ?? "run";
    const out: CcNode[] = [
      h.Select({
        key: "evidence-logs",
        label: "Logs",
        options: LOG_PICKS.map((p) => ({ value: p.value, label: p.label })),
        value: `${side}:${kind}`,
        onSelect: (v: unknown) => {
          const [s, k] = String(v).split(":");
          const picked = parseLogSide(s);
          const kd = parseLogKind(k);
          if (picked && kd) a.evidenceLogs(picked, kd);
        },
      }),
      btn("evidence-logs-show", "Show logs (l)", () => a.evidenceLogs(side, kind), {
        hotkey: "l",
        plain: true,
      }),
    ];
    if (L?.response) {
      const lines = formatEvidenceLogs(L.response).split("\n");
      const shown = lines.slice(0, MAX_LOG_PANE_LINES);
      for (const line of shown) out.push(h.Text({ wrap: "wrap", children: [line] }));
      if (lines.length > shown.length)
        out.push(
          dim(
            `… ${lines.length - shown.length} more lines. /gitapprove-evidence-logs ${side} ${kind} prints the whole log.`,
          ),
        );
    }
    return out;
  }

  function threadsTab(): CcNode[] {
    const out: CcNode[] = [
      h.Select({
        key: "thread-filter",
        label: "Filter",
        options: FILTERS.map((f) => ({ value: f, label: f })),
        value: state.filter,
        onSelect: (v: unknown) => a.setFilter(String(v)),
      }),
    ];
    const inbox = d.inbox;
    if (!inbox) return [...out, dim("Not loaded."), btn("t-refresh", "Refresh", a.refresh)];
    out.push(
      text(
        `${inbox.counts.unresolved} unresolved · ${inbox.counts.awaitingYou} awaiting you · ${inbox.counts.total} total`,
      ),
    );
    out.push(btn("t-fixall", "Fix all (GitApprove commits fixes to the PR branch)", a.fixAll));
    if (d.fixAll)
      out.push(
        text(`Fix all: ${d.fixAll.status}${d.fixAll.detail ? ` · ${d.fixAll.detail}` : ""}`, {
          color: "cyan",
        }),
      );
    const shown = inbox.threads.slice(0, 10);
    for (const t of shown) {
      const resolved = t.resolution ? t.resolution.verdict === "resolved" : !!t.isResolved;
      const last = t.comments[t.comments.length - 1];
      out.push(
        h.Box({
          flexDirection: "column",
          children: [
            text(
              `${resolved ? "✓" : "○"} ${t.path ?? "(general)"}${t.line ? `:${t.line}` : ""}${t.importance ? ` · ${t.importance}` : ""}`,
              { bold: true },
            ),
            text(`${last?.authorLogin ?? "?"}: ${last?.body ?? ""}`),
            ...(t.split?.items.length ? [dim(`split into ${t.split.items.length} requests`)] : []),
            h.Input({
              key: `reply-${t.key}`,
              label: "Reply",
              placeholder: "Reply as you on GitHub",
              submitLabel: "Send",
              onSubmit: (v: unknown) => a.reply(t.key, String(v)),
            }),
            h.Box({
              flexDirection: "row",
              columnGap: 1,
              children: [
                resolved
                  ? btn(`unres-${t.key}`, "Unresolve", () => a.unresolve(t.key))
                  : btn(`res-${t.key}`, "Resolve", () => a.resolve(t.key)),
                btn(`exp-${t.key}`, "Explain", () => a.explain(t.key)),
                ...(t.followup
                  ? [
                      btn(
                        `fu-${t.key}`,
                        d.followup?.key === t.key ? "Hide follow up" : "Follow up",
                        () => a.followup(t.key),
                      ),
                    ]
                  : []),
              ],
            }),
            ...(t.followup && d.followup?.key === t.key ? followupPanel(t.key) : []),
            ...(d.explain?.key === t.key
              ? [
                  h.Markdown({
                    key: `md-${t.key}`,
                    text: d.explain.markdown,
                  }),
                ]
              : []),
          ],
        }),
      );
    }
    if (inbox.threads.length > shown.length)
      out.push(dim(`+${inbox.threads.length - shown.length} more on the web`));
    if (!d.hasGithubToken) out.push(dim("Replying and resolving need GITAPPROVE_GITHUB_TOKEN."));
    return out;
  }

  /** The open follow-up panel of a thread: each follow-up comment with the kinds it can be filed as. */
  function followupPanel(key: string): CcNode[] {
    const f = d.followup;
    const av = f?.availability;
    if (!f || f.key !== key) return [];
    if (!av) return [dim("Loading follow-up options…")];
    const out: CcNode[] = [head("Follow up (after this PR)")];
    if (!av.items.length) out.push(dim("Nothing in this thread calls for a follow-up."));
    const several = av.items.length > 1;
    for (const it of av.items) {
      if (several || it.excerpt)
        out.push(
          text(
            `${it.isRoot ? "Root" : "Reply"}${it.authorLogin ? ` @${it.authorLogin}` : ""}: ${it.excerpt}`,
          ),
        );
      const kinds = followupKinds(it, av.targets);
      const confirming = f.confirm?.commentNodeId === it.commentNodeId;
      out.push(
        h.Box({
          flexDirection: "row",
          columnGap: 1,
          children: kinds.map(({ kind, label }) =>
            btn(
              `fu-${kind}-${it.commentNodeId}`,
              kind === "pr" && confirming ? "Confirm: commit a draft PR to a new branch" : label,
              () => a.fileFollowup(key, it.commentNodeId, kind),
            ),
          ),
        }),
      );
      if (!kinds.length)
        out.push(dim(it.filed.length ? `Filed: ${it.filed.join(", ")}` : "Nothing can be filed."));
      if (confirming)
        out.push(
          text("Opening a PR commits code to a new branch. Press again to confirm.", {
            color: "yellow",
          }),
        );
    }
    for (const kind of ["pr", "jira", "linear"] as const) {
      const why = av.reasons?.[kind];
      if (why && !av.items.some((it) => it.available[kind])) out.push(dim(`${kind}: ${why}`));
    }
    for (const e of av.existing) {
      out.push(text(existingFollowupLine(e)));
      if (isWebUrl(e.url)) out.push(h.Link({ href: e.url, label: truncate(e.url, width) }));
    }
    if (!d.hasGithubToken)
      out.push(dim("Set GITAPPROVE_GITHUB_TOKEN to also post a link reply on the thread."));
    return out;
  }

  /** Quiz me: the reviewer's own check of the PR, one question at a time. */
  function quizTab(): CcNode[] {
    const out: CcNode[] = [head(d.pr ? `Quiz me on #${d.pr.number}` : "Quiz me")];
    const st = d.quiz.state;
    if (!st) return [...out, dim("Not loaded."), btn("qz-refresh", "Refresh", a.refresh)];
    const required = quizRequirementText(st.requirement);
    if (required) out.push(text(required, { color: st.requirement?.passed ? "green" : "yellow" }));
    if (st.status === "declined") {
      out.push(
        text(
          `Quiz me is not available for this PR${st.declineReason ? `: ${st.declineReason}` : "."}`,
          { color: "yellow" },
        ),
      );
      // Try again is the explicit, billed retry of a declined set (item 53): it sends the
      // retake flag; a plain start would serve the decline without generating.
      out.push(dim("Trying again writes a fresh set of questions and may use AI credits."));
      out.push(btn("qz-retry", "Try again", () => a.quizStart(true)));
      out.push(btn("qz-refresh", "Refresh", a.refresh));
      return out;
    }
    if (st.status !== "ready") {
      out.push(
        text("Check your own understanding of this PR with a few multiple-choice questions."),
      );
      out.push(dim(QUIZ_CREDITS_NOTE));
      out.push(btn("qz-start", "Start quiz", () => a.quizStart(false)));
      return out;
    }
    const questions = st.questions ?? [];
    const total = questions.length;
    const view = quizView(st, d.quiz.last);
    if (view.kind === "summary") {
      out.push(head(`Score: ${st.score ?? 0} of ${st.total ?? total}`));
      const byIndex = new Map((st.answers ?? []).map((x) => [x.questionIndex, x]));
      questions.forEach((q, i) => {
        const ans = byIndex.get(i);
        out.push(text(`${ans ? (ans.correct ? "✓" : "✗") : "·"} ${i + 1}. ${q.question}`));
      });
      out.push(btn("qz-retake", "Retake (free)", () => a.quizStart(true)));
      return out;
    }
    if (view.kind === "none") {
      out.push(dim("No question is waiting."), btn("qz-refresh", "Refresh", a.refresh));
      return out;
    }
    const q = questions[view.index];
    out.push(dim(`Question ${view.index + 1} of ${total}`));
    out.push(
      h.Markdown({
        key: `qz-q-${view.index}`,
        text: `${q.question}\n\n${q.options.map((o, i) => `${quizLetter(i)}. ${o}`).join("\n\n")}`,
      }),
    );
    if (q.inferredAc)
      out.push(dim("Based on acceptance criteria inferred from the PR, not written ones."));
    if (view.kind === "question") {
      out.push(
        h.Box({
          flexDirection: "row",
          columnGap: 1,
          children: q.options.map((_, i) =>
            btn(
              `qz-opt-${i}`,
              `${d.quiz.choice === i ? "●" : "○"} ${quizLetter(i)}`,
              () => a.quizChoose(i),
              { hotkey: String.fromCharCode(97 + i) },
            ),
          ),
        }),
      );
      out.push(
        d.quiz.choice === null
          ? dim("Pick an option, then Check answer.")
          : btn("qz-check", `Check answer (${quizLetter(d.quiz.choice)})`, a.quizCheck),
      );
      return out;
    }
    // feedback: only for a question already answered
    const r = view.result;
    out.push(
      text(
        r.correct
          ? `Correct. You chose ${quizLetter(r.chosenDisplay)}.`
          : `Not quite. You chose ${quizLetter(r.chosenDisplay)}; the answer is ${quizLetter(r.correctDisplay)}.`,
        { color: r.correct ? "green" : "red", bold: true },
      ),
    );
    out.push(h.Markdown({ key: `qz-exp-${view.index}`, text: r.explanation }));
    for (const c of r.citations) out.push(dim(quizCitationText(c)));
    out.push(btn("qz-next", r.completed ? "See score" : "Next question", a.quizNext));
    return out;
  }

  function checksTab(): CcNode[] {
    const pr = d.pr;
    if (!pr) return [dim("No PR."), btn("c-refresh", "Refresh", a.refresh)];
    const out: CcNode[] = [
      head(`Checks for #${pr.number}`),
      text(`Status: ${pr.ciStatus ?? "unknown"}`, {
        color: pr.ciStatus === "failing" ? "red" : pr.ciStatus === "passing" ? "green" : "yellow",
      }),
    ];
    const tier = d.ciTier;
    if (tier?.enabled) {
      out.push(
        text(`CI tier: ${tier.tier.tier ?? "none"} ${tier.tier.name} (Optimize CI ${tier.preset})`),
      );
      for (const w of tier.tier.why.slice(0, 4)) out.push(dim(w));
      out.push(dim(`Runs: ${tier.tier.runs}`));
      for (const h of tier.tier.held.slice(0, 4)) out.push(dim(`Held: ${h}`));
      if (tier.skipped.length > 0)
        out.push(
          dim(
            `${tier.skipped.length} skipped or reused, saved about $${tier.savings.savedUsd.toFixed(2)} (estimate${tier.savings.unpricedItems ? `; ${tier.savings.unpricedItems} unpriced` : ""})`,
          ),
        );
    }
    if (d.prActions?.runs.length) {
      out.push(head("Actions checks"));
      for (const line of prActionsText(d.prActions).split("\n")) out.push(text(line));
    }
    const attested = attestationLine(d.attestations ?? null);
    if (attested)
      out.push(/audit disagreed/.test(attested) ? text(attested, { color: "red" }) : dim(attested));
    // The agent CI budget, read-only: what the agent has burned, the mode and, from 80%, the advice
    // addressed to the agent. Shown only when a budget applies to this pull request.
    if (d.burn && d.burn.budgets.length > 0) {
      const top = d.burn.budgets.reduce((x, y) => (y.percent > x.percent ? y : x));
      out.push(
        text(
          `Agent CI budget: ${clean(top.summary)} (${d.burn.mode}${d.burn.enforcement === "advisory" ? ", advisory" : ""})`,
          {
            color:
              d.burn.mode === "exhausted" ? "red" : d.burn.mode === "degraded" ? "yellow" : "green",
          },
        ),
      );
      if (d.burn.level >= 80) out.push(text(clean(d.burn.advice)));
      if (d.burn.agent.reason) out.push(dim(clean(d.burn.agent.reason)));
    }
    for (const b of (d.guidance?.bullets ?? [])
      .filter((x) => /check|CI|test|fail/i.test(x))
      .slice(0, 6))
      out.push(text(`• ${b}`));
    out.push(
      h.Link({
        href: pullWebUrl(d.webBase, pr),
        label: "Open the checks on the web",
      }),
    );
    out.push(btn("c-refresh", "Refresh", a.refresh));
    return out;
  }

  // The Runs tab only reads: it lists the branch's Actions runs and the jobs of the latest. Starting,
  // re-running and cancelling are /gitapprove-runs commands that ask for --yes.
  function runsTab(): CcNode[] {
    const r = d.runs;
    if (!r)
      return [
        d.branch
          ? dim(`Runs for ${d.repo ?? "this repo"} ${d.branch}: not loaded.`)
          : dim("Not in a git branch."),
        btn("r-refresh", "Refresh", a.refresh),
      ];
    const out: CcNode[] = [head(`Actions runs for ${r.repo} ${r.branch}`)];
    if (!r.list.runs.length)
      out.push(dim(runsListText({ repo: r.repo, branch: r.branch }, r.list)));
    for (const run of r.list.runs.slice(0, 10))
      out.push(
        text(runLine(run, r.at), {
          color:
            run.conclusion === "success"
              ? "green"
              : run.conclusion && run.conclusion !== "skipped" && run.conclusion !== "neutral"
                ? "red"
                : undefined,
        }),
      );
    if (r.latest) {
      out.push(head(`Jobs of #${r.latest.run.number}`));
      for (const j of r.latest.jobs)
        out.push(text(`${statusMark(j)} ${j.name} · ${statusWord(j)}`));
      const url = runWebUrl(d.webBase, r.latest.run, d.repo);
      if (url) out.push(h.Link({ href: url, label: "Open the run and its logs on the web" }));
    }
    out.push(
      dim("Read only. /gitapprove-runs logs <job>, rerun, cancel and dispatch are commands."),
    );
    out.push(btn("r-refresh", "Refresh", a.refresh));
    return out;
  }

  function splitTab(): CcNode[] {
    if (!d.pr) return [dim("No PR."), btn("s-refresh", "Refresh", a.refresh)];
    const s = d.split;
    const live = s?.real ?? s?.virtual ?? null;
    const out: CcNode[] = [head(`Split of #${d.pr.number}`)];
    if (!live) out.push(dim("No split yet. Plan one to see the pieces."));
    else {
      out.push(
        text(
          `${s?.real ? "real" : "virtual"} split · ${live.status}${live.outOfDate ? " · out of date" : ""}${live.reason ? ` · ${live.reason}` : ""}`,
        ),
      );
      for (const p of live.pieces)
        out.push(
          text(
            `${p.position}. ${p.title}${p.prNumber ? ` (PR #${p.prNumber})` : ""}${p.reviewed ? " ✓" : ""}`,
          ),
        );
      if (live.coverage) out.push(dim(`reviewed ${live.coverage.reviewed}/${live.coverage.total}`));
    }
    if (d.splitMessage) out.push(text(d.splitMessage, { color: "cyan" }));
    if (d.preflight && !d.preflight.ok)
      for (const r of d.preflight.refusals)
        out.push(text(`Cannot publish (${r.code}): ${r.message}`, { color: "red" }));
    out.push(
      h.Box({
        flexDirection: "row",
        columnGap: 1,
        children: [
          btn("s-plan", "Plan", a.splitPlan),
          btn("s-build", "Build", a.splitBuild),
          btn(
            "s-publish",
            d.splitConfirm ? "Confirm: create the PRs on GitHub" : "Publish…",
            a.splitPublish,
          ),
        ],
      }),
    );
    out.push(btn("s-refresh", "Refresh", a.refresh));
    return out;
  }

  function localTab(): CcNode[] {
    const out: CcNode[] = [head("Local changes")];
    const n = d.local.untracked.length;
    out.push(dim(localScopeText(d.local.baseBranch, d.local.includeUntracked, n)));
    out.push(
      btn(
        "l-untracked",
        `${d.local.includeUntracked ? "[x]" : "[ ]"} Include untracked files (${n})`,
        a.toggleUntracked,
      ),
    );
    const secrets = d.local.untracked.filter((f) => isSensitivePath(f)).length;
    if (d.local.includeUntracked && secrets)
      out.push(
        btn(
          "l-sensitive",
          `${d.local.includeSensitive ? "[x]" : "[ ]"} Also send files that look like secrets (${secrets})`,
          a.toggleSensitive,
        ),
      );
    const sent = d.local.includeSensitive ? n : n - secrets;
    for (const f of d.local.untracked.slice(0, 10))
      out.push(
        dim(
          `  ${d.local.includeUntracked && (d.local.includeSensitive || !isSensitivePath(f)) ? "+" : "·"} ${f}`,
        ),
      );
    if (n > 10) out.push(dim(`  +${n - 10} more`));
    out.push(
      btn(
        "l-build",
        d.local.includeUntracked
          ? `Build outline (tracked changes + ${sent} untracked)`
          : "Build outline (tracked changes only)",
        a.buildOutline,
      ),
    );
    if (!d.hasApiKey)
      out.push(
        dim(
          "Building an outline sends your diff to GitApprove and needs you signed in (/gitapprove-login, local:review).",
        ),
      );
    if (d.local.note) out.push(text(d.local.note, { color: "cyan" }));
    for (const s of d.local.skipped.slice(0, 20)) out.push(dim(`skipped ${s}`));
    if (d.local.skipped.length > 20)
      out.push(dim(`+${d.local.skipped.length - 20} more files skipped`));
    const outline = d.local.outline;
    if (outline) {
      const { rows, hidden } = flattenTree(outline.nodes, d.expanded);
      for (const { node, depth } of rows) {
        const mark = node.children?.length ? (d.expanded.includes(node.id) ? "▾" : "▸") : "•";
        out.push(
          btn(
            `n-${node.id}`,
            `${"  ".repeat(Math.min(depth, 8))}${mark} ${node.label}`,
            () => a.toggleNode(node.id),
            { plain: true },
          ),
        );
      }
      if (hidden) out.push(dim(`+${hidden} more rows`));
    }
    const sel = d.selectedNode && outline ? findNode(outline.nodes, d.selectedNode) : null;
    if (sel) {
      const target = nodeTarget(sel);
      out.push(head(`Selected: ${sel.label}`));
      if (sel.detail) out.push(dim(sel.detail));
      out.push(
        dim(
          target
            ? `Notes attach to ${target.file}${target.line ? `:${target.line}` : ""}`
            : "This node has no file; the note is general.",
        ),
      );
    }
    out.push(
      h.Input({
        key: "note-input",
        label: "Note for Claude",
        placeholder: "Local note; not posted anywhere",
        submitLabel: "Add",
        onSubmit: (v: unknown) => a.addNote(String(v)),
      }),
    );
    // A note converts only on the current branch's PR; the line is checked against that PR's
    // diff when the button is pressed (register.ts fetches the chunk ranges on demand).
    const convertible = !!d.currentPrId && (state.selectedPrId ?? d.currentPrId) === d.currentPrId;
    for (const n of d.notes) {
      out.push(
        h.Box({
          flexDirection: "row",
          columnGap: 1,
          children: [
            text(`${n.file ? `${n.file}${n.line ? `:${n.line}` : ""} ` : ""}${n.text}`),
            btn(`nd-${n.id}`, "Delete", () => a.deleteNote(n.id)),
            convertible && n.file
              ? btn(`nc-${n.id}`, "Convert to GitHub comment", () => a.convertNote(n.id))
              : null,
          ].filter((x) => x !== null),
        }),
      );
      if (!convertible && n.file)
        out.push(
          dim(
            d.currentPrId
              ? "  can't convert: the pane shows another PR, not this branch's"
              : "  can't convert: this branch has no PR",
          ),
        );
    }
    if (d.notes.length)
      out.push(btn("l-send", `Send notes to Claude (${d.notes.length})`, a.sendNotes));
    return out;
  }
}

/** What the Local tab's outline covers. */
export function localScopeText(
  baseBranch: string | null,
  includeUntracked: boolean,
  untracked: number,
): string {
  const base = baseBranch ? `Changes since ${baseBranch} merge base` : "Changes since HEAD";
  if (includeUntracked) return `${base}, plus ${untracked} untracked files`;
  return untracked
    ? `${base}; ${untracked} untracked files are not included`
    : `${base} (no untracked files)`;
}
