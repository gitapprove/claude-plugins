// Read-only git helpers (pure): argv builders and output parsers. Nothing here runs a process;
// hooks/cc.ts runs the argv through $.process.run and hands the stdout back to these parsers.
// Only read commands are ever built: rev-parse, symbolic-ref, remote get-url, merge-base,
// diff, ls-files.

import type { LocalFile } from "./api.ts";

// Claude Code gives a hook at most 4 MiB of a command's output, which bounds a patch and a request.
export const MAX_PATCH_BYTES = 4 * 1024 * 1024;
export const MAX_LOCAL_FILES = 3000;
export const MAX_LOCAL_BYTES = 4 * 1024 * 1024;
export const MAX_UNTRACKED_FILES = 3000;
/** The server rejects bodies over 16 MiB (413): stay under 3.9 MiB of JSON. */
export const MAX_BODY_BYTES = Math.floor(3.9 * 1024 * 1024);

/** Parse `wc -c -- <paths>` output into sizes by path; paths wc did not report are absent. */
export function parseWcSizes(stdout: string, paths: string[]): Map<string, number> {
  const want = new Set(paths);
  const out = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+) (.+)$/.exec(line);
    if (m && want.has(m[2])) out.set(m[2], Number(m[1]));
  }
  return out;
}

const SAFE_REF = /^[A-Za-z0-9._/@+-]+$/;

/** A ref or branch name that is safe to pass as an argument (never starts with `-`). */
export function isSafeRef(ref: string): boolean {
  return SAFE_REF.test(ref) && !ref.startsWith("-") && !ref.includes("..");
}

