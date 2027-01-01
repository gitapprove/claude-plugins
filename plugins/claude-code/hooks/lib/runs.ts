// GitApprove Actions runs (the public v1 API under /api/v1/repos/{repo}/actions): the routes the
// plugins call, the response shapes they read, the arguments of /gitapprove-runs, the texts, and the
// pure planning of a live log read. Shared with the VS Code extension through
// plugins/vscode/src/shared.ts.
//
// EVERY route and field name a plugin assumes about the Actions API is in this file, so a mismatch
// with the server is fixed here and nowhere else:
//   - `runsRoutes`: the paths;
//   - the `normalize*` functions: the field names, read loosely (camelCase as the data views
//     RunView, JobView and StepView in lib/data/actions-runs.ts name them, snake_case as GitHub's
//     REST API does, times as epoch milliseconds or ISO strings, a list as an array or under
//     `runs`, `jobs`, `items` or `workflow_runs`).
// The scopes are `actions:read` (list, view,
// logs) and `actions:write` (dispatch, rerun, cancel).
//
// A run's log is the repository's own workflow output, so it is untrusted text. It is shown as
// text only: control characters (terminal escapes included) are removed first, and nothing in it
// is read as a decision or as markup.

import { repoWebPath } from "./api.ts";
import { plainLogText } from "./evidenceLogs.ts";

export const RUNS_READ_SCOPE = "actions:read";
export const RUNS_WRITE_SCOPE = "actions:write";

const enc = encodeURIComponent;
/** The server takes a workflow by file name or path; the file name keeps the URL simple. */
const fileName = (file: string): string => file.split("/").pop() || file;

/** The only place the Actions paths are spelled. `repo` is `owner/name`. */
export const runsRoutes = {
  workflows: (repo: string) => `/api/v1/repos/${enc(repo)}/actions/workflows`,
  /** One workflow by file name or path: its `dispatchable` flag and `dispatchInputs`. */
  workflow: (repo: string, file: string) =>
    `/api/v1/repos/${enc(repo)}/actions/workflows/${enc(fileName(file))}`,
  runs: (repo: string) => `/api/v1/repos/${enc(repo)}/actions/runs`,
  run: (repo: string, number: number) => `/api/v1/repos/${enc(repo)}/actions/runs/${number}`,
  rerun: (repo: string, number: number) =>
    `/api/v1/repos/${enc(repo)}/actions/runs/${number}/rerun`,
  cancel: (repo: string, number: number) =>
    `/api/v1/repos/${enc(repo)}/actions/runs/${number}/cancel`,
  jobRerun: (repo: string, jobId: string) =>
    `/api/v1/repos/${enc(repo)}/actions/jobs/${enc(jobId)}/rerun`,
  jobCancel: (repo: string, jobId: string) =>
    `/api/v1/repos/${enc(repo)}/actions/jobs/${enc(jobId)}/cancel`,
  /**
   * Plain text, one log line per line; query `after` (the last line number already read, 0 for
   * the start) and `limit` (at most 5000); the paging is in the `x-log-*` response headers.
   */
  jobLogs: (repo: string, jobId: string) =>
    `/api/v1/repos/${enc(repo)}/actions/jobs/${enc(jobId)}/logs`,
  dispatch: (repo: string, workflow: string) =>
    `/api/v1/repos/${enc(repo)}/actions/workflows/${enc(fileName(workflow))}/dispatches`,
  /** A pull request's Actions runs of its head, with each job's status context and state. */
  prActions: (prId: string) => `/api/v1/prs/${enc(prId)}/actions`,
};

// ---------------------------------------------------------------------------
// Shapes

export type RunStatus = "queued" | "in_progress" | "completed" | string;

