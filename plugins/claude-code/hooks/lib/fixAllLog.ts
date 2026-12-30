// The log of a fix-all run (GET /api/v1/prs/{id}/inbox/fix-all/{runId}/log) as plain text. Pure:
// shared with the VS Code extension through plugins/vscode/src/shared.ts.
//
// The text is the repository's, its reviewers' and its commands' own output, so it is untrusted: it
// is shown as text only, without control characters, and never parsed for a decision.
import { omissionLine, plainLogText } from "./evidenceLogs.ts";

export interface FixAllLogEntry {
  seq: number;
  agent: string;
  kind: string;
  title: string;
  body: string;
  meta: {
    error?: boolean;
    exitCode?: number | null;
    timedOut?: boolean;
    lost?: boolean;
    durationMs?: number;
    omittedBytes?: number;
    storedBytes?: number;
    unsavedBytes?: number;
  };
  at: number;
}

export interface FixAllLogPage {
  runId: string;
  status: string;
  entries: FixAllLogEntry[];
  nextAfter: number;
  more: boolean;
}

/** Every page of the log, whole entries. */
export async function readFixAllLog(
  page: (after: number) => Promise<FixAllLogPage>,
): Promise<FixAllLogPage> {
  const entries: FixAllLogEntry[] = [];
  let after = 0;
  for (;;) {
    const p = await page(after);
    entries.push(...p.entries);
    if (!p.more || p.nextAfter <= after) return { ...p, entries };
    after = p.nextAfter;
  }
}

function heading(e: FixAllLogEntry): string {
  const m = e.meta ?? {};
  const facts =
    e.kind === "command_result"
      ? [
          m.lost ? "stopped" : m.timedOut ? "timed out" : `exit ${m.exitCode ?? "unknown"}`,
          m.durationMs === undefined ? "" : `${Math.round(m.durationMs / 100) / 10} s`,
        ].filter(Boolean)
      : m.error
        ? ["error"]
        : [];
  return `#${e.seq} [${e.agent}] ${e.kind.replace(/_/g, " ")}${e.title ? ` ${e.title}` : ""}${facts.length ? ` · ${facts.join(", ")}` : ""}`;
}

export function formatFixAllLog(log: FixAllLogPage): string {
  const out = [plainLogText(`Fix-all run ${log.runId} · ${log.status}`)];
  if (!log.entries.length) out.push("No log for this run yet.");
  for (const e of log.entries) {
    out.push("", plainLogText(heading(e)));
    if (e.meta?.omittedBytes) out.push(omissionLine(e.meta.omittedBytes));
    if (e.body) out.push(plainLogText(e.body).replace(/\n$/, ""));
    if (e.meta?.unsavedBytes) out.push(`[${e.meta.unsavedBytes} bytes could not be saved]`);
    if (e.meta?.storedBytes !== undefined)
      out.push(
        `[Only the start of ${e.meta.storedBytes} bytes of output is shown. The whole of it: the run's log page on GitApprove, or \`gitapprove inbox fix-all-log --entry ${e.seq}\`.]`,
      );
  }
  return out.join("\n");
}
