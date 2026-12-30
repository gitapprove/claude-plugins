// Stacks (GET /api/v1/prs/{id}/stack, POST /api/v1/stacks/{id}/queue): the response shape the mod
// reads, the action a person names, and plain-text rendering. Pure: shared with the VS Code
// extension through plugins/vscode/src/shared.ts.
//
// The shapes follow lib/stacks.ts `StackView` in the main repository (the contract). They are copied
// loosely here because this plugin is published on its own.

export const STACK_ACTIONS = ["status", "queue"] as const;
export type StackAction = (typeof STACK_ACTIONS)[number];

export interface StackMember {
  prId: string;
  number: number;
  title: string;
  position: number;
  state: "open" | "merged" | "closed";
  draft: boolean;
  ciStatus: string;
  queue: { status: string; reason: string | null } | null;
}

export interface Stack {
  id: string;
  repo: string | null;
  baseBranch: string;
  source: "split" | "chain";
  status: "open" | "blocked" | "merged" | "closed";
  queued: boolean;
  members: StackMember[];
}

/** `status` with no argument; `queue` must be named, because it merges every member. */
export function parseStackArgs(arg: string): { action: StackAction } | { error: string } {
  const word = arg.trim().toLowerCase();
  if (!word) return { action: "status" };
  if ((STACK_ACTIONS as readonly string[]).includes(word)) return { action: word as StackAction };
  return { error: `Unknown action "${arg.trim().slice(0, 40)}". Use status or queue.` };
}

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** The stack the PR is in, bottom first, as plain text. */
export function stackText(number: number | null, stack: Stack | null): string {
  const who = number == null ? "This PR" : `PR #${number}`;
  if (!stack) return `${who} is not in a stack.`;
  const lines = [
    `${who} is in a stack of ${stack.members.length}${stack.source === "split" ? " (from a split)" : ""}: ${stack.status}, lands on ${clean(stack.baseBranch)}${stack.queued ? ", in the merge queue" : ""}.`,
  ];
  for (const m of stack.members)
    lines.push(
      `${m.position}. #${m.number} ${m.state}${m.draft ? " (draft)" : ""}, CI ${clean(m.ciStatus)}${m.queue ? `, queue: ${clean(m.queue.status)}` : ""}: ${clean(m.title)}`,
    );
  return lines.join("\n");
}

/** What `queue` answers. */
export function stackQueuedText(r: { created: boolean; stack: Stack | null }): string {
  if (!r.created) return "The stack was already in the merge queue.";
  const open = r.stack ? r.stack.members.filter((m) => m.state === "open").length : 0;
  return `The stack is in the merge queue: ${open} pull request${open === 1 ? "" : "s"} tested in one run, then merged into ${r.stack ? clean(r.stack.baseBranch) : "the base branch"} bottom first.`;
}