export interface StepSummary {
  index: number;
  name: string;
  status: string | null;
  conclusion: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

export interface JobSummary {
  id: string;
  key: string;
  name: string;
  status: RunStatus;
  conclusion: string | null;
  startedAt: number | null;
  completedAt: number | null;
  /** The commit status context this job reports, on a pull request's runs. */
  context: string | null;
  /** The state that context reports: pending, success, failure or error. */
  state: string | null;
  error: string | null;
  environment: string | null;
  steps: StepSummary[];
}

export interface RunSummary {
  id: string | null;
  repoId: string | null;
  number: number;
  workflowFile: string | null;
  workflowName: string;
  event: string;
  branch: string | null;
  sha: string | null;
  actor: string | null;
  status: RunStatus;
  conclusion: string | null;
  attempt: number;
  approvalState: string | null;
  createdAt: number | null;
  startedAt: number | null;
  completedAt: number | null;
  /** The run's page on GitApprove, when the server says. */
  url: string | null;
  prId: string | null;
}

export interface PrActions {
  prId: string | null;
  number: number | null;
  headSha: string | null;
  runs: RunDetail[];
}

export interface RunDetail {
  run: RunSummary;
  jobs: JobSummary[];
}

export interface RunList {
  runs: RunSummary[];
  nextCursor: string | null;
}

export interface WorkflowInput {
  name: string;
  required: boolean;
  default: string | null;
  description: string | null;
  /** `string`, `boolean`, `choice`, `number` or `environment`. */
  type: string;
  /** The choices of a `choice` input. */
  options: string[];
}

export interface WorkflowSummary {
  /** The path the server lists it under (`.github/workflows/ci.yml`). */
  id: string;
  file: string | null;
  name: string;
  /** `valid`, `invalid` or `disabled`; null when the server does not say. */
  state: string | null;
  /** Known only from the workflow's own read (GET .../workflows/{file}); false in a list. */
  dispatchable: boolean;
  inputs: WorkflowInput[];
}

export interface LogLine {
  /** 1-based, across the job attempt. */
  n: number;
  text: string;
}

export interface LogPage {
  lines: LogLine[];
  totalLines: number | null;
  /** True when lines after the last one returned exist (`x-log-has-more`). */
  hasMore: boolean | null;
  /** The job had completed when the read began (`x-log-complete`); null when not said. */
  complete: boolean | null;
  /** The `after` of the next read (`x-log-next-after`). */
  nextAfter: number | null;
}

// ---------------------------------------------------------------------------
// Loose readers

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const pick = (o: Obj, ...names: string[]): unknown => {
  for (const n of names) if (o[n] !== undefined && o[n] !== null) return o[n];
  return undefined;
};
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Epoch milliseconds from a number or an ISO string. */
export function toMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}
const listOf = (raw: unknown, ...names: string[]): unknown[] => {
  if (Array.isArray(raw)) return raw;
  if (isObj(raw)) for (const n of names) if (Array.isArray(raw[n])) return raw[n] as unknown[];
  return [];
};

export function normalizeStep(raw: unknown, i = 0): StepSummary | null {
  if (!isObj(raw)) return null;
  return {
    index: num(pick(raw, "index", "idx", "number")) ?? i,
    name: plainLogText(str(pick(raw, "name")) ?? `Step ${i + 1}`),
    status: str(pick(raw, "status")),
    conclusion: str(pick(raw, "conclusion")),
    startedAt: toMs(pick(raw, "startedAt", "started_at")),
    completedAt: toMs(pick(raw, "finishedAt", "completedAt", "completed_at", "finished_at")),
  };
}

export function normalizeJob(raw: unknown): JobSummary | null {
  if (!isObj(raw)) return null;
  const id = str(pick(raw, "id"));
  if (!id) return null;
  const steps = listOf(pick(raw, "steps"))
    .map((s, i) => normalizeStep(s, i))
    .filter((s): s is StepSummary => s !== null);
  return {
    id,
    key: str(pick(raw, "jobKey", "job_key", "key")) ?? id,
    name: plainLogText(str(pick(raw, "name")) ?? str(pick(raw, "jobKey", "job_key")) ?? id),
    status: str(pick(raw, "status")) ?? "queued",
    conclusion: str(pick(raw, "conclusion")),
    startedAt: toMs(pick(raw, "startedAt", "started_at")),
    completedAt: toMs(pick(raw, "completedAt", "completed_at")),
    context: str(pick(raw, "context")),
    state: str(pick(raw, "state")),
    error: str(pick(raw, "error")),
    environment: str(pick(raw, "environment")),
    steps,
  };
}

