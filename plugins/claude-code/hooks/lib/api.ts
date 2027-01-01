// GitApprove HTTP client (pure: the fetch function is injected).
//
// - Base URL: GITAPPROVE_BASE_URL, default https://gitapprove.com. Only https, or
//   http://localhost / 127.0.0.1 for development.
// - Every request sends `Authorization: Bearer <GITAPPROVE_API_KEY>`.
// - `X-GitHub-Token` is sent only on the routes that write as the person (comments, inbox reply
//   / resolve / unresolve, and follow-up filing, where it is optional: it only lets the server
//   post a link reply on the thread); the server never needs it elsewhere.
// - Errors become ApiError { status, message, code? }. The key and token never appear in an
//   error message: anything the server echoes is redacted.

import type {
  ArchMapLite,
  ArchViolationsLite,
  AutomationLite,
  AutomationRunLite,
} from "./automations.ts";
import { parseRetryAfter } from "./poll.ts";
import type { EvidenceLogsResponse, LogKind, LogSide } from "./evidenceLogs.ts";
import type { FixAllLogPage } from "./fixAllLog.ts";
import type { PagesState } from "./pages.ts";
import type { PrQueueAdded, PrQueueState } from "./queue.ts";
import type { PrVersion, PrVersionList, PrVersionRequest } from "./versions.ts";
import type { OrgProductState } from "./products.ts";
import type { Stack } from "./stack.ts";
import type { SearchArgs, SearchResponse } from "./search.ts";
import type { DepAlertFix, DepAlertPage, PrDependencyReview, PrDependencySummary } from "./deps.ts";
import type {
  ConflictRun,
  DeclaredAuthor,
  PrConflictAgent,
  PrConflicts,
  PrRequirements,
} from "./agentWorkflow.ts";
import type {
  LineAccountLite,
  NeedsMeLite,
  StepChangesLite,
  TicketDetailLite,
  TicketMessageLite,
  TicketOutputLite,
  TicketPageLite,
  TicketPlanPageLite,
  TicketRunLite,
} from "./projects.ts";
import {
  LOG_PAGE_LINES,
  normalizePrActions,
  normalizeRunDetail,
  normalizeRunList,
  normalizeWorkflow,
  normalizeWorkflows,
  parseLogPage,
  type WorkflowSummary,
  runsRoutes,
} from "./runs.ts";

export const DEFAULT_BASE_URL = "https://gitapprove.com";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  /** HTTP 429: how long the server asked us to wait (Retry-After), when it said. */
  retryAfterMs?: number | null;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  /** Optional: only Retry-After is read from it. */
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  /** Optional: a streamed body, read chunk by chunk for a streamed text answer (the repository chat). */
  body?: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> };
  } | null;
}
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  /** How long the whole request may take (a fetch wrapper's default applies when absent). */
  timeoutMs?: number;
}
export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponseLike>;

// ---------------------------------------------------------------------------
// Redaction and base URL
// ---------------------------------------------------------------------------

