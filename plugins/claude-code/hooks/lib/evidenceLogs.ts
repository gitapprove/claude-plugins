// Evidence run logs (GET /api/v1/prs/{id}/evidence/logs): the response shape the mod reads, the
// side and kind a person asks for, and plain-text rendering. Pure: shared with the VS Code
// extension through plugins/vscode/src/shared.ts.
//
// The logs are the pull request's own test and install output, so they are untrusted. They are
// shown as text only: never parsed for a decision, and control characters (terminal escapes
// included) are removed before display. The egress log is written by GitApprove's gateway.
//
// The shapes follow lib/evidence/run-logs.ts in the main repository (the contract). They are
// copied loosely here because this plugin is published on its own.

export const LOG_SIDES = ["base", "head"] as const;
export type LogSide = (typeof LOG_SIDES)[number];
export const LOG_KINDS = ["install", "run", "egress"] as const;
export type LogKind = (typeof LOG_KINDS)[number];

export interface EvidenceLogCommand {
  label: string;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number | null;
  /** UTF-8 text, secrets already replaced on the server. */
  output: string;
  /** Bytes left out in the middle of `output` by the size ceiling; 0 when whole. */
  omittedBytes: number;
}

export interface EgressLogEntry {
  /** ms since the epoch */
  at: number;
  phase: "install" | "test";
  method: string;
  host: string;
  /** Path without the query string. */
  path: string;
  decision: "allowed" | "refused" | "throttled" | "cached";
  reason: string | null;
  status: number | null;
}

export interface EvidenceLog {
  side: LogSide;
  kind: LogKind;
  commands?: EvidenceLogCommand[];
  requests?: EgressLogEntry[];
  /** Egress decisions not kept by the server; 0 or absent for other kinds. */
  droppedRequests?: number;
}

export interface EvidenceLogsResponse {
  runId: string;
  headSha: string;
  status: string;
  reason: string | null;
  logs: EvidenceLog[];
}

export const LOG_PICKS: { value: string; label: string; side: LogSide; kind: LogKind }[] =
  LOG_SIDES.flatMap((side) =>
    LOG_KINDS.map((kind) => ({
      value: `${side}:${kind}`,
      label: `${side} ${kind === "install" ? "install output" : kind === "run" ? "test run" : "network egress"}`,
      side,
      kind,
    })),
  );

export const LOG_USAGE = "Usage: /gitapprove-evidence-logs [base|head] [install|run|egress]";

export function parseLogSide(v: unknown): LogSide | null {
  return typeof v === "string" && (LOG_SIDES as readonly string[]).includes(v)
    ? (v as LogSide)
    : null;
}

export function parseLogKind(v: unknown): LogKind | null {
  return typeof v === "string" && (LOG_KINDS as readonly string[]).includes(v)
    ? (v as LogKind)
    : null;
}

/**
 * The side and kind named in a command's arguments, in any order. Defaults: head, run (the
 * failing side and the test run are what people ask for first). Anything else is an error.
 */
export function parseLogArgs(arg: string): { side: LogSide; kind: LogKind } | { error: string } {
  let side: LogSide | null = null;
  let kind: LogKind | null = null;
  for (const token of arg.split(/\s+/).filter(Boolean)) {
    const s = parseLogSide(token.toLowerCase());
    const k = parseLogKind(token.toLowerCase());
    if (s && !side) side = s;
    else if (k && !kind) kind = k;
    else return { error: `Unrecognised "${token}". ${LOG_USAGE}` };
  }
  return { side: side ?? "head", kind: kind ?? "run" };
}

/** Remove control characters (terminal escape sequences too) from text that is shown. */
export function plainLogText(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/\r/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

export const omissionLine = (bytes: number): string =>
  `… ${bytes} bytes omitted (start and end kept) …`;

/**
 * A command's output as lines. When `omittedBytes` > 0 the notice goes above the output: the
 * stored text already holds the kept start and end, and the cut point is not recorded, so the
 * notice never claims a position.
 */
export function outputLines(output: string, omittedBytes: number): string[] {
  const lines = plainLogText(output).replace(/\n$/, "").split("\n");
  return omittedBytes > 0 ? [omissionLine(omittedBytes), ...lines] : lines;
}

function commandLines(c: EvidenceLogCommand): string[] {
  const status = c.exitCode === null ? "no exit code" : `exit ${c.exitCode}`;
  const timing = [
    c.timedOut ? "timed out" : null,
    c.durationMs !== null ? `${Math.round(c.durationMs / 100) / 10} s` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const out = [`[${plainLogText(c.label)}] ${status}${timing ? ` · ${timing}` : ""}`];
  out.push(`$ ${plainLogText(c.command)}`);
  if (c.output.length || c.omittedBytes > 0) out.push(...outputLines(c.output, c.omittedBytes));
  else out.push("(no output)");
  return out;
}

export function egressLine(e: EgressLogEntry): string {
  const when = Number.isFinite(e.at) ? new Date(e.at).toISOString() : "-";
  const status = e.status === null ? "" : ` ${e.status}`;
  const reason = e.reason ? ` (${e.reason})` : "";
  return plainLogText(
    `${when} ${e.phase} ${e.decision} ${e.method} ${e.host}${e.path}${status}${reason}`,
  );
}

/** The whole response as plain text: a header, then each log with its own heading. */
export function formatEvidenceLogs(res: EvidenceLogsResponse): string {
  const out: string[] = [
    plainLogText(
      `Evidence run ${res.runId} · head ${(res.headSha ?? "").slice(0, 7) || "?"} · ${res.status}${res.reason ? ` · ${res.reason}` : ""}`,
    ),
  ];
  if (!res.logs.length) out.push("No logs for this run.");
  for (const log of res.logs) {
    out.push("", `== ${log.side} ${log.kind} ==`);
    if (log.kind === "egress") {
      const requests = log.requests ?? [];
      if (!requests.length) out.push("(no network decisions recorded)");
      for (const r of requests) out.push(egressLine(r));
      if (log.droppedRequests && log.droppedRequests > 0)
        out.push(`… ${log.droppedRequests} more decisions not kept`);
    } else {
      const commands = log.commands ?? [];
      if (!commands.length) out.push("(no commands recorded)");
      commands.forEach((c, i) => {
        if (i > 0) out.push("");
        out.push(...commandLines(c));
      });
    }
  }
  return out.join("\n");
}

/**
 * The evidence status when it says nothing of the newest commit: that evidence has not run for it,
 * and what an earlier commit's run shows. Null when the newest commit has a run.
 */
export function notRunText(ev: Record<string, unknown>): string | null {
  const run = ev.run as { stale?: boolean } | null | undefined;
  if (run && !run.stale) return null;
  const older = olderText(ev);
  return older
    ? `not run for the newest commit, ${older}`
    : run
      ? "not run for the newest commit"
      : null;
}

/** "3 items from commit abc1234", when the newest commit has no finished run and an earlier one has. */
export function olderText(ev: Record<string, unknown>): string | null {
  const older = ev.older as { headSha?: string; items?: unknown[] } | null | undefined;
  const n = older?.items?.length ?? 0;
  return n
    ? `${n} item${n === 1 ? "" : "s"} from commit ${(older?.headSha ?? "").slice(0, 7)}`
    : null;
}