export function normalizeRun(raw: unknown): RunSummary | null {
  if (!isObj(raw)) return null;
  const number = num(pick(raw, "number", "run_number"));
  if (number === null) return null;
  return {
    id: str(pick(raw, "id")),
    repoId: str(pick(raw, "repoId", "repo_id")),
    number,
    workflowFile: str(pick(raw, "workflowFile", "workflow_file", "path")),
    workflowName: plainLogText(
      str(pick(raw, "workflowName", "workflow_name", "name")) ??
        str(pick(raw, "workflowFile", "workflow_file", "path")) ??
        "workflow",
    ),
    event: str(pick(raw, "event")) ?? "",
    branch: str(pick(raw, "headBranch", "head_branch", "branch")),
    sha: str(pick(raw, "headSha", "head_sha", "sha")),
    actor: str(pick(raw, "actor")),
    status: str(pick(raw, "status")) ?? "queued",
    conclusion: str(pick(raw, "conclusion")),
    attempt: num(pick(raw, "attempt", "run_attempt")) ?? 1,
    approvalState: str(pick(raw, "approvalState", "approval_state")),
    createdAt: toMs(pick(raw, "createdAt", "created_at")),
    startedAt: toMs(pick(raw, "startedAt", "started_at", "run_started_at")),
    completedAt: toMs(pick(raw, "completedAt", "completed_at", "updated_at")),
    url: str(pick(raw, "url", "html_url")),
    prId: str(pick(raw, "prId", "pr_id")),
  };
}

/** A pull request's runs (`{ runs: [{ run, jobs }] }`), each job with its check context. */
export function normalizePrActions(raw: unknown): PrActions {
  const o = isObj(raw) ? raw : {};
  return {
    prId: str(pick(o, "prId", "pr_id")),
    number: num(pick(o, "number")),
    headSha: str(pick(o, "headSha", "head_sha")),
    runs: listOf(o, "runs")
      .map(normalizeRunDetail)
      .filter((r): r is RunDetail => r !== null),
  };
}

export function normalizeRunList(raw: unknown): RunList {
  const runs = listOf(raw, "runs", "items", "workflow_runs")
    .map(normalizeRun)
    .filter((r): r is RunSummary => r !== null);
  const cursor = isObj(raw) ? str(pick(raw, "nextCursor", "next_cursor")) : null;
  return { runs, nextCursor: cursor };
}

/** `{ run, jobs }`, or the run with a `jobs` array in it. Null when there is no run in it. */
export function normalizeRunDetail(raw: unknown): RunDetail | null {
  if (!isObj(raw)) return null;
  const run = normalizeRun(isObj(raw.run) ? raw.run : raw);
  if (!run) return null;
  const jobs = listOf(isObj(raw.run) ? raw.jobs : (raw.jobs ?? raw.run), "jobs")
    .map(normalizeJob)
    .filter((j): j is JobSummary => j !== null);
  return { run, jobs };
}

const inputOf = (name: string, v: unknown): WorkflowInput => {
  const o = isObj(v) ? v : {};
  const options = Array.isArray(o.options)
    ? o.options.filter((x): x is string => typeof x === "string")
    : [];
  return {
    name,
    required: o.required === true,
    default: str(o.default),
    description: str(o.description),
    type: str(o.type) ?? (options.length ? "choice" : "string"),
    options,
  };
};

/**
 * The workflows of a list (`{ workflows: [{ path, name, state }] }`), or one workflow's own read
 * (`dispatchable`, `dispatchInputs`), which `normalizeWorkflow` reads.
 */
export function normalizeWorkflows(raw: unknown): WorkflowSummary[] {
  return listOf(raw, "workflows", "items")
    .map(normalizeWorkflow)
    .filter((w): w is WorkflowSummary => w !== null);
}

export function normalizeWorkflow(w: unknown): WorkflowSummary | null {
  if (!isObj(w)) return null;
  const file = str(pick(w, "path", "file", "workflowFile"));
  const id = str(pick(w, "id")) ?? file;
  if (!id) return null;
  const rawInputs = pick(w, "dispatchInputs", "inputs");
  const inputs: WorkflowInput[] = Array.isArray(rawInputs)
    ? rawInputs
        .filter(isObj)
        .map((i) => inputOf(str(i.name) ?? "", i))
        .filter((i) => i.name)
    : isObj(rawInputs)
      ? Object.entries(rawInputs).map(([name, v]) => inputOf(name, v))
      : [];
  const dispatch = pick(w, "dispatchable", "workflowDispatch", "workflow_dispatch");
  return {
    id,
    file,
    name: plainLogText(str(pick(w, "name")) ?? file ?? id),
    state: str(pick(w, "state")),
    dispatchable: dispatch === true,
    inputs,
  };
}

