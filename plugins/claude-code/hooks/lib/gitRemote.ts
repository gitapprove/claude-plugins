// GitApprove's git remote from the agent's side (pure): which hosts are the remote, whether a Bash
// command uses it, whether the CLI's credential helper is installed for it, and the texts of
// /gitapprove-fork. The agent's git authenticates with `gitapprove git-credential` (installed by
// `gitapprove auth git`): the mod never sees or stores a git token.

/** Production's git remote host. GITAPPROVE_GIT_HOST names another one (staging, self-hosted). */
export const DEFAULT_GIT_HOST = "git.gitapprove.com";

/** The name /gitapprove-fork gives the git remote that points at the session's fork. */
export const FORK_REMOTE = "gitapprove-fork";

export function gitHosts(envHost: string | undefined): string[] {
  const extra = (envHost ?? "")
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+(:\d+)?$/.test(h));
  return [...new Set([DEFAULT_GIT_HOST, ...extra])];
}

const NETWORK =
  /\bgit\s+(?:-C\s+\S+\s+|-c\s+\S+\s+)*(clone|fetch|pull|push|ls-remote|remote\s+add|submodule\s+add)\b/;

/**
 * How a Bash command reaches a git remote: `url` when it names one of `hosts` in a URL, `remote`
 * when it is a fetch, pull or push that names no URL (the repository's remotes decide), or null.
 */
export function gitNetworkUse(command: string, hosts: string[]): "url" | "remote" | null {
  const m = NETWORK.exec(command);
  if (!m) return null;
  const lower = command.toLowerCase();
  if (hosts.some((h) => lower.includes(`://${h}/`) || lower.includes(`@${h}/`))) return "url";
  return ["fetch", "pull", "push"].includes(m[1]) ? "remote" : null;
}

/** The host of `git remote -v` output's URLs that is one of `hosts`, if any. */
export function remoteHostIn(remoteV: string, hosts: string[]): string | null {
  for (const line of remoteV.split("\n")) {
    const url = line.split(/\s+/)[1] ?? "";
    const m = /^https?:\/\/(?:[^@/]+@)?([^/]+)\//i.exec(url);
    if (m && hosts.includes(m[1].toLowerCase())) return m[1].toLowerCase();
  }
  return null;
}

/** A checkout's GitApprove git remote: `https://<host>/<org id>/<repository id>.git`. */
export interface GitApproveRemote {
  host: string;
  orgId: string;
  /** The repository's id (or, for a fork's clone URL, the fork's id, which no repository lookup answers). */
  id: string;
}

const REMOTE_URL =
  /^(https?):\/\/(?:[^@/\s]+@)?([^/\s]+)\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})(?:\.git)?\/?$/i;

/**
 * `url` as a GitApprove git remote when it is an https URL (http only for localhost) whose host is
 * one of `hosts` and whose path is `/<org id>/<id>`, with or without `.git` and credentials; null
 * for anything else (a GitHub URL, ssh, another host, a longer path). The path holds ids, not
 * `owner/name`: the clone-url lookup (`repoFromCloneUrl`) turns it into the name.
 */
export function parseGitApproveRemote(url: string, hosts: string[]): GitApproveRemote | null {
  const m = REMOTE_URL.exec(url.trim());
  if (!m) return null;
  const host = m[2]!.toLowerCase();
  if (!hosts.includes(host)) return null;
  if (m[1]!.toLowerCase() === "http" && !/^localhost(:\d+)?$/.test(host)) return null;
  return { host, orgId: m[3]!, id: m[4]! };
}

/** The `(fetch)` URLs of `git remote -v` output, by remote name. */
export function parseRemotes(remoteV: string): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = [];
  for (const line of remoteV.split("\n")) {
    const m = /^(\S+)\s+(\S+)(?:\s+\((fetch|push)\))?\s*$/.exec(line.trim());
    if (m && m[3] !== "push" && !out.some((r) => r.name === m[1]))
      out.push({ name: m[1]!, url: m[2]! });
  }
  return out;
}

/** The part of `GET /api/v1/repos/{id}/clone-url`'s answer that names the repository. */
export interface CloneUrlAnswer {
  repoFullName: string;
  cloneUrl: string | null;
}

/**
 * The repository `owner/name` a GitApprove remote names, from the clone-url answer for its id.
 * The answer must carry the very clone URL (same host, organization and id), so an id that is not
 * a repository of that organization never names one.
 */
export function repoFromCloneUrl(ref: GitApproveRemote, answer: CloneUrlAnswer): string | null {
  if (!answer.cloneUrl) return null;
  const got = parseGitApproveRemote(answer.cloneUrl, [ref.host]);
  if (!got || got.orgId !== ref.orgId || got.id !== ref.id) return null;
  return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(answer.repoFullName)
    ? answer.repoFullName
    : null;
}

/**
 * Turns a GitApprove remote into `owner/name` with one lookup, remembered: a repository's name
 * does not change under its id, so an answer is kept for the session, and a failure (a fork's id,
 * another organization, a network error) is not asked again for `retryMs`.
 */
