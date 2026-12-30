// Poll scheduling (pure, fake-clock tested): how often the background poll may run, which
// requests it may spend, and when it must back off. The API key allows 300 requests an hour
// and every Claude Code process polls on its own, so the poll is deliberately cheap:
//
// - one tick every 5 minutes (POLL_MS);
// - the branch -> PR id lookup is cached (re-resolved when the branch or repo changes, every
//   30 minutes, or when a PR request 404s); "no PR for this branch" is cached for 15 minutes;
// - a resolution reads one list page, three only when the user opened the pane;
// - HTTP 429 backs off for Retry-After (seconds or an HTTP date, default 10 minutes); any other
//   failure backs off exponentially (10, 20, then 30 minutes); success resets;
// - the user opening the pane or pressing Refresh polls at once, but never inside a backoff.

export const POLL_MS = 5 * 60_000;
export const PR_CACHE_MS = 30 * 60_000;
export const NO_PR_CACHE_MS = 15 * 60_000;
export const DEFAULT_RETRY_AFTER_MS = 10 * 60_000;
export const MAX_BACKOFF_MS = 30 * 60_000;
/** A Retry-After far in the future is capped: the poll must come back within the hour. */
export const MAX_RETRY_AFTER_MS = 60 * 60_000;
export const LIST_PAGES_BACKGROUND = 1;
export const LIST_PAGES_PANE_OPEN = 3;

/** Retry-After as milliseconds: delay-seconds or an HTTP date. Null when absent or invalid. */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Math.min(Number(v) * 1000, MAX_RETRY_AFTER_MS);
  if (!/[A-Za-z]/.test(v)) return null; // an HTTP date has a month name; "-5" is not one
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(0, at - nowMs), MAX_RETRY_AFTER_MS);
}

export class PollScheduler {
  private backoffUntil = 0;
  private failures = 0;
  constructor(private readonly now: () => number) {}

  /** False inside a backoff window, whoever asks (the timer, the pane, Refresh). */
  canPoll(): boolean {
    return this.now() >= this.backoffUntil;
  }
  /** Milliseconds left in the backoff window (0 when polling is allowed). */
  backoffLeftMs(): number {
    return Math.max(0, this.backoffUntil - this.now());
  }
  success(): void {
    this.failures = 0;
    this.backoffUntil = 0;
  }
  /** A failed poll. `status` 429 honors Retry-After; anything else backs off exponentially. */
  failure(status: number | null, retryAfterMs: number | null = null): number {
    let delay: number;
    if (status === 429) {
      delay = retryAfterMs !== null ? retryAfterMs : DEFAULT_RETRY_AFTER_MS;
      this.failures = Math.max(this.failures, 1);
    } else {
      this.failures++;
      delay = Math.min(POLL_MS * 2 ** this.failures, MAX_BACKOFF_MS);
    }
    this.backoffUntil = this.now() + delay;
    return delay;
  }
}

export type Resolution = { kind: "miss" } | { kind: "none" } | { kind: "pr"; id: string };

/** Cache of "which PR is this branch's", keyed by repo and branch. */
export class PrResolutionCache {
  private entry: { repo: string; branch: string; id: string | null; at: number } | null = null;
  constructor(private readonly now: () => number) {}

  lookup(repo: string, branch: string): Resolution {
    const e = this.entry;
    if (!e || e.repo !== repo || e.branch !== branch) return { kind: "miss" };
    const age = this.now() - e.at;
    if (e.id === null) return age < NO_PR_CACHE_MS ? { kind: "none" } : { kind: "miss" };
    return age < PR_CACHE_MS ? { kind: "pr", id: e.id } : { kind: "miss" };
  }
  setPr(repo: string, branch: string, id: string): void {
    this.entry = { repo, branch, id, at: this.now() };
  }
  setNone(repo: string, branch: string): void {
    this.entry = { repo, branch, id: null, at: this.now() };
  }
  /** A PR request answered 404: the cached id is wrong. */
  invalidate(): void {
    this.entry = null;
  }
}

// ---------------------------------------------------------------------------
// Fix-all run polling
// ---------------------------------------------------------------------------

/** The terminal values of the autofix run status union (lib/inbox/types.ts). */
export const TERMINAL_RUN_STATUSES = ["succeeded", "partial", "failed", "cancelled"];
/** Statuses that mean the run is still going. */
export const ACTIVE_RUN_STATUSES = ["queued", "running"];
/** An unrecognised status is treated as terminal after this long. */
export const UNKNOWN_RUN_TIMEOUT_MS = 30 * 60_000;
/** Client-side marker: the run was not found (404). */
export const RUN_NOT_FOUND = "not found";

export function isTerminalRunStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return TERMINAL_RUN_STATUSES.includes(s) || s === RUN_NOT_FOUND;
}

/** Whether the poll should keep reading this run. */
export function shouldPollRun(status: string, sinceMs: number, nowMs: number): boolean {
  const s = status.trim().toLowerCase();
  if (isTerminalRunStatus(s)) return false;
  if (ACTIVE_RUN_STATUSES.includes(s)) return true;
  return nowMs - sinceMs < UNKNOWN_RUN_TIMEOUT_MS;
}
