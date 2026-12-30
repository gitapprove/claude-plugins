// Local git collection (pure: the process runner is injected). Shared by the Claude Code mod
// (cc.ts runs argv through $.process.run) and the VS Code extension (child_process.execFile,
// no shell). Only read commands are run (see gitArgv in ./git.ts).

import type { LocalFile } from "./api.ts";
import {
  DEFAULT_GIT_HOST,
  FORK_REMOTE,
  gitRemoteArgv,
  parseGitApproveRemote,
  parseRemotes,
  type GitApproveRemote,
} from "./gitRemote.ts";
import {
  gitArgv,
  limitFiles,
  MAX_PATCH_BYTES,
  MAX_UNTRACKED_FILES,
  parseBranch,
  parseDiff,
  parseRemoteRepo,
  parseUntracked,
  parseWcSizes,
  pickDefaultBranch,
  SKIP_TEXT,
  type SkippedFile,
  isSensitivePath,
} from "./git.ts";

export interface RunOut {
  exitCode: number | null;
  stdout: string;
  truncated?: boolean;
}
/** Run argv (argv[0] is the program) with no shell, in cwd. */
export type RunArgv = (argv: string[], cwd: string | null) => Promise<RunOut>;

export interface GitInfo {
  cwd: string | null;
  repo: string | null;
  branch: string | null;
  defaultBranch: string | null;
  isRepo: boolean;
}

export const skipText = (s: SkippedFile) => `${s.filename} (${SKIP_TEXT[s.reason]})`;

/** stdout of a command that exited 0, else null (never throws). */
export async function git1(
  run: RunArgv,
  argv: string[],
  cwd: string | null,
): Promise<string | null> {
  try {
    const r = await run(argv, cwd);
    return r.exitCode === 0 ? r.stdout : null;
  } catch {
    return null;
  }
}

/**
 * How to recognize and resolve a GitApprove git remote (`https://<host>/<org id>/<repository id>.git`).
 * `hosts` are the remote's hosts (`gitHosts()`); `resolve` turns one into `owner/name` (the
 * clone-url route, see `createRemoteResolver`) and answers null when it cannot (no key, a fork's
 * id, another organization).
 */
export interface RemoteDetection {
  hosts: string[];
  resolve: (ref: GitApproveRemote) => Promise<string | null>;
}

/**
 * The repository `owner/name` of a checkout. `origin` decides when it is a GitHub-style URL (as
 * before). When `origin` is a GitApprove remote, or there is no origin, the GitApprove remotes of
 * the checkout are tried (`origin` first, then the others by name, never the session's fork
 * remote) and the first that resolves wins. A GitApprove remote that cannot be resolved gives
 * null; its two path segments are ids, never read as a GitHub `owner/name`.
 */
export async function detectRepo(
  run: RunArgv,
  cwd: string | null,
  detection?: RemoteDetection,
): Promise<string | null> {
  const hosts = detection?.hosts ?? [DEFAULT_GIT_HOST];
  const origin = ((await git1(run, gitArgv.originUrl(), cwd)) ?? "").trim();
  const originRef = origin ? parseGitApproveRemote(origin, hosts) : null;
  if (origin && !originRef) {
    const github = parseRemoteRepo(origin);
    if (github) return github;
  }
  const refs: GitApproveRemote[] = originRef ? [originRef] : [];
  const listed = await git1(run, gitRemoteArgv.remotes(), cwd);
  if (listed)
    for (const r of parseRemotes(listed).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (r.name === "origin" || r.name === FORK_REMOTE) continue;
      const ref = parseGitApproveRemote(r.url, hosts);
      if (ref) refs.push(ref);
    }
  for (const ref of refs) {
    const name = await detection?.resolve(ref);
    if (name) return name;
  }
  return null;
}

/**
 * Repo, branch and default branch of `cwd`. `full` re-reads the origin URL and default branch;
 * otherwise values from `prev` are kept. `detection` makes a checkout of a repository on
 * GitApprove's git remote find its repository (`detectRepo`).
 */
export async function refreshGitInfo(
  run: RunArgv,
  cwd: string | null,
  prev: Pick<GitInfo, "repo" | "defaultBranch"> | null,
  full: boolean,
  detection?: RemoteDetection,
): Promise<GitInfo> {
  const inside = await git1(run, gitArgv.isRepo(), cwd);
  if (inside === null || inside.trim() !== "true")
    return { cwd, repo: null, branch: null, defaultBranch: null, isRepo: false };
  const branch = parseBranch((await git1(run, gitArgv.currentBranch(), cwd)) ?? "");
  let repo = prev?.repo ?? null;
  let defaultBranch = prev?.defaultBranch ?? null;
  if (full || !repo) repo = await detectRepo(run, cwd, detection);
  if (full || !defaultBranch) {
    const sym = await git1(run, gitArgv.originHead(), cwd);
    const existing: string[] = [];
    if (!sym)
      for (const n of ["main", "master"])
        if ((await git1(run, gitArgv.hasRemoteBranch(n), cwd)) !== null) existing.push(n);
    defaultBranch = pickDefaultBranch(sym, existing);
  }
  return { cwd, repo, branch, defaultBranch, isRepo: true };
}

