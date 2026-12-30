// Prompt enrichment (pure): when does a prompt deserve GitApprove context, and what is it.
// The context never contains credentials: it is built only from the fields below, and the
// result is passed through redact() as a last guard.

import { redact } from "./api.ts";

const MATCHER =
  /\b(?:PRs?|pull[- ]requests?|reviews?|reviewers?|threads?|comments?|checks?|CI|inbox)\b|(?<![\w&])#\d{1,7}\b/i;

/** The prompt mentions a PR, a review, a thread, a comment, a check, CI or the inbox, or #123. */
export function shouldEnrich(prompt: string): boolean {
  return MATCHER.test(prompt);
}

export interface EnrichState {
  repo: string | null;
  branch: string | null;
  number: number;
  id: string;
  headSha?: string | null;
  ciStatus: string | null;
  unresolved: number | null;
  awaitingYou?: number | null;
}

const CI_TEXT: Record<string, string> = {
  passing: "passing",
  failing: "failing",
  pending: "pending",
};

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);

export function buildContext(s: EnrichState): string {
  const parts = [
    "GitApprove context (added by the GitApprove mod, not typed by the user):",
    s.repo ? `- repository: ${clean(s.repo)}` : null,
    s.branch ? `- branch: ${clean(s.branch)}` : null,
    `- pull request: #${s.number} (GitApprove id ${clean(s.id)})`,
    s.headSha ? `- head commit: ${clean(s.headSha).slice(0, 40)}` : null,
    `- checks: ${s.ciStatus ? (CI_TEXT[s.ciStatus] ?? clean(s.ciStatus)) : "unknown"}`,
    `- unresolved review threads: ${s.unresolved ?? "unknown"}`,
    s.awaitingYou ? `- threads awaiting the user: ${s.awaitingYou}` : null,
  ].filter((x): x is string => x !== null);
  return redact(parts.join("\n"));
}
