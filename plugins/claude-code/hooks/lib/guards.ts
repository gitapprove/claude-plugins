// Classify a Bash command string (pure) and decide what the guards do about it.
//
// Decisions made here, and tested:
// - A quoted string is never split, and never a command: `echo "git push --force"` is an echo,
//   not a push. `bash -c '<cmd>'` and `sh -c` are looked into; `$(...)` and backticks are not.
// - `&&`, `||`, `;`, `|`, `&`, newlines and parentheses separate commands.
// - Force: --force, -f (also combined short flags such as -uf), --force-with-lease[=...],
//   --force-if-includes, and a `+refspec`.
// - Wrappers are skipped with their options: sudo, env (VAR=val, -i, -u NAME, -C DIR, -S str),
//   nice, time, command, nohup, exec. `eval '...'`, `exec '...'` and `env -S '...'` are looked into
//   like `sh -c`.
// - A push is decided per refspec: `+` forces that refspec only, `src:dst` uses dst,
//   `refs/heads/` is stripped, HEAD / @ / HEAD~n / HEAD^ mean the current branch. A force-push is
//   denied when ANY forced destination is the default branch.
// - Branch names are compared exactly, but the default branch also matches case-insensitively:
//   on a case-insensitive server or filesystem `Main` and `main` can be the same ref, so the
//   guard errs on the side of denying (cost: a branch that differs only by case is also denied).
// - `--repo=<remote>` / `--repo <remote>` supplies the remote, so every positional is a refspec.
// - Approval is not known from the v1 API, so `approved: false` asks but unknown (null) does not.

export type GitOpKind = "force-push" | "push" | "merge" | "gh-pr-merge";

/** One refspec of a push. */
export interface PushSpec {
  /** Destination branch (`refs/heads/` stripped), "*" for all, null when not stated (current). */
  dst: string | null;
  /** This refspec is forced: a force flag applies to all, `+` to one. */
  force: boolean;
  /** A deletion (`:dst`, `--delete`): never a force-push. */
  delete: boolean;
}