/**
 * A page of a job's log as the API answers it: the lines as text (one per line) and the paging in
 * headers. Numbered from the first line the headers name (`x-log-first-line`), else `after + 1`.
 * `header` reads a response header (any case) or null.
 */
export function parseLogPage(
  text: string,
  header: (name: string) => string | null,
  after: number,
): LogPage {
  const rows = text === "" ? [] : text.split("\n");
  if (rows.length && rows[rows.length - 1] === "") rows.pop();
  const first = Number(header("x-log-first-line"));
  const start =
    Number.isInteger(first) && first >= 1 && header("x-log-first-line") ? first : after + 1;
  const bool = (n: string): boolean | null => {
    const v = header(n);
    return v === "true" ? true : v === "false" ? false : null;
  };
  const total = Number(header("x-log-total-lines"));
  const next = Number(header("x-log-next-after"));
  return {
    lines: rows.map((t, i) => ({ n: start + i, text: t })),
    totalLines: header("x-log-total-lines") && Number.isFinite(total) ? total : null,
    hasMore: bool("x-log-has-more"),
    complete: bool("x-log-complete"),
    nextAfter: header("x-log-next-after") && Number.isFinite(next) ? next : null,
  };
}

// ---------------------------------------------------------------------------
// Status

export const isRunActive = (r: { status: string }): boolean => r.status !== "completed";

const CONCLUSION_MARK: Record<string, string> = {
  success: "✓",
  failure: "✗",
  timed_out: "✗",
  cancelled: "⊘",
  skipped: "-",
  action_required: "!",
  neutral: "-",
};

/** One character for a run, job or step: ✓ ✗ ⊘ … or ○ for one not yet started. */
export function statusMark(x: { status?: string | null; conclusion: string | null }): string {
  if (x.conclusion) return CONCLUSION_MARK[x.conclusion] ?? "?";
  if (x.status === "in_progress") return "…";
  if (x.status === "queued" || x.status === "waiting") return "○";
  return "?";
}

/** The word for a run: its conclusion, or its status while it has none. */
export function statusWord(x: { status: string; conclusion: string | null }): string {
  return x.conclusion ?? x.status.replace(/_/g, " ");
}

