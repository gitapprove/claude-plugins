// The merge queue (GET/POST/DELETE /api/v1/prs/{id}/queue): the response shape the mod reads, the
// action a person names, and plain-text rendering. Pure: shared with the VS Code extension through
// plugins/vscode/src/shared.ts.
//
// The shapes follow lib/merge-queue-view.ts in the main repository (the contract). They are copied
// loosely here because this plugin is published on its own.

export const QUEUE_ACTIONS = ["status", "add", "remove"] as const;
export type QueueAction = (typeof QUEUE_ACTIONS)[number];

export interface PrQueueEntry {
  id: string;
  status: "queued" | "testing" | "merged" | "failed" | "removed";
  headSha: string;
  baseBranch: string;
  expedite: boolean;
  expediteReason: string | null;
  reason: string | null;
  enqueuedAt: number;
  finishedAt: number | null;
  batch: { id: string; status: string; testingSince: number } | null;
}

export interface PrQueueState {
  enabled: boolean;
  entry: PrQueueEntry | null;
}

export interface PrQueueAdded {
  created: boolean;
  entry: PrQueueEntry | null;
}

/** `status` with no argument; `add` and `remove` must be named, because they merge or abandon work. */
export function parseQueueArgs(arg: string): { action: QueueAction } | { error: string } {
  const word = arg.trim().toLowerCase();
  if (!word) return { action: "status" };
  if ((QUEUE_ACTIONS as readonly string[]).includes(word)) return { action: word as QueueAction };
  return { error: `Unknown action "${arg.trim().slice(0, 40)}". Use status, add or remove.` };
}

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

function when(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

/** `PR #7`, or `This PR` when the pane has selected one whose number is not known here. */
const label = (number: number | null) => (number == null ? "This PR" : `PR #${number}`);

export function queueEntryText(number: number | null, entry: PrQueueEntry | null): string {
  if (!entry) return `${label(number)} was never queued.`;
  const lines = [
    `${label(number)}: ${entry.status}${entry.expedite ? " (expedited)" : ""} on ${clean(entry.baseBranch)}, queued ${when(entry.enqueuedAt)}${entry.finishedAt ? `, finished ${when(entry.finishedAt)}` : ""}.`,
  ];
  if (entry.status === "testing" && entry.batch)
    lines.push(`Being tested since ${when(entry.batch.testingSince)}.`);
  if (entry.reason) lines.push(clean(entry.reason));
  return lines.join("\n");
}

export function queueStatusText(number: number | null, state: PrQueueState): string {
  const text = queueEntryText(number, state.entry);
  return !state.enabled && !state.entry
    ? `${text} The merge queue is off for this organization.`
    : text;
}

/** What `add` answers. */
export function queueAddedText(number: number | null, r: PrQueueAdded): string {
  return r.created
    ? `${label(number)} is in the merge queue. It merges into ${r.entry ? clean(r.entry.baseBranch) : "its base branch"} once its batch passes the checks. Run /gitapprove-merge-queue to see where it is.`
    : `${label(number)} was already in the merge queue.\n${queueEntryText(number, r.entry)}`;
}

/** What `remove` answers. */
export function queueRemovedText(number: number | null, removed: boolean): string {
  return removed
    ? `${label(number)} is out of the merge queue.`
    : `${label(number)} was not in the merge queue.`;
}

/** Why a queue request was refused, in words. The server's message already names the reason. */
export function queueError(e: unknown): Error {
  const status = (e as { status?: number } | null)?.status;
  const message = e instanceof Error ? e.message : "The merge queue request failed.";
  if (status === 403 && /scope/i.test(message))
    return new Error(
      `${message} Create a key with the merge:write scope on the Organization page.`,
    );
  return e instanceof Error ? e : new Error(message);
}