export const gitArgv = {
  currentBranch: (): string[] => ["git", "rev-parse", "--abbrev-ref", "HEAD"],
  headSha: (): string[] => ["git", "rev-parse", "HEAD"],
  isRepo: (): string[] => ["git", "rev-parse", "--is-inside-work-tree"],
  originHead: (): string[] => ["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
  hasRemoteBranch: (name: string): string[] => [
    "git",
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${name}`,
  ],
  originUrl: (): string[] => ["git", "remote", "get-url", "origin"],
  mergeBase: (defaultBranch: string): string[] => {
    if (!isSafeRef(defaultBranch)) throw new Error("unsafe branch name");
    return ["git", "merge-base", "HEAD", `origin/${defaultBranch}`];
  },
  diff: (base: string): string[] => {
    if (!isSafeRef(base)) throw new Error("unsafe revision");
    // core.bigFileThreshold: git treats a tracked file over 4 MiB as binary (never diffed in full).
    // The prefixes are forced so a user's diff.noprefix or diff.mnemonicPrefix cannot change the
    // a/ b/ headers that stripPrefix and parseDiff read; textconv is off so no filter runs.
    return [
      "git",
      "-c",
      "core.quotepath=false",
      "-c",
      `core.bigFileThreshold=${MAX_PATCH_BYTES}`,
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "-M",
      base,
    ];
  },
  diffNames: (base: string): string[] => {
    if (!isSafeRef(base)) throw new Error("unsafe revision");
    return ["git", "diff", "--name-only", "-z", "--no-renames", base];
  },
  untracked: (): string[] => [
    "git",
    "-c",
    "core.quotepath=false",
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ],
  /**
   * Sizes of files without reading them: GNU/BSD `wc -c` takes a regular file's size from stat.
   * Used to drop files over 4 MiB BEFORE any diff; when `wc` is missing (Windows) the result is
   * empty and the `core.bigFileThreshold` gate below is the fallback.
   */
  sizes: (paths: string[]): string[] => ["wc", "-c", "--", ...paths],
  /**
   * An untracked file as an added-file patch. `git diff --no-index` is a read command; it exits
   * 1 when the files differ, which is the expected result here.
   *
   * Second size gate: `core.bigFileThreshold` makes git treat any file over 4 MiB as binary, so
   * its content is never diffed or held in memory (git only streams it to hash it); it comes
   * back as "Binary files differ" and is reported as skipped. `sizes` above filters first.
   */
  untrackedDiff: (path: string): string[] => [
    "git",
    "-c",
    "core.quotepath=false",
    "-c",
    `core.bigFileThreshold=${MAX_PATCH_BYTES}`,
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--no-index",
    "--",
    "/dev/null",
    path,
  ],
};

// ---------------------------------------------------------------------------
// Small parsers
// ---------------------------------------------------------------------------

/** Current branch, or null on a detached HEAD / empty output. */
export function parseBranch(stdout: string): string | null {
  const b = stdout.trim();
  return b && b !== "HEAD" ? b : null;
}

/**
 * The default branch: from `symbolic-ref --short refs/remotes/origin/HEAD` ("origin/main"),
 * else main, else master when that remote branch exists, else null.
 */
export function pickDefaultBranch(
  symbolicRefOut: string | null,
  existingRemoteBranches: string[],
): string | null {
  const s = (symbolicRefOut ?? "").trim();
  if (s) {
    const name = s.startsWith("origin/") ? s.slice("origin/".length) : s;
    if (name && isSafeRef(name)) return name;
  }
  for (const guess of ["main", "master"]) if (existingRemoteBranches.includes(guess)) return guess;
  return null;
}

/**
 * "owner/repo" from an origin URL: https (with or without credentials or .git), scp-style ssh
 * (git@host:owner/repo.git) and ssh:// URLs. Any host is accepted (GitHub Enterprise too); the
 * host is dropped. A path that is not exactly owner/repo returns null.
 */
export function parseRemoteRepo(url: string): string | null {
  let path: string | null = null;
  const u = url.trim();
  const scp = /^(?:[^@\s/]+@)?[^:\s/]+:(?!\/\/)([^\s]+)$/.exec(u);
  const proto = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?[^/\s]+\/([^\s?#]+)$/i.exec(u);
  if (proto) path = proto[1];
  else if (scp) path = scp[1];
  if (!path) return null;
  path = path.replace(/\/+$/, "").replace(/\.git$/i, "");
  const parts = path.split("/");
  if (parts.length !== 2 || !parts.every((p) => /^[A-Za-z0-9._-]+$/.test(p))) return null;
  return `${parts[0]}/${parts[1]}`;
}

/** Output of `ls-files -z`. */
export function parseUntracked(stdout: string): string[] {
  return stdout.split("\0").filter(Boolean);
}

// ---------------------------------------------------------------------------
// Diff parsing
// ---------------------------------------------------------------------------

export interface SkippedFile {
  filename: string;
  reason: "binary" | "too-large" | "limit" | "request-size";
}

/** Shown to the user next to a skipped file. */
export const SKIP_TEXT: Record<SkippedFile["reason"], string> = {
  binary: "binary, or over 4 MiB",
  "too-large": "over 4 MiB",
  limit: "over the file or size limit",
  "request-size": "left out to keep the request under 3.9 MiB",
};

function unquote(p: string): string {
  if (!(p.startsWith('"') && p.endsWith('"') && p.length >= 2)) return p;
  return p
    .slice(1, -1)
    .replace(/\\(["\\nt]|[0-7]{3})/g, (_m, c: string) =>
      c === "n"
        ? "\n"
        : c === "t"
          ? "\t"
          : c.length === 3
            ? String.fromCharCode(parseInt(c, 8))
            : c,
    );
}

function stripPrefix(p: string): string {
  const u = unquote(p.trim());
  return u.replace(/^[ab]\//, "");
}

/** UTF-8 byte length without TextEncoder (no DOM/Node typings in the plugin). */
export function byteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function countChanges(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of patch.split("\n")) {
    if (l.startsWith("+")) additions++;
    else if (l.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

/** Header of a block without ---/+++ lines (mode change, empty file): `a/X b/X`. */
function filenameFromGitHeader(rest: string): string | null {
  const t = rest.trim();
  if (t.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(t);
    return m ? stripPrefix(`"${m[1]}"`) : null;
  }
  const x = (t.length - 5) / 2;
  if (
    Number.isInteger(x) &&
    x > 0 &&
    t.startsWith("a/") &&
    t.slice(2 + x + 1) === `b/${t.slice(2, 2 + x)}`
  )
    return t.slice(2, 2 + x);
  return null;
}

/**
 * Parse `git diff --no-color --no-ext-diff -M <base>` (or a `--no-index` diff) into request
 * files. Binary files and patches over 4 MiB are skipped and reported. The patch is the text
 * from the first `@@` on, without the trailing newline.
 */
export function parseDiff(text: string): { files: LocalFile[]; skipped: SkippedFile[] } {
  const files: LocalFile[] = [];
  const skipped: SkippedFile[] = [];
  const blocks = text.split(/^diff --git /m).slice(1);
  for (const block of blocks) {
    const ls = block.split("\n");
    const headerLine = ls[0] ?? "";
    let status: LocalFile["status"] = "modified";
    let renameFrom: string | null = null;
    let renameTo: string | null = null;
    let oldName: string | null = null;
    let newName: string | null = null;
    let binary = false;
    let i = 1;
    for (; i < ls.length; i++) {
      const l = ls[i];
      if (l.startsWith("@@")) break;
      if (l.startsWith("new file mode")) status = "added";
      else if (l.startsWith("deleted file mode")) status = "removed";
      else if (l.startsWith("rename from ")) renameFrom = unquote(l.slice(12));
      else if (l.startsWith("rename to ")) renameTo = unquote(l.slice(10));
      else if (l.startsWith("--- "))
        oldName = l.slice(4) === "/dev/null" ? null : stripPrefix(l.slice(4));
      else if (l.startsWith("+++ "))
        newName = l.slice(4) === "/dev/null" ? null : stripPrefix(l.slice(4));
      else if (l.startsWith("Binary files ") || l.startsWith("GIT binary patch")) binary = true;
    }
    if (renameFrom !== null && renameTo !== null) status = "renamed";
    const filename =
      renameTo ??
      (status === "removed" ? (oldName ?? newName) : (newName ?? oldName)) ??
      filenameFromGitHeader(headerLine);
    if (!filename) continue;
    if (binary) {
      skipped.push({ filename, reason: "binary" });
      continue;
    }
    const patch = ls.slice(i).join("\n").replace(/\n+$/, "");
    if (byteLength(patch) > MAX_PATCH_BYTES) {
      skipped.push({ filename, reason: "too-large" });
      continue;
    }
    const file: LocalFile = { filename, status, patch, ...countChanges(patch) };
    if (status === "renamed" && renameFrom) file.previousFilename = renameFrom;
    files.push(file);
  }
  return { files, skipped };
}

/** Apply the request limits (3000 files, 4 MiB of patches); the rest is reported as skipped. */
export function limitFiles(files: LocalFile[]): { files: LocalFile[]; skipped: SkippedFile[] } {
  const kept: LocalFile[] = [];
  const skipped: SkippedFile[] = [];
  let bytes = 0;
  for (const f of files) {
    const size = byteLength(f.patch);
    if (kept.length >= MAX_LOCAL_FILES || bytes + size > MAX_LOCAL_BYTES) {
      skipped.push({ filename: f.filename, reason: "limit" });
      continue;
    }
    kept.push(f);
    bytes += size;
  }
  return { files: kept, skipped };
}

/** Cheap stable hash (FNV-1a, 32 bit, hex) of the request files: the local outline cache key. */
export function hashFiles(files: LocalFile[]): string {
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const f of files) {
    feed(`${f.status}\0${f.filename}\0${f.previousFilename ?? ""}\0`);
    feed(f.patch);
    feed("\u0001");
  }
  return h.toString(16).padStart(8, "0") + files.length.toString(16);
}

/**
 * Keep the request body under `maxBytes` of JSON (the server answers 413 over 16 MiB): drop the
 * largest files first until it fits. `skipped` lists what was left out, for the user.
 */
export function fitBody<B extends { files: LocalFile[] }>(
  body: B,
  maxBytes: number = MAX_BODY_BYTES,
): { body: B; skipped: SkippedFile[] } {
  const overhead = byteLength(JSON.stringify({ ...body, files: [] }));
  const sizes = body.files.map((f) => byteLength(JSON.stringify(f)));
  const total = (n: number, sum: number) => overhead + sum + Math.max(0, n - 1);
  let sum = sizes.reduce((a, b) => a + b, 0);
  let count = body.files.length;
  const drop = new Set<number>();
  if (total(count, sum) > maxBytes) {
    const order = sizes.map((_, i) => i).sort((a, b) => sizes[b] - sizes[a]);
    for (const i of order) {
      if (total(count, sum) <= maxBytes) break;
      drop.add(i);
      sum -= sizes[i];
      count--;
    }
  }
  if (!drop.size) return { body, skipped: [] };
  return {
    body: { ...body, files: body.files.filter((_, i) => !drop.has(i)) },
    skipped: [...drop]
      .sort((a, b) => a - b)
      .map((i) => ({ filename: body.files[i].filename, reason: "request-size" as const })),
  };
}

const SENSITIVE_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kube"]);
const SENSITIVE_NAMES: RegExp[] = [
  /^\.env$/,
  /^\.env\./,
  /\.pem$/,
  /\.key$/,
  /\.p12$/,
  /\.pfx$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^id_ecdsa/,
  /^id_dsa/,
  /\.keystore$/,
  /\.jks$/,
  /^credentials.*\.json$/,
  /^\.npmrc$/,
  /^\.pypirc$/,
  /^\.netrc$/,
  /\.sqlite3?$/,
  /\.db$/,
  /^secrets\./,
  /\.env$/,
  /^\.envrc$/,
  /^\.dev\.vars(\.|$)/,
  /\.(p8|ppk|tfvars|tfstate|kdbx)$/,
  /\.(tfstate|tfvars)\.(backup|json)$/,
  /^(\.git-credentials|\.pgpass|_netrc|\.dockercfg|\.htpasswd)$/,
  /^(\.vault_pass|\.vault-pass|\.s3cfg|\.boto|kubeconfig|credentials)$/,
  /^service[-_]?account.*\.json$/,
  /firebase-adminsdk.*\.json$/,
  /^client_secrets?.*\.json$/,
];

/** Names the list above catches that hold no secret: templates, public keys, source and docs. */
const HARMLESS_NAMES: RegExp[] = [
  /^\.env(\..+)?\.(example|sample|template)$/,
  /^id_.*\.pub$/,
  /^secrets\.(.+\.)?(ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|cs|swift|md)$/,
];

/** An untracked path whose name says it holds secrets or a database: sent only when asked for. */
export function isSensitivePath(path: string): boolean {
  const parts = path
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .map((x) => x.toLowerCase());
  if (!parts.length) return false;
  if (parts.some((x) => SENSITIVE_DIRS.has(x))) return true;
  if (parts.slice(-2).join("/") === ".docker/config.json") return true;
  const base = parts[parts.length - 1];
  if (HARMLESS_NAMES.some((re) => re.test(base))) return false;
  return SENSITIVE_NAMES.some((re) => re.test(base));
}