/** The untracked files: what the user may choose to include. */
export async function discoverUntracked(run: RunArgv, cwd: string | null): Promise<string[]> {
  return parseUntracked((await git1(run, gitArgv.untracked(), cwd)) ?? "");
}

export interface CollectedLocal {
  files: LocalFile[];
  skipped: string[];
  baseSha: string | null;
  untracked: string[];
}

/**
 * The tracked diff. One command's output is cut at the engine's limit, so a diff past it is read
 * again file by file, and a file too large on its own is reported.
 */
async function trackedDiff(run: RunArgv, base: string, cwd: string | null) {
  let all: RunOut | null = null;
  try {
    all = await run(gitArgv.diff(base), cwd);
  } catch {
    all = null;
  }
  if (!all?.truncated) return parseDiff(all?.exitCode === 0 ? all.stdout : "");
  const out: ReturnType<typeof parseDiff> = { files: [], skipped: [] };
  const names = ((await git1(run, gitArgv.diffNames(base), cwd)) ?? "").split("\0").filter(Boolean);
  for (const name of names) {
    const r = await run([...gitArgv.diff(base), "--", name], cwd).catch(() => null);
    if (r?.truncated) out.skipped.push({ filename: name, reason: "too-large" });
    else if (r?.exitCode === 0) {
      const p = parseDiff(r.stdout);
      out.files.push(...p.files);
      out.skipped.push(...p.skipped);
    }
  }
  return out;
}

/**
 * The local diff: tracked changes since the merge base with the default branch (HEAD when there
 * is none); untracked files only when `includeUntracked` is true (all, up to the limit) or a
 * list of names (those of them that are untracked). With `true`, files that look like secrets are
 * left out unless `includeSensitive`; a name in the list was chosen by the user.
 */
export async function collectLocalFiles(
  run: RunArgv,
  g: Pick<GitInfo, "cwd" | "defaultBranch">,
  includeUntracked: boolean | readonly string[],
  includeSensitive = false,
): Promise<CollectedLocal> {
  let base = "HEAD";
  let baseSha: string | null = null;
  if (g.defaultBranch) {
    const mb = (await git1(run, gitArgv.mergeBase(g.defaultBranch), g.cwd))?.trim();
    if (mb && /^[0-9a-f]{7,64}$/.test(mb)) {
      base = mb;
      baseSha = mb;
    }
  }
  const tracked = await trackedDiff(run, base, g.cwd);
  const files = [...tracked.files];
  const skipped = tracked.skipped.map(skipText);
  // Untracked files go only when the user chose them. Files over 4 MiB are not read at all
  // (gitArgv.untrackedDiff's size gate).
  const allowed = await discoverUntracked(run, g.cwd);
  if (includeUntracked) {
    let chosen =
      includeUntracked === true ? allowed : allowed.filter((n) => includeUntracked.includes(n));
    if (includeUntracked === true && !includeSensitive) {
      for (const name of chosen.filter((n) => isSensitivePath(n)))
        skipped.push(`${name} (likely holds secrets)`);
      chosen = chosen.filter((n) => !isSensitivePath(n));
    }
    const wanted = chosen.slice(0, MAX_UNTRACKED_FILES);
    // sizes first (stat only): a file over 4 MiB is never diffed
    const sizes = new Map<string, number>();
    if (wanted.length) {
      try {
        const r = await run(gitArgv.sizes(wanted), g.cwd);
        for (const [k, v] of parseWcSizes(r.stdout, wanted)) sizes.set(k, v);
      } catch {
        // no wc: the git size gate in untrackedDiff still applies
      }
    }
    for (const name of wanted) {
      if ((sizes.get(name) ?? 0) > MAX_PATCH_BYTES) {
        skipped.push(skipText({ filename: name, reason: "too-large" }));
        continue;
      }
      // --no-index exits 1 when the files differ; run directly, ignoring the exit code.
      let out = "";
      try {
        const r = await run(gitArgv.untrackedDiff(name), g.cwd);
        if (r.truncated) {
          skipped.push(skipText({ filename: name, reason: "too-large" }));
          continue;
        }
        out = r.stdout;
      } catch {
        out = "";
      }
      const p = parseDiff(out);
      files.push(...p.files);
      skipped.push(...p.skipped.map(skipText));
    }
    if (chosen.length > MAX_UNTRACKED_FILES)
      skipped.push(`${chosen.length - MAX_UNTRACKED_FILES} more untracked files (limit)`);
  }
  const limited = limitFiles(files);
  skipped.push(...limited.skipped.map(skipText));
  return { files: limited.files, skipped, baseSha, untracked: allowed };
}