export function durationText(startedAt: number | null, completedAt: number | null, now: number) {
  if (startedAt === null) return "";
  const s = Math.max(0, Math.round(((completedAt ?? now) - startedAt) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** One line: `✓ CI #12 push main 3f2a1b9 by alice, 2m 4s`. */
export function runLine(r: RunSummary, now = Date.now()): string {
  const dur = durationText(r.startedAt, r.completedAt, now);
  return (
    `${statusMark(r)} ${r.workflowName} #${r.number} ${statusWord(r)}` +
    `${r.event ? ` · ${r.event}` : ""}${r.branch ? ` · ${plainLogText(r.branch)}` : ""}` +
    `${r.sha ? ` · ${r.sha.slice(0, 7)}` : ""}${r.actor ? ` · ${plainLogText(r.actor)}` : ""}` +
    `${r.attempt > 1 ? ` · attempt ${r.attempt}` : ""}${dur ? ` · ${dur}` : ""}`
  );
}

export function runsListText(
  scope: { repo: string | null; branch: string | null },
  list: RunList,
  now = Date.now(),
): string {
  const where = scope.branch ? `${scope.repo ?? "this repository"} ${scope.branch}` : scope.repo;
  if (!list.runs.length) return `No Actions runs for ${where ?? "this repository"}.`;
  const out = [`Actions runs for ${where}:`, ...list.runs.map((r) => `  ${runLine(r, now)}`)];
  if (list.nextCursor) out.push("More runs exist: narrow with --branch or --workflow.");
  return out.join("\n");
}

export function runDetailText(d: RunDetail, now = Date.now()): string {
  const out = [runLine(d.run, now)];
  if (d.run.approvalState === "required")
    out.push(
      "Waiting for approval: someone with write access must approve this run in GitApprove.",
    );
  if (!d.jobs.length) out.push("  (no jobs yet)");
  for (const j of d.jobs) {
    const dur = durationText(j.startedAt, j.completedAt, now);
    out.push(
      `  ${statusMark(j)} ${j.name} (${j.id}) ${statusWord(j)}${dur ? ` · ${dur}` : ""}${j.context ? ` · check ${plainLogText(j.context)}${j.state ? ` (${j.state})` : ""}` : ""}${j.environment ? ` · environment ${plainLogText(j.environment)}` : ""}`,
    );
    if (j.error) out.push(`      ${plainLogText(j.error)}`);
    for (const s of j.steps) out.push(`      ${statusMark(s)} ${s.index + 1}. ${s.name}`);
  }
  return out.join("\n");
}

/** A pull request's checks per context, then its runs with billed totals. */
export function prActionsText(a: PrActions, now = Date.now()): string {
  if (!a.runs.length) return "No Actions runs for this pull request's head.";
  const out: string[] = [];
  for (const d of a.runs) {
    out.push(runLine(d.run, now));
    for (const j of d.jobs)
      out.push(
        `  ${statusMark(j)} ${j.context ? plainLogText(j.context) : j.name}: ${j.state ?? statusWord(j)}`,
      );
  }
  return out.join("\n");
}

/** The run's page on GitApprove: the server's `url`, else built from the repository's name. */
export function runWebUrl(
  base: string,
  r: Pick<RunSummary, "url" | "number">,
  repo: string | null,
): string | null {
  if (r.url && /^https?:\/\//i.test(r.url)) return r.url;
  return repo ? `${base}${repoWebPath(repo)}/actions/runs/${r.number}` : null;
}

// ---------------------------------------------------------------------------
// /gitapprove-runs

export const RUNS_USAGE =
  "Usage: /gitapprove-runs [list [--all] [--workflow <file>] | view <n> | logs <job> [--run <n>] | rerun <n> [--failed] [--yes] | cancel <n> [--yes] | rerun-job <job> [--run <n>] [--yes] | cancel-job <job> [--run <n>] [--yes] | dispatch <workflow> [--ref <branch>] [--input key=value ...] [--yes]]";

export type RunsCommand =
  | { action: "list"; all: boolean; workflow: string | null }
  | { action: "view"; number: number }
  | { action: "logs"; job: string; run: number | null }
  | { action: "rerun"; number: number; failedOnly: boolean; yes: boolean }
  | { action: "cancel"; number: number; yes: boolean }
  | { action: "rerun-job" | "cancel-job"; job: string; run: number | null; yes: boolean }
  | {
      action: "dispatch";
      workflow: string;
      ref: string | null;
      inputs: Record<string, string>;
      yes: boolean;
    };

const WRITE_ACTIONS = ["rerun", "cancel", "rerun-job", "cancel-job", "dispatch"] as const;
/** A write starts billable compute or ends a run, so it must be named; `--yes` confirms it. */
export const isRunsWrite = (c: RunsCommand): boolean =>
  (WRITE_ACTIONS as readonly string[]).includes(c.action);

const runNumber = (s: string | undefined): number | null => {
  if (!s) return null;
  const m = /^#?(\d{1,9})$/.exec(s);
  return m ? Number(m[1]) : null;
};

export function parseRunsArgs(arg: string): RunsCommand | { error: string } {
  const words = arg.trim().split(/\s+/).filter(Boolean);
  const action = (words.shift() ?? "list").toLowerCase();
  let yes = false;
  let failed = false;
  let all = false;
  let ref: string | null = null;
  let run: number | null = null;
  let workflow: string | null = null;
  const inputs: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const eq = /^--(ref|run|workflow|input)=(.*)$/.exec(w);
    const flag = eq ? `--${eq[1]}` : w;
    if (flag === "--yes") yes = true;
    else if (flag === "--failed") failed = true;
    else if (flag === "--all") all = true;
    else if (flag === "--ref" || flag === "--run" || flag === "--workflow" || flag === "--input") {
      const v = eq ? eq[2] : words[++i];
      if (!v) return { error: `${flag} needs a value. ${RUNS_USAGE}` };
      if (flag === "--ref") ref = v;
      else if (flag === "--workflow") workflow = v;
      else if (flag === "--run") {
        const n = runNumber(v);
        if (n === null) return { error: `--run needs a run number. ${RUNS_USAGE}` };
        run = n;
      } else {
        const m = /^([A-Za-z_][\w-]*)=([\s\S]*)$/.exec(v);
        if (!m) return { error: `--input needs name=value. ${RUNS_USAGE}` };
        inputs[m[1]!] = m[2]!;
      }
    } else if (w.startsWith("--")) return { error: `Unknown option ${w}. ${RUNS_USAGE}` };
    else rest.push(w);
  }
  const needNumber = (): number | { error: string } => {
    const n = runNumber(rest[0]);
    return n === null || rest.length !== 1
      ? { error: `${action} needs one run number. ${RUNS_USAGE}` }
      : n;
  };
  switch (action) {
    case "list":
      return rest.length ? { error: RUNS_USAGE } : { action: "list", all, workflow };
    case "view": {
      const n = needNumber();
      return typeof n === "number" ? { action: "view", number: n } : n;
    }
    case "logs":
      return rest.length === 1
        ? { action: "logs", job: rest[0]!, run }
        : { error: `logs needs one job (an id or a name). ${RUNS_USAGE}` };
    case "rerun": {
      const n = needNumber();
      return typeof n === "number" ? { action: "rerun", number: n, failedOnly: failed, yes } : n;
    }
    case "cancel": {
      const n = needNumber();
      return typeof n === "number" ? { action: "cancel", number: n, yes } : n;
    }
    case "rerun-job":
    case "cancel-job":
      return rest.length === 1
        ? { action, job: rest[0]!, run, yes }
        : { error: `${action} needs one job (an id or a name). ${RUNS_USAGE}` };
    case "dispatch":
      return rest.length === 1
        ? { action: "dispatch", workflow: rest[0]!, ref, inputs, yes }
        : { error: `dispatch needs one workflow (its file name). ${RUNS_USAGE}` };
    default:
      return { error: `Unknown action "${action.slice(0, 40)}". ${RUNS_USAGE}` };
  }
}

/** The job a person means: an id, a job key, a name, or a unique part of a name. */
export function findJob(
  jobs: readonly JobSummary[],
  query: string,
): { job: JobSummary } | { error: string } {
  const q = query.trim();
  const lower = q.toLowerCase();
  const exact = jobs.find((j) => j.id === q) ?? jobs.find((j) => j.key === q);
  if (exact) return { job: exact };
  const named = jobs.filter((j) => j.name.toLowerCase() === lower);
  if (named.length === 1) return { job: named[0]! };
  const part = jobs.filter((j) => j.name.toLowerCase().includes(lower) || j.key.includes(q));
  if (part.length === 1) return { job: part[0]! };
  const list = (named.length > 1 ? named : part.length ? part : jobs)
    .map((j) => `${j.name} (${j.id})`)
    .join(", ");
  return {
    error: `${named.length > 1 || part.length > 1 ? "More than one job matches" : "No job matches"} "${plainLogText(q).slice(0, 60)}". Jobs: ${list || "none"}.`,
  };
}

// --- confirmations: shown by a command that was not given --yes (nothing is sent) ---

export function rerunConfirmText(number: number, failedOnly: boolean): string {
  return [
    `Re-run ${failedOnly ? "the failed jobs of " : ""}run #${number}? This starts billable compute on GitApprove and counts against the organization's Actions spend.`,
    `Nothing was sent. To do it, run: /gitapprove-runs rerun ${number}${failedOnly ? " --failed" : ""} --yes`,
  ].join("\n");
}

export function cancelConfirmText(number: number): string {
  return [
    `Cancel run #${number}? Jobs still running are stopped and their results are lost; time already used is billed.`,
    `Nothing was sent. To do it, run: /gitapprove-runs cancel ${number} --yes`,
  ].join("\n");
}

export function jobConfirmText(c: {
  action: "rerun-job" | "cancel-job";
  job: string;
  run: number | null;
}): string {
  const job = plainLogText(c.job);
  const at = c.run === null ? "" : ` --run ${c.run}`;
  return [
    c.action === "rerun-job"
      ? `Re-run job ${job} and the jobs that need it? This starts billable compute on GitApprove and counts against the organization's Actions spend.`
      : `Cancel job ${job}? The rest of the run goes on; jobs that need this one are skipped unless their condition says otherwise. Time already used is billed.`,
    `Nothing was sent. To do it, run: /gitapprove-runs ${c.action} ${job}${at} --yes`,
  ].join("\n");
}

export function dispatchConfirmText(c: {
  workflow: string;
  ref: string;
  inputs: Record<string, string>;
}): string {
  const inputs = Object.entries(c.inputs)
    .map(([k, v]) => ` --input ${k}=${v}`)
    .join("");
  return [
    `Dispatch workflow ${plainLogText(c.workflow)} on ${plainLogText(c.ref)}${Object.keys(c.inputs).length ? ` with ${Object.keys(c.inputs).length} input(s)` : ""}? This starts a run and billable compute on GitApprove, and the workflow runs with the repository's secrets.`,
    `Nothing was sent. To do it, run: /gitapprove-runs dispatch ${c.workflow} --ref ${c.ref}${inputs} --yes`,
  ].join("\n");
}

export function rerunDoneText(number: number, r: { number: number | null }): string {
  return `Re-run of #${number} started${r.number ? ` as run #${r.number}` : ""}. Run /gitapprove-runs to follow it.`;
}
export const cancelDoneText = (number: number) => `Cancel requested for run #${number}.`;
export const jobRerunDoneText = (job: string, number: number) =>
  `Re-run of job ${job} in run #${number} started. Run /gitapprove-runs to follow it.`;
export const jobCancelDoneText = (job: string, number: number) =>
  `Cancel requested for job ${job} in run #${number}.`;
export const dispatchDoneText = (workflow: string, ref: string, number: number | null = null) =>
  `Dispatched ${plainLogText(workflow)} on ${plainLogText(ref)}${number ? ` as run #${number}` : ""}. Run /gitapprove-runs to follow it.`;

/** Why an Actions request was refused, in words, with the scope that is missing. */
export function runsError(e: unknown, write = false): Error {
  const status = (e as { status?: number } | null)?.status;
  const message = e instanceof Error ? e.message : "The Actions request failed.";
  if (status === 403 && /scope/i.test(message))
    return new Error(
      `${message} Create a key with the ${write ? RUNS_WRITE_SCOPE : RUNS_READ_SCOPE} scope on the Organization page.`,
    );
  if (status === 404)
    return new Error(
      `${message} The run, job or workflow was not found, or Actions is not on for this repository.`,
    );
  return e instanceof Error ? e : new Error(message);
}

// ---------------------------------------------------------------------------
// Logs

/** A log line as text only: terminal escapes and control characters removed. */
export const cleanLogLine = (text: string): string =>
  // an operating-system command (a window title, a link) is dropped whole; the rest is stripped
  plainLogText(text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, ""));

/** Lines newer than `since`, in order, each once (a page read again changes nothing). */
export function newLogLines(page: LogPage, since: number): LogLine[] {
  const out: LogLine[] = [];
  let last = since;
  for (const l of page.lines) {
    if (l.n <= last) continue;
    out.push({ n: l.n, text: cleanLogLine(l.text) });
    last = l.n;
  }
  return out;
}

/** Lines a read asks for at most (the server's page size is 5000). */
export const LOG_PAGE_LINES = 5000;

/** Whether lines follow a page: the server's word, else a full page. */
export const logPageMore = (page: LogPage): boolean =>
  page.hasMore ?? page.lines.length >= LOG_PAGE_LINES;

/** The Runs tab re-reads the branch's runs this often while one of them is still going. */
export const RUNS_POLL_MS = 15_000;

export const LOG_POLL_MIN_MS = 2_000;
export const LOG_POLL_MAX_MS = 10_000;

export interface LogPollInput {
  /** Lines this read added. */
  got: number;
  /** The read filled its page or the server says lines follow: read again at once. */
  more: boolean;
  /** The job had completed when this read began, so a read that ended the log ended it for good. */
  jobDone: boolean;
  /** Reads in a row that added nothing, before this one. */
  idleReads: number;
}

/**
 * What to do after a read: read again now (more lines are waiting), stop (the job had completed
 * before the read and no line follows it, so the whole log is read), or wait (the job runs).
 */
export function nextLogPoll(i: LogPollInput): { stop: boolean; delayMs: number } {
  if (i.more) return { stop: false, delayMs: 0 };
  if (i.jobDone) return { stop: true, delayMs: 0 };
  const idle = i.got > 0 ? 0 : i.idleReads + 1;
  return {
    stop: false,
    delayMs: Math.min(LOG_POLL_MAX_MS, LOG_POLL_MIN_MS * 2 ** Math.min(idle, 3)),
  };
}

/** The runs worth polling again: any run of the list still going. */
export const anyRunActive = (runs: readonly { status: string }[]): boolean =>
  runs.some(isRunActive);