/** Remove the known secrets, and anything shaped like one, from text that may be shown. */
export function redact(text: string, secrets: (string | null | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join("[redacted]");
  }
  return out
    .replace(/\bgtap_[A-Za-z0-9_-]{6,}/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{10,}/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [redacted]");
}

const HTTPS_RE = /^https:\/\/[^\s/?#@\\]+(\/[^\s?#]*)?$/i;
const LOCAL_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?(\/[^\s?#]*)?$/i;

/** Validate GITAPPROVE_BASE_URL. Throws ApiError (code bad_base_url) when it is not allowed. */
export function resolveBaseUrl(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return DEFAULT_BASE_URL;
  if (!HTTPS_RE.test(value) && !LOCAL_RE.test(value)) {
    throw new ApiError(
      0,
      "GITAPPROVE_BASE_URL must be an https URL (http is allowed only for localhost).",
      "bad_base_url",
    );
  }
  return value.replace(/\/+$/, "");
}

// ---------------------------------------------------------------------------
// Response shapes (loose: only the fields the pane reads)
// ---------------------------------------------------------------------------

export interface PrListItem {
  id: string;
  number: number;
  title: string;
  state: string;
  repoFullName: string | null;
  headBranch: string | null;
  ciStatus: string | null;
  authorName?: string | null;
  updatedAt?: string | number | null;
}
export interface PrFileSummary {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  reviewValue?: string | null;
}
/** Who wrote a commit or pull request: names and links only. */
export interface ProvenanceInfo {
  kind: "person" | "agent";
  agent: string | null;
  model: string | null;
  session: string | null;
  task: string | null;
  issue: string | null;
  /** Absent on older servers. */
  serviceAccount?: string | null;
}
/** GET /api/v1/repos/{repo}/blame. */
export interface BlameResult {
  blame: {
    kind: "blame" | "unavailable" | "refused" | "submodule";
    hunks?: {
      startLine: number;
      lines: number;
      commit: { oid: string; authorName: string; date: number; summary: string };
    }[];
    why?: "binary" | "too_large";
    reason?: string;
  };
  provenance?: Record<string, ProvenanceInfo>;
}

export interface PrDetail extends PrListItem {
  /** Who wrote it (absent on older servers). */
  author?: ProvenanceInfo;
  description?: string | null;
  baseBranch?: string | null;
  headSha: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  files: PrFileSummary[];
  /** The PR's GitApprove Pages preview while one is ready, else null (absent on older servers). */
  previewUrl?: string | null;
  /** Why auto-approve is waiting on the head's comments, or null. */
  openCommentsHold?: string | null;
  /** Auto-approve's recommendation in `recommend` mode, or null (absent on older servers). */
  recommendation?: {
    outcome: "approve" | "review" | "none" | "waiting";
    headline: string;
    lines: Array<{ filename: string; line: number }>;
  } | null;
  /** Its preview environment, or null (absent on older servers). */
  previewEnvironment?: {
    status: "active" | "queued" | "expired";
    expiredReason: string | null;
  } | null;
}
/** GET /api/v1/prs/{id}/merge-requirements: what the base branch's rulesets ask of a merge. */
export interface MergeRequirements {
  allowed: boolean;
  canBypass: boolean;
  requirements: { state: "met" | "unmet" | "pending"; message: string; rulesetName: string }[];
}
/** GET /api/v1/prs/{id}/code-scanning: the head's open alerts. */
export interface PrCodeScanning {
  current: boolean;
  alerts: {
    number: number;
    repoId: string;
    tool: string;
    ruleId: string;
    severity: string | null;
    level: string;
    path: string;
    startLine: number | null;
    message: string;
    isNew: boolean | null;
  }[];
}
/** A repository's open secret alerts; `repoId` is null when there are none. */
export interface OpenSecretAlerts {
  count: number;
  repoId: string | null;
}
export interface ChunkFile {
  filename: string;
  chunks: {
    id: string;
    symbol?: string | null;
    tags?: string[];
    subtags?: string[];
    startLine?: number | null;
    endLine?: number | null;
  }[];
}
/** GET /api/v1/prs/{id}/chunk-risk: the stored AI risk ranking, most risky first. */
export interface ChunkRisk {
  status: "ranked" | "partial" | "not_ranked" | "no_model";
  provider: string | null;
  chunks: {
    rank: number;
    id: string;
    filename: string;
    symbol: string;
    startLine: number;
    endLine: number;
    tags: string[];
    subtags: string[];
    strength: number;
  }[];
  unrankedChunks: number;
}
/**
 * GET /api/v1/prs/{id}/ci-burn: the PR's CI burn against the agent CI budgets that bind it. Read
 * only: the pane shows it and never raises a budget or approves a full run.
 */
export interface CiBurn {
  mode: string;
  level: number;
  advice: string;
  enforcement: "exact" | "advisory" | null;
  /** Whether the pull request is treated as agent work, and why (always set by current servers). */
  agent: { detected: boolean; label: string | null; reason?: string };
  budgets: {
    label: string;
    unit: string;
    amount: number;
    used: number;
    percent: number;
    mode: string;
    summary: string;
  }[];
}
export interface Guidance {
  recommendation: string;
  headline: string;
  bullets: string[];
}
/** GET /api/v1/prs/{id}/ci-tier: the PR's CI tier under Optimize CI and what was skipped for it. */
export interface CiTier {
  enabled: boolean;
  preset: string;
  tier: { tier: string | null; name: string; why: string[]; runs: string; held: string[] };
  skipped: { id: string }[];
  savings: { savedUsd: number; unpricedItems: number };
}
/** GET /api/v1/prs/{id}/attestations: test files CI skipped on the head because a developer
 * attested them for its exact tree, who attested, the level and the audit state (section 39). */
export interface PrAttestations {
  enabled: boolean;
  headSha: string;
  attestations: {
    id: string;
    level: "timed" | "untimed";
    identity: string;
    who: { login: string | null; name: string | null };
    commitSha: string;
    verdict: string;
    auditState: "none" | "pending" | "recheck" | "agreed" | "disagreed";
    trust: string;
    /** Whether CI honors this attestation (by default a member's, on what they pushed), and why. */
    attester?: { honored: boolean; reason: string; pusher?: "same" | "other" | "unknown" | null };
  }[];
  headPlan: {
    attestationId: string;
    skipped: string[];
    audited: string[];
    savedMinutes: number | null;
    savedUsd: number | null;
  } | null;
}
/** One line about a PR's attestations for the mod's Checks tab and the extension's This PR view;
 * null when there is nothing to show. */
export function attestationLine(a: PrAttestations | null): string | null {
  if (!a?.enabled || (!a.headPlan && a.attestations.length === 0)) return null;
  const plan = a.headPlan;
  const att = plan
    ? a.attestations.find((x) => x.id === plan.attestationId)
    : (a.attestations.find((x) => x.commitSha === a.headSha) ?? a.attestations[0]);
  const who = att ? (att.who.login ?? att.who.name ?? att.identity) : "someone";
  if (att?.attester && !att.attester.honored)
    return `Attestation ${att.attester.pusher === "unknown" ? "not counted yet" : "ignored"}: ${att.attester.reason}`;
  const head = plan
    ? `Attested tests: CI skipped ${plan.skipped.length} file(s), audited ${plan.audited.length}`
    : "Attested tests: not planned on this head yet";
  const saved =
    plan && plan.savedMinutes !== null
      ? `, saved ${plan.savedMinutes} min${plan.savedUsd !== null ? ` ($${plan.savedUsd.toFixed(2)})` : ""} vs the last full run`
      : "";
  return `${head}${saved} (${who}, ${att?.level ?? "timed"}${att && att.auditState !== "none" ? `, audit ${att.auditState}` : ""})`;
}
/** GET /api/v1/prs/{id}/acceptance-criteria: stored results only, no model call. */
export interface AcceptanceCriteria {
  configured: boolean;
  tickets: Array<{
    key: string;
    summary: string | null;
    checked: boolean;
    current: boolean;
    evidenceRun: { state: "used" | "pending" | "none" } | null;
    criteria: Array<{
      criterion: string;
      verdict: "fully" | "partially" | "not addressed" | null;
      judged: boolean;
      reason: string | null;
      /** For a met criterion: what to confirm before relying on it. */
      concern?: string | null;
      captureEvidence: {
        status: "supported" | "contradicted" | "partly" | "not-evidenced";
        items: Array<{ ref: string; file: string; startLine: number; finding: string | null }>;
      } | null;
    }>;
  }>;
  /** What the PR does that no criterion calls for (advisory; stored results). */
  beyondCriteria?: {
    applicable: boolean;
    result: {
      changes: Array<{ file: string; line?: number; change: string; reason: string }>;
      summary: string;
      incomplete: boolean;
      stale: boolean;
    } | null;
    /** Linked tickets that could not be loaded; no check runs until they can. */
    unloadedTickets?: string[];
  };
}
export interface InboxComment {
  authorLogin: string | null;
  body: string;
  createdAt?: string;
}
export interface InboxThread {
  key: string;
  kind?: string;
  path: string | null;
  line: number | null;
  /** Which side of the diff the thread is anchored to (server: lib/inbox/types.ts). */
  diffSide?: "LEFT" | "RIGHT" | null;
  /** True when the anchor no longer matches the PR head. */
  isOutdated?: boolean;
  startLine?: number | null;
  isResolved?: boolean;
  resolution?: { verdict?: string; actorKind?: string } | null;
  importance?: string | null;
  comments: InboxComment[];
  split?: { items: { text: string }[] } | null;
  /** True when the thread (its root and/or replies) calls for work after this PR. */
  followup?: boolean;
  /** The comments that call for a follow-up, oldest first. */
  followupCommentNodeIds?: string[];
}
export interface InboxCounts {
  total: number;
  unresolved: number;
  resolved: number;
  mentions: number;
  unread: number;
  awaitingYou: number;
}
export interface InboxView {
  prId: string;
  headSha?: string;
  filter?: string;
  counts: InboxCounts;
  threads: InboxThread[];
  premium?: boolean;
}
export interface AwaitingPr {
  prId: string;
  number: number;
  title: string;
  awaitingYou: number;
  unresolved: number;
  repo?: string;
}
export interface MatryoshkaNodeLite {
  id: string;
  label: string;
  detail?: string;
  children?: MatryoshkaNodeLite[];
  hasMore?: boolean;
  ranges?: { file: string; startLine: number; endLine: number }[];
}
export interface LocalOutline {
  nodes: MatryoshkaNodeLite[];
  diffHash: string;
}
export interface LocalFile {
  filename: string;
  status: "added" | "removed" | "modified" | "renamed";
  patch: string;
  additions: number;
  deletions: number;
  previousFilename?: string;
}
export interface SplitPieceLite {
  id: string;
  position: number;
  title: string;
  prNumber?: number | null;
  checkStatus?: string | null;
  reviewed?: boolean;
  files?: { path: string }[];
}
export interface SplitDtoLite {
  id: string;
  status: string;
  reason?: string | null;
  built?: boolean;
  outOfDate?: boolean;
  gate?: string | null;
  pieces: SplitPieceLite[];
  coverage?: { complete: boolean; reviewed: number; total: number };
}
export interface SplitStateLite {
  prId?: string;
  virtual: SplitDtoLite | null;
  real: SplitDtoLite | null;
  removed?: unknown;
}
export interface PublishPreflight {
  ok: boolean;
  refusals: { code: string; message: string }[];
  needsConfirmation?: boolean;
  branches?: string[];
  pieces?: { position: number; title: string }[];
}
export interface FixAllRun {
  runId?: string;
  id?: string;
  /** queued | running | succeeded | partial | failed | cancelled (lib/inbox/types.ts). */
  status: string;
  [k: string]: unknown;
}
/** GET .../inbox/fix-all/{runId} answers `{ run }`, not the run itself. */
export interface FixAllRunResponse {
  run: FixAllRun;
}

export const FOLLOWUP_KINDS = ["pr", "jira", "linear"] as const;
export type FollowupKind = (typeof FOLLOWUP_KINDS)[number];
export function isFollowupKind(v: unknown): v is FollowupKind {
  return typeof v === "string" && (FOLLOWUP_KINDS as readonly string[]).includes(v);
}
export interface FollowupItem {
  commentNodeId: string;
  authorLogin: string | null;
  excerpt: string;
  isRoot: boolean;
  available: { pr: boolean; jira: boolean; linear: boolean };
  filed: FollowupKind[];
}
export interface FollowupExisting {
  id: string;
  kind: FollowupKind;
  commentNodeId: string;
  externalId: string | null;
  url: string | null;
  title: string | null;
  createdBy: string | null;
  createdAt: number;
}
/** GET .../inbox/threads/{key}/followup */
export interface FollowupAvailability {
  commentNodeId: string | null;
  pr: boolean;
  jira: boolean;
  linear: boolean;
  reasons: { pr?: string; jira?: string; linear?: string };
  items: FollowupItem[];
  existing: FollowupExisting[];
  targets: { jira?: string; linear?: string };
}
/** POST .../inbox/threads/{key}/followup: the stored record plus whether the link reply posted. */
export type FiledFollowup = FollowupExisting & { replyPosted?: boolean };

const FOLLOWUP_ERRORS: Record<string, { text: string; detail?: boolean }> = {
  already_filed: { text: "That follow-up is already filed (or being filed) for this comment." },
  not_followup: { text: "Nothing in this thread asks for a follow-up." },
  not_followup_comment: { text: "That comment does not call for a follow-up in this thread." },
  already_resolved: { text: "The thread is resolved, so no follow-up can be filed for it." },
  no_change: {
    text: "The fix agent produced no change, so no follow-up pull request was opened.",
  },
  fork_unavailable: {
    text: "A follow-up pull request is not available for a PR that comes from a fork.",
  },
  not_author: {
    text: "Only the PR author (the API key's creator) can file a follow-up pull request.",
  },
  no_write_access: {
    text: "A follow-up pull request needs write access to the repository.",
    detail: true,
  },
  not_configured: { text: "That ticket system is not set up for your organization.", detail: true },
  demo_mode: { text: "Follow-ups are not available in demo mode." },
  provider: { text: "The ticket system did not accept the follow-up.", detail: true },
  github: { text: "GitHub did not accept the follow-up.", detail: true },
};
/**
 * A follow-up ApiError whose message is written for a person (the server's `code` says why).
 * Other errors, and codes not listed, are returned as they are.
 */
export function followupError(e: unknown): unknown {
  if (!(e instanceof ApiError) || !e.code) return e;
  const known = FOLLOWUP_ERRORS[e.code];
  if (!known) return e;
  const extra = known.detail && e.message ? ` ${e.message}` : "";
  const out = new ApiError(e.status, `${known.text}${extra}`.slice(0, 500), e.code);
  out.retryAfterMs = e.retryAfterMs;
  return out;
}

// --- Quiz me: the reviewer's own check of how well they understood the PR.
// The answer key is server-held and never sent; options arrive in this attempt's shuffled order.

export type QuizTopic =
  "what-it-does" | "data-flow" | "edge-cases" | "ac-vs-implementation" | "surprising-choice";
export interface QuizCitation {
  file: string;
  line?: number;
}
export interface QuizQuestion {
  question: string;
  topic: QuizTopic;
  /** Four options in this attempt's shuffled order; the answer sends the position shown. */
  options: string[];
  /** Null until this question is answered. */
  explanation: string | null;
  /** Null until this question is answered. */
  citations: QuizCitation[] | null;
  inferredAc: boolean;
}
export interface QuizAnswerState {
  questionIndex: number;
  chosenDisplay: number;
  correct: boolean;
  correctDisplay: number;
}
/** GET / POST .../quiz. `none`: not started (GET never starts one); `declined` stays declined. */
export interface QuizState {
  status: "none" | "declined" | "ready";
  declineReason?: string;
  setId?: string;
  attemptId?: string;
  attemptStatus?: "in_progress" | "completed";
  total?: number;
  /** Present once the attempt is complete. */
  score?: number;
  completedAt?: number | null;
  questions?: QuizQuestion[];
  answers?: QuizAnswerState[];
  /** The first unanswered question, or `total` when the attempt is complete. */
  currentIndex?: number;
  /** Where the approval rules require passing this quiz. No score of anyone. */
  requirement?: {
    mode: "approvals" | "approvals_and_merges";
    waived: string | null;
    passed: boolean;
    /** False when this key's answers do not count. */
    canPass: boolean;
    needed: number;
  };
}
// The wire counts questions and options from 1 (questionNumber, chosenOption, correctOption,
// nextQuestionNumber, currentQuestionNumber); the pane works with 0-based positions in the
// arrays it holds. These convert at the edge, so the rest of the mod keeps 0-based positions.
interface WireQuizAnswerState {
  questionNumber: number;
  chosenOption: number;
  correct: boolean;
  correctOption: number | null;
}
type WireQuizState = Omit<QuizState, "answers" | "currentIndex"> & {
  answers?: WireQuizAnswerState[];
  currentQuestionNumber?: number | null;
};
interface WireQuizAnswerResult {
  questionNumber: number;
  chosenOption: number;
  correct: boolean;
  correctOption: number;
  explanation: string;
  citations: QuizCitation[];
  nextQuestionNumber: number | null;
  completed: boolean;
  score: number;
  total: number;
}
function quizStateFromWire(w: WireQuizState): QuizState {
  const { answers, currentQuestionNumber, ...rest } = w;
  return {
    ...rest,
    ...(answers
      ? {
          answers: answers.map((a) => ({
            questionIndex: a.questionNumber - 1,
            chosenDisplay: a.chosenOption - 1,
            correct: a.correct,
            correctDisplay: a.correctOption === null ? -1 : a.correctOption - 1,
          })),
        }
      : {}),
    // null: the attempt is complete, so the "current" position is one past the last question
    ...(currentQuestionNumber !== undefined
      ? {
          currentIndex: currentQuestionNumber === null ? (w.total ?? 0) : currentQuestionNumber - 1,
        }
      : {}),
  };
}
function quizAnswerFromWire(w: WireQuizAnswerResult): QuizAnswerResult {
  return {
    questionIndex: w.questionNumber - 1,
    chosenDisplay: w.chosenOption - 1,
    correct: w.correct,
    correctDisplay: w.correctOption - 1,
    explanation: w.explanation,
    citations: w.citations,
    nextQuestionIndex: w.nextQuestionNumber === null ? null : w.nextQuestionNumber - 1,
    completed: w.completed,
    score: w.score,
    total: w.total,
  };
}
/** POST .../quiz/{attemptId}/answer. An answer is stored once; asking again returns the first. */
export interface QuizAnswerResult {
  questionIndex: number;
  chosenDisplay: number;
  correct: boolean;
  correctDisplay: number;
  explanation: string;
  citations: QuizCitation[];
  nextQuestionIndex: number | null;
  completed: boolean;
  score: number;
  total: number;
}

export const QUIZ_UNAVAILABLE_TEXT = "Quiz me is temporarily unavailable.";
const QUIZ_ERRORS: Record<number, string> = {
  402: "Quiz me needs an active GitApprove subscription or trial.",
  409: "That quiz attempt is already complete.",
  429: "Quiz me is rate limited. Try again in a few minutes.",
};
/**
 * A quiz ApiError whose message is written for a person (the status says why). 503 is the kill
 * switch (or no GitHub or model to generate from): the server's own words follow when they add
 * something. Other errors are returned as they are.
 */
export function quizError(e: unknown): unknown {
  if (!(e instanceof ApiError)) return e;
  let text = QUIZ_ERRORS[e.status];
  if (e.status === 503) {
    const extra =
      e.message &&
      e.message !== QUIZ_UNAVAILABLE_TEXT &&
      !/^GitApprove answered HTTP/.test(e.message);
    text = extra ? `${QUIZ_UNAVAILABLE_TEXT} ${e.message}` : QUIZ_UNAVAILABLE_TEXT;
  }
  if (!text) return e;
  const out = new ApiError(e.status, text.slice(0, 500), e.code);
  out.retryAfterMs = e.retryAfterMs;
  return out;
}

// --- Evidence run logs (GET .../evidence/logs). A 404 means the PR has no evidence run yet.

export const EVIDENCE_LOGS_NONE_TEXT = "No evidence run for this PR yet.";
/**
 * An evidence-logs ApiError whose message is written for a person. 404 (no run) gets its own
 * text; other errors are returned as they are.
 */
export function evidenceLogsError(e: unknown): unknown {
  if (!(e instanceof ApiError) || e.status !== 404) return e;
  return new ApiError(404, EVIDENCE_LOGS_NONE_TEXT, e.code);
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface ClientOptions {
  fetch: FetchLike;
  baseUrl?: string | null;
  apiKey?: string | null;
  githubToken?: string | null;
  /** What calls, as `name/version`, sent as X-GitApprove-Client. */
  clientName?: string;
}

type Query = Record<string, string | number | undefined | null>;
interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Resolve with the whole text body and a reader of the response headers (a log page). */
  raw?: boolean;
  /**
   * Send X-GitHub-Token (routes that write as the person). `true`: the token is required (no
   * request without it). "optional": sent when set, and the request goes without it otherwise.
   */
  github?: boolean | "optional";
  /**
   * A text answer (the repository chat): resolve with the whole text, and call `onText` with each
   * chunk as it arrives when the response streams. A JSON `{ reply }` answer (a provider that
   * cannot stream) resolves with the reply.
   */
  text?: { onText?: (chunk: string) => void; timeoutMs?: number };
}

const enc = encodeURIComponent;

/** A repository's page on GitApprove: `/g/{owner}/{repo}` (`/repos` when its name is not known). */
export function repoWebPath(fullName: string | null | undefined): string {
  return fullName ? `/g/${fullName.split("/").map(enc).join("/")}` : "/repos";
}

/** A pull request's review page on GitApprove (`/review` when its repository is not known). */
export function pullWebUrl(
  base: string,
  pr: { repoFullName: string | null; number: number },
): string {
  return pr.repoFullName
    ? `${base}${repoWebPath(pr.repoFullName)}/pulls/${pr.number}`
    : `${base}/review`;
}

/** The PR a number refers to (pure; see findPrByNumber). */
export function pickPrByNumber(
  items: PrListItem[],
  number: number,
  repo?: string | null,
): PrListItem | null {
  const same = items.filter((p) => p.number === number);
  if (repo) {
    const r = repo.toLowerCase();
    return same.find((p) => p.repoFullName?.toLowerCase() === r) ?? null;
  }
  return same.length === 1 ? same[0] : null;
}

export function createClient(options: ClientOptions) {
  const baseUrl = resolveBaseUrl(options.baseUrl);
  const apiKey = options.apiKey?.trim() || null;
  const githubToken = options.githubToken?.trim() || null;
  const secrets = [apiKey, githubToken];

  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    if (!apiKey)
      throw new ApiError(0, "Not signed in to GitApprove (no API key).", "missing_api_key");
    if (opts.github === true && !githubToken)
      throw new ApiError(
        0,
        "GITAPPROVE_GITHUB_TOKEN is not set; writes as you need your GitHub token.",
        "missing_github_token",
      );
    const qs = Object.entries(opts.query ?? {})
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${enc(k)}=${enc(String(v))}`)
      .join("&");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    };
    if (options.clientName) headers["X-GitApprove-Client"] = options.clientName;
    if (opts.github && githubToken) headers["X-GitHub-Token"] = githubToken;
    const init: FetchInit = { method, headers };
    if (opts.text?.timeoutMs) init.timeoutMs = opts.text.timeoutMs;
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    let res: FetchResponseLike;
    try {
      res = await options.fetch(`${baseUrl}${path}${qs ? `?${qs}` : ""}`, init);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new ApiError(0, redact(`Could not reach GitApprove: ${msg}`, secrets), "network");
    }
    let text = "";
    const reader = res.ok && opts.text?.onText ? res.body?.getReader?.() : undefined;
    if (reader) {
      // Streamed: hand each chunk on as it arrives; the whole text is the answer.
      // TextDecoder is global in Node and the editor hosts; this package's lib has no DOM types.
      const Decoder = (
        globalThis as unknown as {
          TextDecoder: new () => { decode(v?: Uint8Array, o?: { stream: boolean }): string };
        }
      ).TextDecoder;
      const decoder = new Decoder();
      for (;;) {
        const { done, value } = await reader.read();
        const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (chunk) {
          text += chunk;
          opts.text!.onText!(chunk);
        }
        if (done) break;
      }
      return text as T;
    }
    try {
      text = await res.text();
    } catch {
      text = "";
    }
    if (res.ok && opts.raw) {
      const header = (n: string): string | null => {
        try {
          return res.headers?.get(n) ?? null;
        } catch {
          return null;
        }
      };
      return { text, header } as T;
    }
    if (res.ok && opts.text) {
      let reply = text;
      try {
        const j = JSON.parse(text) as { reply?: unknown };
        if (j && typeof j.reply === "string") reply = j.reply;
      } catch {
        // plain text
      }
      opts.text.onText?.(reply);
      return reply as T;
    }
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!res.ok) {
      const obj = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
      const raw =
        typeof obj.error === "string"
          ? obj.error
          : typeof obj.message === "string"
            ? obj.message
            : `GitApprove answered HTTP ${res.status}.`;
      const code = typeof obj.code === "string" ? obj.code : undefined;
      const hint = res.status === 401 ? " Check GITAPPROVE_API_KEY." : "";
      const err = new ApiError(res.status, redact(raw, secrets).slice(0, 500) + hint, code);
      if (res.status === 429) {
        let header: string | null = null;
        try {
          header = res.headers?.get("retry-after") ?? res.headers?.get("Retry-After") ?? null;
        } catch {
          header = null;
        }
        err.retryAfterMs = parseRetryAfter(header, Date.now());
      }
      throw err;
    }
    if (json === null && text)
      throw new ApiError(res.status, "Invalid JSON response.", "bad_response");
    return json as T;
  }

  const prPath = (id: string) => `/api/v1/prs/${enc(id)}`;

  return {
    baseUrl,
    hasApiKey: apiKey !== null,
    hasGithubToken: githubToken !== null,
    /** Web link for a PR's review page (the Matryoshka outline lives there). */
    webUrl: (pr: { repoFullName: string | null; number: number }) => pullWebUrl(baseUrl, pr),
    repoWebUrl: (fullName: string) => `${baseUrl}${repoWebPath(fullName)}`,

    // --- PRs ---
    listPrs(opts: { number?: number; limit?: number; cursor?: string | null } = {}) {
      return request<{ items: PrListItem[]; nextCursor: string | null }>("GET", "/api/v1/prs", {
        query: { number: opts.number, limit: opts.limit, cursor: opts.cursor },
      });
    },
    /**
     * The open PR for a branch. The list route filters only by `number`, so the branch is
     * matched client-side over the first `maxPages` pages of 100 (newest first). The poll reads
     * one page; the pane, opened by the user, reads up to three (poll.ts).
     */
    async findPrForBranch(repo: string, branch: string, maxPages = 1): Promise<PrListItem | null> {
      let cursor: string | null = null;
      let fallback: PrListItem | null = null;
      for (let page = 0; page < maxPages; page++) {
        const res: { items: PrListItem[]; nextCursor: string | null } = await this.listPrs({
          limit: 100,
          cursor,
        });
        for (const pr of res.items ?? []) {
          if (pr.headBranch !== branch) continue;
          if (pr.repoFullName && pr.repoFullName.toLowerCase() !== repo.toLowerCase()) continue;
          if (pr.state === "open") return pr;
          fallback ??= pr;
        }
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return fallback;
    },
    /**
     * A PR by number (list route supports ?number=N across the org). With a known repo only that
     * repo's PR matches (never another repo's #N); with an unknown repo a match needs exactly one
     * PR with that number in the page.
     */
    async findPrByNumber(number: number, repo?: string | null): Promise<PrListItem | null> {
      const res = await this.listPrs({ number, limit: 100 });
      return pickPrByNumber(res.items ?? [], number, repo);
    },
    getPr: (id: string) => request<PrDetail>("GET", prPath(id)),
    getChunks: (id: string) => request<ChunkFile[]>("GET", `${prPath(id)}/chunks`),
    /** The stored risk ranking only: no model call, no charge (the pane never ranks). */
    getChunkRisk: (id: string) => request<ChunkRisk>("GET", `${prPath(id)}/chunk-risk`),
    /** The agent CI burn of the PR: read-only, free; budgets is empty when none applies. */
    getCiBurn: (id: string) => request<CiBurn>("GET", `${prPath(id)}/ci-burn`),
    getGuidance: (id: string) => request<Guidance>("GET", `${prPath(id)}/guidance`),
    /** Acceptance criteria with the stored check and the evidence standing; starts no check. */
    getAcceptanceCriteria: (id: string) =>
      request<AcceptanceCriteria>("GET", `${prPath(id)}/acceptance-criteria`),
    getEvidence: (id: string) => request<Record<string, unknown>>("GET", `${prPath(id)}/evidence`),
    /** The PR's CI tier (Optimize CI): read only. */
    getCiTier: (id: string) => request<CiTier>("GET", `${prPath(id)}/ci-tier`),
    getPrAttestations: (id: string) => request<PrAttestations>("GET", `${prPath(id)}/attestations`),
    /** The logs of the PR's current evidence run for one side and kind (same scope as evidence). */
    getEvidenceLogs: (id: string, side: LogSide, kind: LogKind) =>
      request<EvidenceLogsResponse>("GET", `${prPath(id)}/evidence/logs`, {
        query: { side, kind },
      }),
    // There is no v1 Matryoshka route for a PR: the PR tab shows chunks and guidance and
    // links to the web outline.

    // --- comments ---
    postComment: (
      id: string,
      body: { filename: string; line?: number; side?: "LEFT" | "RIGHT"; body: string },
    ) => request<Record<string, unknown>>("POST", `${prPath(id)}/comments`, { body, github: true }),

    // --- inbox ---
    async getAwaiting(): Promise<AwaitingPr[]> {
      const res = await request<unknown>("GET", "/api/v1/inbox/awaiting");
      if (Array.isArray(res)) return res as AwaitingPr[];
      const obj = res && typeof res === "object" ? (res as Record<string, unknown>) : {};
      const list = obj.items ?? obj.prs ?? obj.awaiting;
      return Array.isArray(list) ? (list as AwaitingPr[]) : [];
    },
    getInbox: (id: string, filter = "all") =>
      request<InboxView>("GET", `${prPath(id)}/inbox`, { query: { filter } }),
    // A native thread (comment:<id>) needs no GitHub token.
    replyToThread: (id: string, key: string, body: string) =>
      request<Record<string, unknown>>("POST", `${prPath(id)}/inbox/threads/${enc(key)}/reply`, {
        body: { body },
        github: key.startsWith("comment:") ? "optional" : true,
      }),
    resolveThread: (id: string, key: string) =>
      request<Record<string, unknown>>("POST", `${prPath(id)}/inbox/threads/${enc(key)}/resolve`, {
        body: {},
        github: key.startsWith("comment:") ? "optional" : true,
      }),
    unresolveThread: (id: string, key: string) =>
      request<Record<string, unknown>>(
        "POST",
        `${prPath(id)}/inbox/threads/${enc(key)}/unresolve`,
        { body: {}, github: key.startsWith("comment:") ? "optional" : true },
      ),
    explainThread: (id: string, key: string) =>
      request<{ eligible?: boolean; explanation?: unknown }>(
        "GET",
        `${prPath(id)}/inbox/threads/${enc(key)}/explain`,
      ),
    getThreadFollowup: (id: string, key: string, commentNodeId?: string | null) =>
      request<FollowupAvailability>("GET", `${prPath(id)}/inbox/threads/${enc(key)}/followup`, {
        query: { commentNodeId },
      }),
    /** Files a follow-up (a draft PR commits code: needs fixes:write on the key). */
    fileThreadFollowup: (
      id: string,
      key: string,
      body: { kind: FollowupKind; commentNodeId?: string | null },
    ) =>
      request<FiledFollowup>("POST", `${prPath(id)}/inbox/threads/${enc(key)}/followup`, {
        body: {
          kind: body.kind,
          ...(body.commentNodeId ? { commentNodeId: body.commentNodeId } : {}),
        },
        github: "optional",
      }),
    // --- quiz (the key's creator is the reviewer; the answer key never leaves the server) ---
    /** Resume state; reads a cached set and the creator's answers: no model call, no billing. */
    getQuiz: async (id: string) =>
      quizStateFromWire(await request<WireQuizState>("GET", `${prPath(id)}/quiz`)),
    /**
     * Start or resume the attempt (retake: a fresh attempt on the same set). The first start for
     * a PR head generates the set: one billed model call. Needs comments:write and a subscription.
     */
    startQuiz: async (id: string, opts: { retake?: boolean } = {}) =>
      quizStateFromWire(
        await request<WireQuizState>("POST", `${prPath(id)}/quiz`, {
          body: opts.retake ? { retake: true } : {},
        }),
      ),
    /** Answer one question: its 0-based position and the 0-based option position (0-3) chosen. */
    answerQuiz: async (
      id: string,
      attemptId: string,
      questionIndex: number,
      chosenDisplay: number,
    ) =>
      quizAnswerFromWire(
        await request<WireQuizAnswerResult>("POST", `${prPath(id)}/quiz/${enc(attemptId)}/answer`, {
          body: { questionNumber: questionIndex + 1, chosenOption: chosenDisplay + 1 },
        }),
      ),
    /** Asks for an evidence run of the PR's newest commit (scope evidence:write). */
    startEvidenceRun: (id: string) =>
      request<{ runId: string }>("POST", `${prPath(id)}/evidence/run`),
    startAiReview: (id: string) =>
      request<{ run: { state: string }; existing: boolean }>(
        "POST",
        `${prPath(id)}/inbox/ai-review`,
      ),
    startFixAll: (id: string, opts: { mergeMode?: string; branchMode?: string } = {}) =>
      request<{ runId: string; status: string }>("POST", `${prPath(id)}/inbox/fix-all`, {
        body: { mergeMode: opts.mergeMode ?? "none", branchMode: opts.branchMode ?? "same" },
      }),
    getFixAllRun: (id: string, runId: string) =>
      request<FixAllRunResponse>("GET", `${prPath(id)}/inbox/fix-all/${enc(runId)}`),
    getFixAllLog: (id: string, runId: string, after: number) =>
      request<FixAllLogPage>("GET", `${prPath(id)}/inbox/fix-all/${enc(runId)}/log`, {
        query: { after: String(after), full: "1" },
      }),

    // --- merge queue (queueing needs merge:write and merges the PR once the checks pass) ---
    getPrQueue: (id: string) => request<PrQueueState>("GET", `${prPath(id)}/queue`),
    queuePr: (id: string) => request<PrQueueAdded>("POST", `${prPath(id)}/queue`, { body: {} }),
    unqueuePr: (id: string) => request<{ removed: boolean }>("DELETE", `${prPath(id)}/queue`),
    // --- a different version of a PR (prs:write for the writes; billed; the AI agents product) ---
    listPrVersions: (id: string) => request<PrVersionList>("GET", `${prPath(id)}/versions`),
    createPrVersion: (id: string, body: PrVersionRequest) =>
      request<{ version: PrVersion; existing: boolean }>("POST", `${prPath(id)}/versions`, {
        body,
      }),
    buildPrVersion: (id: string, v: string) =>
      request<{ version: PrVersion }>("POST", `${prPath(id)}/versions/${enc(v)}/build`, {
        body: {},
      }),
    stopPrVersion: (id: string, v: string) =>
      request<{ version: PrVersion }>("POST", `${prPath(id)}/versions/${enc(v)}/stop`, {
        body: {},
      }),
    closePrVersionSide: (id: string, v: string, side: "original" | "version") =>
      request<{ version: PrVersion }>("POST", `${prPath(id)}/versions/${enc(v)}/close`, {
        body: { side },
      }),
    getPrStack: (id: string) => request<{ stack: Stack | null }>("GET", `${prPath(id)}/stack`),
    queueStack: (stackId: string) =>
      request<{ created: boolean; stack: Stack | null }>(
        "POST",
        `/api/v1/stacks/${encodeURIComponent(stackId)}/queue`,
        { body: {} },
      ),

    // --- products (read scope to read; billing:write and an owner or admin to switch) ---
    getOrgProducts: () => request<{ products: OrgProductState[] }>("GET", "/api/v1/org/products"),
    setOrgProduct: (change: { id: string; on: boolean }) =>
      request<{ products: OrgProductState[] }>("PATCH", "/api/v1/org/products", {
        body: { products: [change] },
      }),

    // --- git remote (forking needs git:write; the mod never mints a git token) ---
    getCloneUrl: (repo: string) =>
      request<{
        repoFullName: string;
        cloneUrl: string | null;
        host: string | null;
        writable: boolean;
        sourceOfTruth: "github" | "remote" | null;
      }>("GET", `/api/v1/repos/${enc(repo)}/clone-url`),
    /** A native pull request (a repository whose source of truth is the git remote): prs:write. */
    createNativePr: (body: {
      repoId: string;
      title: string;
      head: string;
      base?: string;
      body?: string;
      draft?: boolean;
      /** A fork of the repository (its id): a cross-fork pull request from that fork's branch. */
      headRepo?: string;
      /** Who wrote it (names and links only). */
      author?: DeclaredAuthor;
    }) =>
      request<{
        id: string;
        number: number;
        title: string;
        baseBranch: string;
        headBranch: string;
      }>("POST", "/api/v1/prs", { body }),
    /** A repository on GitApprove's git remote, with no GitHub: repos:admin (owner or admin keys). */
    createRepo: (body: { name: string; description?: string; readme?: boolean }) =>
      request<{ id: string; fullName: string; defaultBranch: string }>("POST", "/api/v1/repos", {
        body,
      }),
    createFork: (repo: string, label: string) =>
      request<{ id: string; repoId: string; label: string; cloneUrl: string | null }>(
        "POST",
        `/api/v1/repos/${enc(repo)}/forks`,
        { body: { label } },
      ),

    // --- repository chat (comments:write; billed as one chat message) ---
    /** Ask about a repository; the answer streams into `onText`, and resolves whole. */
    askRepo: (
      repo: string,
      question: string,
      opts: { ref?: string; onText?: (chunk: string) => void } = {},
    ) =>
      request<string>("POST", `/api/v1/repos/${enc(repo)}/chat`, {
        body: {
          messages: [{ role: "user", content: question }],
          ...(opts.ref ? { ref: opts.ref } : {}),
        },
        text: { onText: opts.onText, timeoutMs: 15 * 60_000 },
      }),

    // --- search (read): the org's code, symbols, repositories and pull requests ---
    search: (a: SearchArgs) =>
      request<SearchResponse>("GET", "/api/v1/search", {
        query: {
          q: a.q,
          type: a.type,
          repo: a.repo,
          regex: a.regex ? "1" : undefined,
          cursor: a.cursor,
        },
      }),

    // --- Dependency alerts (deps:read for alerts, deps:write to fix, read for a PR's review) ---
    /** The repository's open dependency alerts (one page of up to 200). */
    listDependencyAlerts: (repo: string) =>
      request<DepAlertPage>("GET", `/api/v1/repos/${enc(repo)}/dependency-alerts`, {
        query: { state: "open", limit: 200 },
      }),
    /** Fix one alert manually: commits the fix and opens a pull request (deps:write, maintain). */
    fixDependencyAlert: (repo: string, number: number) =>
      request<DepAlertFix>("POST", `/api/v1/repos/${enc(repo)}/dependency-alerts/${number}/fix`),
    /** Fix every fixable alert manually: one run (combined pull request by default; grouped opens one maintained pull request per group or package) (deps:write, maintain). */
    fixAllDependencyAlerts: (repo: string) =>
      request<DepAlertFix>("POST", `/api/v1/repos/${enc(repo)}/dependency-alerts/fix-all`),
    /** Who last changed each line at a commit, with each commit's provenance (git remote only). */
    getBlame: (repo: string, ref: string, path: string) =>
      request<BlameResult>(
        "GET",
        `/api/v1/repos/${enc(repo)}/blame?ref=${enc(ref)}&path=${enc(path)}`,
      ),
    // --- conflicts and approval requirements (read) ---
    getPrConflicts: (id: string) => request<PrConflicts>("GET", `${prPath(id)}/conflicts`),
    getConflictAgent: (id: string) =>
      request<PrConflictAgent>("GET", `${prPath(id)}/conflicts/agent`),
    /** Commits the merge of the base to the PR's branch, and is billed (prs:write, git:write). */
    startConflictAgent: (id: string) =>
      request<{ run: ConflictRun }>("POST", `${prPath(id)}/conflicts/agent`),
    getPrRequirements: (id: string) => request<PrRequirements>("GET", `${prPath(id)}/requirements`),

    /** A pull request's dependency review (what it changes, the advisories it adds or fixes). */
    getPrDependencies: (id: string) =>
      request<PrDependencyReview>("GET", `${prPath(id)}/dependencies`),
    /** The stored AI summary of those updates (free to read; written on the web or the CLI). */
    getDependencySummary: (id: string) =>
      request<PrDependencySummary>("GET", `${prPath(id)}/dependencies/summary`),

    // --- Rulesets and secret scanning (read only) ---
    getMergeRequirements: (id: string) =>
      request<MergeRequirements>("GET", `${prPath(id)}/merge-requirements`),
    getPrCodeScanning: (id: string) =>
      request<PrCodeScanning>("GET", `${prPath(id)}/code-scanning`),
    /** Every page of the repository's open secret alerts, counted. */
    async countOpenSecretAlerts(repo: string): Promise<OpenSecretAlerts> {
      let count = 0;
      let repoId: string | null = null;
      let cursor: string | undefined;
      do {
        const page = await request<{ alerts: { repoId: string }[]; nextCursor: string | null }>(
          "GET",
          `/api/v1/repos/${enc(repo)}/secret-alerts`,
          { query: { state: "open", limit: 200, cursor } },
        );
        count += page.alerts.length;
        repoId ??= page.alerts[0]?.repoId ?? null;
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return { count, repoId };
    },

    // --- Actions runs (actions:read; the writes need actions:write and start billable compute) ---
    listRuns: async (
      repo: string,
      q: {
        branch?: string | null;
        workflow?: string | null;
        limit?: number;
        cursor?: string | null;
      } = {},
    ) =>
      normalizeRunList(
        await request<unknown>("GET", runsRoutes.runs(repo), {
          query: {
            branch: q.branch ?? undefined,
            workflow: q.workflow ?? undefined,
            limit: q.limit,
            cursor: q.cursor ?? undefined,
          },
        }),
      ),
    getRun: async (repo: string, number: number) =>
      normalizeRunDetail(await request<unknown>("GET", runsRoutes.run(repo, number))),
    /** A pull request's Actions runs of its head, with checks per context and billed totals. */
    getPrActions: async (prId: string) =>
      normalizePrActions(await request<unknown>("GET", runsRoutes.prActions(prId))),
    listWorkflows: async (repo: string) =>
      normalizeWorkflows(await request<unknown>("GET", runsRoutes.workflows(repo))),
    /** One workflow: whether it can be run by hand, and the inputs it declares. */
    getWorkflow: async (repo: string, file: string) =>
      normalizeWorkflow(await request<unknown>("GET", runsRoutes.workflow(repo, file))),
    /** The valid workflows of the repository that declare `workflow_dispatch`, with their inputs. */
    async listDispatchableWorkflows(repo: string): Promise<WorkflowSummary[]> {
      const all = (await this.listWorkflows(repo)).filter((w) => w.state !== "invalid");
      const found = await Promise.all(
        all.map((w) => this.getWorkflow(repo, w.id).catch(() => null)),
      );
      return found.filter((w): w is WorkflowSummary => w !== null && w.dispatchable);
    },
    /** Log lines after line `after`: one page of at most 5000, each prefixed with its time. */
    getJobLogs: async (repo: string, jobId: string, after: number) => {
      const r = await request<{ text: string; header(n: string): string | null }>(
        "GET",
        runsRoutes.jobLogs(repo, jobId),
        { query: { after, limit: LOG_PAGE_LINES, timestamps: 1 }, raw: true },
      );
      return parseLogPage(r.text, r.header, after);
    },
    rerunRun: async (repo: string, number: number, failedOnly: boolean) => {
      const r = await request<unknown>("POST", runsRoutes.rerun(repo, number), {
        body: { failedOnly },
      });
      return { number: normalizeRunDetail(r)?.run.number ?? null };
    },
    cancelRun: (repo: string, number: number) =>
      request<unknown>("POST", runsRoutes.cancel(repo, number), { body: {} }),
    rerunJob: (repo: string, jobId: string) =>
      request<unknown>("POST", runsRoutes.jobRerun(repo, jobId), { body: {} }),
    cancelJob: (repo: string, jobId: string) =>
      request<unknown>("POST", runsRoutes.jobCancel(repo, jobId), { body: {} }),
    dispatchWorkflow: async (
      repo: string,
      workflow: string,
      body: { ref: string; inputs: Record<string, string> },
    ) => {
      const r = await request<unknown>("POST", runsRoutes.dispatch(repo, workflow), { body });
      return { number: normalizeRunDetail(r)?.run.number ?? null };
    },

    // --- Pages (pages:read; the mod only reads) ---
    getPagesSite: (repo: string) => request<PagesState>("GET", `/api/v1/repos/${enc(repo)}/pages`),

    // --- architecture and automations (read only) ---
    getArchitectureMap: (repo: string) =>
      request<ArchMapLite>("GET", `/api/v1/repos/${enc(repo)}/architecture/map`),
    getArchitectureViolations: (repo: string) =>
      request<ArchViolationsLite>("GET", `/api/v1/repos/${enc(repo)}/architecture/violations`),
    listAutomations: () => request<{ automations: AutomationLite[] }>("GET", "/api/v1/automations"),
    listAutomationRuns: (id: string) =>
      request<{ runs: AutomationRunLite[]; nextCursor: string | null }>(
        "GET",
        `/api/v1/automations/${enc(id)}/runs`,
      ),

    // --- split ---
    getSplit: (id: string) => request<SplitStateLite>("GET", `${prPath(id)}/split`),
    planSplit: (id: string, guidance?: string) =>
      request<{ ok: boolean; split: SplitDtoLite }>("POST", `${prPath(id)}/split/plan`, {
        body: guidance ? { guidance } : {},
      }),
    buildSplit: (id: string) =>
      request<{ ok: boolean; split: SplitDtoLite }>("POST", `${prPath(id)}/split/build`, {
        body: { kind: "virtual" },
      }),
    splitPreflight: (id: string, opts: { confirmUnbuilt?: boolean } = {}) =>
      request<PublishPreflight>("GET", `${prPath(id)}/split/publish`, {
        query: { confirmUnbuilt: opts.confirmUnbuilt ? "1" : undefined },
      }),
    publishSplit: (id: string, opts: { confirmUnbuilt?: boolean } = {}) =>
      request<{ ok: boolean; split: SplitDtoLite }>("POST", `${prPath(id)}/split/publish`, {
        body: opts.confirmUnbuilt ? { confirmUnbuilt: true } : {},
      }),

    // --- projects: tickets (tickets:read; posting and approving need tickets:write) ---
    listTickets: (
      q: {
        repo?: string | null;
        needs?: "person";
        closed?: boolean;
        limit?: number;
        cursor?: string | null;
      } = {},
    ) =>
      request<TicketPageLite>("GET", "/api/v1/tickets", {
        query: {
          repo: q.repo,
          needs: q.needs,
          closed: q.closed === undefined ? undefined : String(q.closed),
          sort: "updated",
          limit: q.limit,
          cursor: q.cursor,
        },
      }),
    getTicket: (id: string) => request<TicketDetailLite>("GET", `/api/v1/tickets/${enc(id)}`),
    getTicketPlan: (id: string) =>
      request<TicketPlanPageLite>("GET", `/api/v1/tickets/${enc(id)}/plan`),
    /** Starts the agent, which is billed: ask before calling. */
    approveTicketPlan: (id: string, planId: string, revision: number) =>
      request<TicketPlanPageLite>("POST", `/api/v1/tickets/${enc(id)}/plan/approve`, {
        body: { planId, revision },
      }),
    listTicketMessages: (id: string, q: { limit?: number; beforeSeq?: number } = {}) =>
      request<{ messages: TicketMessageLite[]; more: boolean }>(
        "GET",
        `/api/v1/tickets/${enc(id)}/messages`,
        { query: { limit: q.limit, beforeSeq: q.beforeSeq } },
      ),
    /** A message may start the agent, which is billed: ask before calling. */
    postTicketMessage: (id: string, body: string, clientId?: string) =>
      request<unknown>("POST", `/api/v1/tickets/${enc(id)}/messages`, {
        body: clientId ? { body, clientId } : { body },
      }),
    listTicketRuns: (id: string) =>
      request<{ runs: TicketRunLite[] }>("GET", `/api/v1/tickets/${enc(id)}/runs`),
    getTicketOutput: (id: string) =>
      request<TicketOutputLite>("GET", `/api/v1/tickets/${enc(id)}/output`),
    getStepChanges: (id: string, stepId: string) =>
      request<StepChangesLite>("GET", `/api/v1/tickets/${enc(id)}/steps/${enc(stepId)}/review`),
    /** `undone` commits the lines as they were before the step: ask before calling. */
    reviewTicketStep: (
      id: string,
      stepId: string,
      change: { path: string; hunk: number; verdict: "kept" | "undone" },
    ) =>
      request<unknown>("POST", `/api/v1/tickets/${enc(id)}/steps/${enc(stepId)}/review`, {
        body: change,
      }),
    getNeedsMe: () => request<NeedsMeLite>("GET", "/api/v1/needs-me"),
    getLineHistory: (repo: string, path: string, line: number, ref: string) =>
      request<{ account: LineAccountLite }>("GET", `/api/v1/repos/${enc(repo)}/line-history`, {
        query: { path, line, ref },
      }),

    // --- local ---
    localMatryoshka: (body: { repoFullName?: string; baseSha?: string; files: LocalFile[] }) =>
      request<LocalOutline>("POST", "/api/v1/local/matryoshka", { body }),
  };
}

export type GitApproveClient = ReturnType<typeof createClient>;
