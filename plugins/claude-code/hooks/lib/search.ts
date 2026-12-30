// /gitapprove-search: GitApprove's org-wide search (GET /api/v1/search, `read` scope) from Claude
// Code. Pure: argument parsing and the text the command answers with. The answer is never cut
// (AGENTS.md, Model context): it can reach the model.

export type SearchType = "code" | "symbol" | "repo" | "pr";
const TYPES: readonly SearchType[] = ["code", "symbol", "repo", "pr"];

export interface SearchArgs {
  q: string;
  type: SearchType;
  repo?: string;
  regex: boolean;
  /** The `nextCursor` of the page before. */
  cursor?: string;
}

/** `<query> [--type code|symbol|repo|pr] [--repo owner/name] [--regex] [--cursor c]` (flags anywhere). */
export function parseSearchArgs(arg: string): SearchArgs | { error: string } {
  const usage =
    "Usage: /gitapprove-search <query> [--type code|symbol|repo|pr] [--repo owner/name] [--regex] [--cursor c]";
  const words = arg.trim().split(/\s+/).filter(Boolean);
  const rest: string[] = [];
  let type: SearchType = "code";
  let repo: string | undefined;
  let regex = false;
  let cursor: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const eq = /^--(type|repo|cursor)=(.*)$/.exec(w);
    const flag = eq ? `--${eq[1]}` : w;
    if (flag === "--type" || flag === "--repo" || flag === "--cursor") {
      const v = eq ? eq[2] : words[++i];
      if (!v) return { error: `${flag} needs a value. ${usage}` };
      if (flag === "--type") {
        if (!(TYPES as readonly string[]).includes(v))
          return { error: `Unknown type "${v}". Use code, symbol, repo or pr.` };
        type = v as SearchType;
      } else if (flag === "--repo") repo = v;
      else cursor = v;
    } else if (w === "--regex") regex = true;
    else if (w.startsWith("--")) return { error: `Unknown option ${w}. ${usage}` };
    else rest.push(w);
  }
  const q = rest.join(" ");
  if (!q && type !== "repo") return { error: usage };
  return { q, type, ...(repo ? { repo } : {}), regex, ...(cursor ? { cursor } : {}) };
}

export interface SearchResponse {
  q: string;
  type: SearchType;
  repos: { id: string; fullName: string; defaultBranch: string }[];
  prs: {
    id: string;
    number: number;
    title: string;
    author: string;
    state: string;
    repoFullName: string;
  }[];
  matches: {
    repoId: string;
    repoFullName: string;
    path: string;
    line: number;
    text: string;
    symbol?: { kind: string; name: string } | null;
  }[];
  truncated: boolean;
  nextCursor?: string | null;
  indexed: { repoId: string; sha: string | null }[];
  warning: string | null;
  unavailable: string | null;
}

export function searchText(args: SearchArgs, r: SearchResponse): string {
  const what = args.q ? `"${args.q}"` : "all";
  if (r.unavailable) return `GitApprove code search is unavailable: ${r.unavailable}`;
  const lines: string[] = [];
  if (args.type === "repo") {
    if (!r.repos.length) return `No repositories match ${what}.`;
    lines.push(`Repositories matching ${what}:`);
    for (const x of r.repos) lines.push(`  ${x.fullName} (default branch ${x.defaultBranch})`);
  } else if (args.type === "pr") {
    if (!r.prs.length) return `No pull requests match ${what}.`;
    lines.push(`Pull requests matching ${what}:`);
    for (const p of r.prs)
      lines.push(
        `  ${p.repoFullName}#${p.number} [${p.state}] ${p.title} (${p.author}; id ${p.id})`,
      );
  } else {
    const { matches } = r;
    if (!matches.length)
      lines.push(`No ${args.type === "symbol" ? "symbols" : "code"} matches ${what}.`);
    else {
      lines.push(`${args.type === "symbol" ? "Symbols" : "Code"} matching ${what}:`);
      for (const m of matches)
        lines.push(
          `  ${m.repoFullName}:${m.path}:${m.line}${m.symbol ? ` (${m.symbol.kind} ${m.symbol.name})` : ""}  ${m.text.trim()}`,
        );
    }
    const notIndexed = r.indexed.filter((i) => i.sha === null).length;
    if (notIndexed)
      lines.push(
        `${notIndexed} repositor${notIndexed === 1 ? "y is" : "ies are"} not indexed yet.`,
      );
  }
  if (r.nextCursor)
    lines.push(
      `More matched. Run the same search with --cursor ${r.nextCursor} for the next page.`,
    );
  else if (r.truncated)
    lines.push("More matched than were returned: narrow the query (--repo, a path).");
  if (r.warning) lines.push(`Note: ${r.warning}`);
  return lines.join("\n");
}