export interface Classification {
  kind: GitOpKind;
  /** Branch pushed to (force-push/push): first forced (else first) destination, "*" for --all/--mirror, null when not stated. */
  target: string | null;
  /** push / force-push: every refspec. */
  specs: PushSpec[];
  /** gh pr merge: the repo given with -R / --repo. */
  repo: string | null;
  /** The command moved to another directory (`git -C dir`): the cached branch does not apply. */
  otherDir: boolean;
  /** gh pr merge: the PR argument (number, branch or URL), when given. */
  prArg: string | null;
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

/** Split into commands (arrays of words), quote-aware. */
export function splitCommands(input: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  let i = 0;
  while (i < input.length) {
    const c = input[i];
    if (c === "'") {
      inWord = true;
      const end = input.indexOf("'", i + 1);
      if (end === -1) {
        word += input.slice(i + 1);
        i = input.length;
      } else {
        word += input.slice(i + 1, end);
        i = end + 1;
      }
    } else if (c === '"') {
      inWord = true;
      i++;
      while (i < input.length && input[i] !== '"') {
        if (input[i] === "\\" && i + 1 < input.length && '"\\$`'.includes(input[i + 1])) i++;
        word += input[i];
        i++;
      }
      i++;
    } else if (c === "\\" && i + 1 < input.length) {
      if (input[i + 1] === "\n") {
        i += 2;
      } else {
        inWord = true;
        word += input[i + 1];
        i += 2;
      }
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === "\n" || c === ";" || c === "|" || c === "(" || c === ")") {
      endCommand();
      i++;
    } else if (c === "&") {
      // `&>`/`>&` are redirections, not separators.
      if (input[i + 1] === ">" || input[i - 1] === ">" || input[i - 1] === "<") {
        inWord = true;
        word += c;
      } else {
        endCommand();
      }
      i++;
    } else if (c === "#" && !inWord) {
      // comment to end of line
      while (i < input.length && input[i] !== "\n") i++;
    } else {
      inWord = true;
      word += c;
      i++;
    }
  }
  endCommand();
  return commands;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash", "fish"]);
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GIT_GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const PUSH_WITH_VALUE = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

function normalizeBranch(ref: string): string {
  return ref.replace(/^refs\/heads\//, "").replace(/^heads\//, "");
}

/** `--name` is `full`, or an abbreviation of it at least `min` characters long (git allows both). */
function isLong(name: string, full: string, min: number): boolean {
  return name.length >= min && full.startsWith(name);
}

function classifyGitPush(args: string[], otherDir: boolean): Classification {
  let force = false;
  let all = false;
  let del = false;
  let remoteFromFlag = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const name = a.split("=")[0];
      if (
        isLong(name, "--force", 4) ||
        isLong(name, "--force-with-lease", 4) ||
        isLong(name, "--force-if-includes", 4)
      )
        force = true;
      else if (isLong(name, "--all", 4) || isLong(name, "--mirror", 4)) all = true;
      else if (isLong(name, "--delete", 5)) del = true;
      else if (PUSH_WITH_VALUE.has(name)) {
        // `--repo=origin` / `--repo origin`: the value is the remote, so no positional is.
        if (name === "--repo") remoteFromFlag = true;
        if (!a.includes("=")) i++;
      }
    } else if (/^-[A-Za-z0-9]+$/.test(a)) {
      if (a === "-o") i++;
      else {
        if (a.includes("f")) force = true;
        if (a.includes("d")) del = true;
      }
    } else {
      positional.push(a);
    }
  }
  const refspecs = remoteFromFlag ? positional : positional.slice(1); // positional[0] is the remote
  const specs: PushSpec[] = [];
  for (const spec of refspecs) {
    let s = spec;
    let plus = false;
    if (s.startsWith("+")) {
      plus = true;
      s = s.slice(1);
    }
    const colon = s.indexOf(":");
    // `src:` (empty dst) is treated as `src`; a bare `:` is the "matching branches" refspec.
    const dstRaw = colon === -1 ? s : s.slice(colon + 1) || (colon === 0 ? "*" : s.slice(0, colon));
    const isDelete = colon === 0 && dstRaw !== "" && dstRaw !== "*";
    if (!dstRaw) continue;
    const dst = dstRaw.includes("*") ? "*" : normalizeBranch(dstRaw);
    specs.push({ dst, force: (force || plus) && !del && !isDelete, delete: isDelete || del });
  }
  if (all) {
    specs.length = 0;
    specs.push({ dst: "*", force: force && !del, delete: del });
  } else if (!specs.length) {
    // `git push -f` / `git push -f origin`: the current branch (decided with the context).
    specs.push({ dst: null, force: force && !del, delete: del });
  }
  const forced = specs.filter((x) => x.force);
  const isForce = forced.length > 0;
  const target = (isForce ? forced[0] : specs[0]).dst;
  return {
    kind: isForce ? "force-push" : "push",
    target,
    specs,
    repo: null,
    otherDir,
    prArg: null,
  };
}

// --- wrappers (sudo, env, nice, time, command, nohup, exec) ---

const SUDO_WITH_VALUE = new Set(["-u", "-g", "-C", "-p", "-h", "-D", "-r", "-t", "-U", "-R", "-T"]);
const SUDO_LONG_WITH_VALUE = new Set([
  "--user",
  "--group",
  "--close-from",
  "--prompt",
  "--host",
  "--chdir",
  "--role",
  "--type",
  "--other-user",
  "--chroot",
  "--command-timeout",
]);
const ENV_WITH_VALUE = new Set(["-u", "-C", "--unset", "--chdir"]);
const TIME_WITH_VALUE = new Set(["-f", "-o", "--format", "--output"]);

interface Unwrapped {
  /** The command after the wrappers, or [] when nothing is left. */
  words: string[];
  /** A string to classify as a whole command line (env -S, eval, exec '...'). */
  nested: string | null;
}

/** Skip leading wrappers and their options. */
function unwrap(words: string[]): Unwrapped {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (ENV_ASSIGN.test(w)) {
      i++;
      continue;
    }
    const bin = w.split("/").pop() ?? w;
    if (bin === "eval") return { words: [], nested: words.slice(i + 1).join(" ") };
    if (bin === "sudo" || bin === "doas") {
      i++;
      while (i < words.length && words[i].startsWith("-") && words[i] !== "-") {
        const o = words[i];
        if (o === "--") {
          i++;
          break;
        }
        i += SUDO_WITH_VALUE.has(o) || SUDO_LONG_WITH_VALUE.has(o) ? 2 : 1;
      }
      continue;
    }
    if (bin === "env") {
      i++;
      while (i < words.length) {
        const o = words[i];
        if (o === "--") {
          i++;
          break;
        }
        if (ENV_ASSIGN.test(o)) {
          i++;
          continue;
        }
        if (!o.startsWith("-") || o === "-") break;
        if (o === "-S" || o === "--split-string")
          return { words: [], nested: [words[i + 1] ?? "", ...words.slice(i + 2)].join(" ") };
        if (o.startsWith("--split-string="))
          return { words: [], nested: [o.slice(15), ...words.slice(i + 1)].join(" ") };
        if (o.startsWith("-S") && !o.startsWith("--"))
          return { words: [], nested: [o.slice(2), ...words.slice(i + 1)].join(" ") };
        i += ENV_WITH_VALUE.has(o) ? 2 : 1; // -i, -0, -v, --ignore-environment, --opt=val
      }
      continue;
    }
    if (bin === "nice") {
      i++;
      while (i < words.length && words[i].startsWith("-")) {
        const o = words[i];
        if (o === "--") {
          i++;
          break;
        }
        i += o === "-n" || o === "--adjustment" ? 2 : 1; // -n 5, -5, --adjustment=5
      }
      continue;
    }
    if (bin === "time") {
      i++;
      while (i < words.length && words[i].startsWith("-")) {
        const o = words[i];
        if (o === "--") {
          i++;
          break;
        }
        i += TIME_WITH_VALUE.has(o) ? 2 : 1;
      }
      continue;
    }
    if (bin === "command" || bin === "nohup" || bin === "xargs") {
      i++;
      while (i < words.length && words[i].startsWith("-") && words[i] !== "-") {
        if (words[i] === "--") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (bin === "exec") {
      i++;
      while (i < words.length && words[i].startsWith("-") && words[i] !== "-") {
        const o = words[i];
        if (o === "--") {
          i++;
          break;
        }
        i += o === "-a" ? 2 : 1; // -c, -l, -a name
      }
      // `exec 'git push -f origin main'`: look inside the string like sh -c.
      if (i < words.length && /\s/.test(words[i])) return { words: [], nested: words[i] };
      continue;
    }
    break;
  }
  return { words: words.slice(i), nested: null };
}

function classifyOne(words: string[], depth: number): Classification[] {
  const un = unwrap(words);
  if (un.nested !== null) return depth < 3 ? classify(un.nested, depth + 1) : [];
  const w = un.words;
  if (!w.length) return [];
  const bin = w[0].split("/").pop() ?? w[0];

  if (SHELLS.has(bin) && depth < 3) {
    const c = w.findIndex((x) => /^-[a-z]*c[a-z]*$/.test(x));
    if (c !== -1 && typeof w[c + 1] === "string") return classify(w[c + 1], depth + 1);
    return [];
  }

  if (bin === "git") {
    let otherDir = false;
    let j = 1;
    while (j < w.length && w[j].startsWith("-")) {
      const name = w[j].split("=")[0];
      if (name === "-C" || name === "--git-dir" || name === "--work-tree") otherDir = true;
      j += GIT_GLOBAL_WITH_VALUE.has(w[j]) ? 2 : 1;
    }
    const sub = w[j];
    const rest = w.slice(j + 1);
    if (sub === "push") return [classifyGitPush(rest, otherDir)];
    if (sub === "merge") {
      if (rest.some((a) => a === "--abort" || a === "--continue" || a === "--quit")) return [];
      return [{ kind: "merge", target: null, specs: [], repo: null, otherDir, prArg: null }];
    }
    return [];
  }

  if (bin === "gh") {
    let j = 1;
    let repo: string | null = null;
    const takeRepo = (a: string, next: string | undefined): number => {
      // -R owner/repo, --repo owner/repo, --repo=owner/repo, -Rowner/repo; returns args used
      if (a === "-R" || a === "--repo") {
        repo = next ?? null;
        return 2;
      }
      if (a.startsWith("--repo=")) repo = a.slice(7);
      else if (a.startsWith("-R") && a.length > 2) repo = a.slice(2);
      else return 1;
      return 1;
    };
    while (j < w.length && w[j].startsWith("-")) j += takeRepo(w[j], w[j + 1]);
    if (w[j] === "pr" && w[j + 1] === "merge") {
      const rest = w.slice(j + 2);
      let prArg: string | null = null;
      for (let k = 0; k < rest.length; k++) {
        if (rest[k].startsWith("-")) {
          if (rest[k] === "-R" || rest[k] === "--repo" || /^(--repo=|-R.)/.test(rest[k])) {
            k += takeRepo(rest[k], rest[k + 1]) - 1;
            continue;
          }
          if (
            [
              "-b",
              "--body",
              "-F",
              "--body-file",
              "-t",
              "--subject",
              "--match-head-commit",
              "-A",
              "--author-email",
            ].includes(rest[k])
          )
            k++;
        } else if (prArg === null) {
          prArg = rest[k]; // keep scanning: -R / --repo may come after the PR argument
        }
      }
      return [{ kind: "gh-pr-merge", target: null, specs: [], repo, otherDir: false, prArg }];
    }
  }
  return [];
}

/** Every guarded operation in a command string. Never throws; unparseable input gives []. */
export function classify(command: string, depth = 0): Classification[] {
  try {
    return splitCommands(command).flatMap((words) => classifyOne(words, depth));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

export interface CachedPrState {
  number: number;
  /** owner/repo the cached PR belongs to. */
  repo?: string | null;
  headBranch: string | null;
  url?: string | null;
  unresolved: number | null;
  ciStatus: string | null;
  /** Not available from the v1 API today: only `false` asks. */
  approved?: boolean | null;
}

export interface GuardContext {
  defaultBranch: string | null;
  currentBranch: string | null;
  pr: CachedPrState | null;
}

export type GuardDecision =
  { action: "pass" } | { action: "ask"; reason: string } | { action: "deny"; reason: string };

export function isDefaultBranch(name: string, defaultBranch: string | null): boolean {
  if (defaultBranch) return name === defaultBranch;
  return name === "main" || name === "master";
}

/**
 * Destination check for the force-push deny: exact, plus a case-insensitive match (a
 * case-insensitive server or filesystem may treat `Main` as `main`).
 */
export function isDefaultBranchLoose(name: string, defaultBranch: string | null): boolean {
  const n = name.toLowerCase();
  if (defaultBranch) return n === defaultBranch.toLowerCase();
  return n === "main" || n === "master";
}

/** HEAD, @, HEAD~3, HEAD^, @^^, @~2: the commit checked out, so the current branch. */
const HEAD_ALIAS = /^(?:HEAD|@)(?:[~^]\d*)*$/i;

function resolveDst(dst: string | null, ctx: GuardContext, otherDir: boolean): string | null {
  if (otherDir) return dst !== null && !HEAD_ALIAS.test(dst) ? dst : null;
  if (dst === null || HEAD_ALIAS.test(dst)) return ctx.currentBranch;
  return dst;
}

function prMatches(c: Classification, pr: CachedPrState, ctx: GuardContext): boolean {
  const prArg = c.prArg;
  // -R / --repo must name the cached PR's repository; without it gh uses the current directory's.
  if (c.repo !== null && (!pr.repo || c.repo.toLowerCase() !== pr.repo.toLowerCase())) return false;
  // gh uses the current branch's PR: only the cached one when it is the same branch.
  if (prArg === null) return ctx.currentBranch !== null && ctx.currentBranch === pr.headBranch;
  if (/^\d+$/.test(prArg)) return Number(prArg) === pr.number;
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(prArg);
  if (m)
    return Number(m[2]) === pr.number && !!pr.repo && m[1].toLowerCase() === pr.repo.toLowerCase();
  return prArg === pr.headBranch;
}

function decideOne(c: Classification, ctx: GuardContext): GuardDecision {
  const onDefault =
    ctx.currentBranch !== null && isDefaultBranch(ctx.currentBranch, ctx.defaultBranch);
  switch (c.kind) {
    case "force-push": {
      const forced = c.specs.filter((x) => x.force);
      const dsts = (forced.length ? forced : c.specs).map((x) =>
        resolveDst(x.dst, ctx, c.otherDir),
      );
      if (dsts.includes("*"))
        return {
          action: "deny",
          reason: "GitApprove: force-pushing every branch would include the default branch.",
        };
      const hit = dsts.find((d) => d !== null && isDefaultBranchLoose(d, ctx.defaultBranch));
      if (hit)
        return {
          action: "deny",
          reason: `GitApprove: force-push to the default branch (${hit}) is blocked. Push a branch and open a PR instead.`,
        };
      const known = dsts.filter((d): d is string => d !== null);
      return {
        action: "ask",
        reason:
          known.length < dsts.length || !known.length
            ? "GitApprove: force-push to a branch that could not be determined."
            : `GitApprove: force-push to ${known.join(", ")} rewrites its history.`,
      };
    }
    case "gh-pr-merge": {
      const pr = ctx.pr;
      if (!pr || !prMatches(c, pr, ctx))
        return {
          action: "ask",
          reason: "GitApprove: the PR's state is not known; check it before merging.",
        };
      if (pr.unresolved === null && pr.ciStatus === null)
        return {
          action: "ask",
          reason: "GitApprove: the PR's state is not known; check it before merging.",
        };
      const why: string[] = [];
      if ((pr.unresolved ?? 0) > 0) why.push(`${pr.unresolved} unresolved thread(s)`);
      if (pr.ciStatus === "failing") why.push("failing checks");
      if (pr.approved === false) why.push("no approval");
      if (why.length)
        return { action: "ask", reason: `GitApprove: PR #${pr.number} has ${why.join(", ")}.` };
      return { action: "pass" };
    }
    case "merge":
    case "push":
      if (onDefault)
        return {
          action: "ask",
          reason: `GitApprove: you are on the default branch (${ctx.currentBranch}); ${c.kind === "merge" ? "merging" : "pushing"} here skips review.`,
        };
      return { action: "pass" };
  }
}

/** The strongest decision over all operations in the command: deny, then ask, then pass. */
export function decide(cs: Classification[], ctx: GuardContext): GuardDecision {
  let ask: GuardDecision | null = null;
  for (const c of cs) {
    const d = decideOne(c, ctx);
    if (d.action === "deny") return d;
    if (d.action === "ask") ask ??= d;
  }
  return ask ?? { action: "pass" };
}

/** True when any operation is a force-push (used by the hook's catch handler). */
export function hasForcePush(command: string): boolean {
  return classify(command).some((c) => c.kind === "force-push");
}