export function createRemoteResolver(
  lookup: (id: string) => Promise<CloneUrlAnswer>,
  now: () => number = Date.now,
  retryMs = 60_000,
) {
  const hits = new Map<string, string>();
  const misses = new Map<string, number>();
  return async (ref: GitApproveRemote): Promise<string | null> => {
    const key = `${ref.host}/${ref.orgId}/${ref.id}`;
    const hit = hits.get(key);
    if (hit) return hit;
    const missed = misses.get(key);
    if (missed !== undefined && now() - missed < retryMs) return null;
    let name: string | null = null;
    try {
      name = repoFromCloneUrl(ref, await lookup(ref.id));
    } catch {
      name = null;
    }
    if (name) hits.set(key, name);
    else misses.set(key, now());
    return name;
  };
}

/** The first of `hosts` a command names in a URL. */
export function hostInCommand(command: string, hosts: string[]): string | null {
  const lower = command.toLowerCase();
  return hosts.find((h) => lower.includes(`://${h}/`) || lower.includes(`@${h}/`)) ?? null;
}

/**
 * Whether `git config --get-regexp '^credential\.'` output sets the CLI's helper for `host`:
 * a `credential.https://<host>.helper` whose value runs `gitapprove git-credential`.
 */
export function helperInstalled(configOut: string, host: string): boolean {
  const key = `credential.https://${host}.helper`.toLowerCase();
  return configOut.split("\n").some((line) => {
    const i = line.indexOf(" ");
    if (i < 0) return false;
    return (
      line.slice(0, i).toLowerCase() === key && /gitapprove git-credential/.test(line.slice(i + 1))
    );
  });
}

export const gitRemoteArgv = {
  remotes: () => ["git", "remote", "-v"],
  credentialConfig: () => ["git", "config", "--get-regexp", "^credential\\."],
  forkRemoteUrl: () => ["git", "remote", "get-url", FORK_REMOTE],
  addForkRemote: (url: string) => ["git", "remote", "add", FORK_REMOTE, url],
  setForkRemote: (url: string) => ["git", "remote", "set-url", FORK_REMOTE, url],
};

export function helperMissingText(host: string): string {
  return `GitApprove: this git command uses GitApprove's git remote (${host}), but the credential helper is not installed, so git cannot authenticate. Run: gitapprove auth git --host ${host}`;
}

/** /gitapprove-fork with no argument: what `create` would do. Nothing is sent. */
export function forkPreviewText(repo: string | null): string {
  if (!repo) return "No GitHub repository for this checkout (no origin remote).";
  return [
    `/gitapprove-fork create forks ${repo} on GitApprove's git remote for this session and points a git remote named ${FORK_REMOTE} at the fork, so this session's pushes go to its own repository instead of ${repo}.`,
    "It needs a key with the git:write scope, and the repository must be on the git remote.",
    "Run /gitapprove-fork create to do it. After pushing the session's branch there, /gitapprove-fork pr <title> opens a pull request from it into the default branch (prs:write) and declares it as written in this Claude Code session.",
  ].join("\n");
}

export interface ForkCreated {
  id: string;
  cloneUrl: string | null;
}

export function forkCreatedText(
  repo: string,
  fork: ForkCreated,
  remote: "added" | "updated" | "failed",
  helper: { host: string; installed: boolean } | null,
): string {
  const lines = [`Forked ${repo} on GitApprove's git remote: fork ${fork.id}.`];
  if (!fork.cloneUrl) lines.push("The fork has no clone URL yet.");
  else if (remote === "failed")
    lines.push(`Could not set the git remote. Run: git remote add ${FORK_REMOTE} ${fork.cloneUrl}`);
  else
    lines.push(
      `Git remote ${FORK_REMOTE} ${remote === "added" ? "added" : "now points"} at ${fork.cloneUrl}. Push with: git push ${FORK_REMOTE} HEAD`,
    );
  if (helper && !helper.installed)
    lines.push(`Install the credential helper first: gitapprove auth git --host ${helper.host}`);
  lines.push(
    `Delete the fork when the session's work is merged: gitapprove repo fork-delete ${repo} ${fork.id} --yes`,
  );
  return lines.join("\n");
}

export function parseForkArgs(
  arg: string,
): { action: "preview" | "create" } | { action: "pr"; title: string } | { error: string } {
  const trimmed = arg.trim();
  const word = trimmed.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!word) return { action: "preview" };
  if (word === "create" && trimmed.toLowerCase() === "create") return { action: "create" };
  if (word === "pr") {
    const title = trimmed.slice(2).trim();
    if (!title || title.length > 256)
      return {
        error: "Give the pull request a title: /gitapprove-fork pr <title> (1 to 256 characters).",
      };
    return { action: "pr", title };
  }
  return {
    error: `Unknown action "${trimmed.slice(0, 40)}". Use /gitapprove-fork create or /gitapprove-fork pr <title>.`,
  };
}

/** The fork id in a fork's clone URL (`https://<host>/<org id>/<fork id>.git`), or null. */
export function forkIdFromUrl(url: string): string | null {
  const m = /^https?:\/\/[^/\s]+\/[A-Za-z0-9-]{1,64}\/([A-Za-z0-9-]{1,64})(?:\.git)?\/?$/.exec(
    url.trim(),
  );
  return m ? m[1]! : null;
}

/** /gitapprove-fork pr: the pull request it opened from the fork's branch. */
export function forkPrText(pr: { number: number; headBranch: string; baseBranch: string }): string {
  return `Opened PR #${pr.number} from ${FORK_REMOTE}:${pr.headBranch} into ${pr.baseBranch}. Push again to ${FORK_REMOTE} to update it; GitApprove copies the fork's branch into the pull request.`;
}
