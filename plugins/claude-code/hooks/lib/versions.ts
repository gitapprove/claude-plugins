// "Build a different version" (/api/v1/prs/{id}/versions): the shapes the mod reads, the arguments
// a person types and plain-text rendering. Pure: shared with the VS Code extension through
// plugins/vscode/src/shared.ts. The shapes follow lib/versions/shared.ts in the main repository.

export const VERSION_PRESETS = [
  { key: "simpler", label: "Simpler interface" },
  { key: "architecture", label: "Different architecture" },
  { key: "smaller", label: "Smaller change" },
  { key: "performance", label: "Performance first" },
  { key: "no-dependency", label: "No new dependency" },
] as const;

export interface PrVersion {
  id: string;
  status: "planning" | "planned" | "building" | "done" | "failed" | "stopped";
  preset: string | null;
  model: string;
  requestedBy: string;
  plan: { approach: string; interface: string; differences: string[]; risks: string[] } | null;
  error: string | null;
  pullRequest: { id: string | null; number: number; url: string } | null;
}

export interface PrVersionList {
  versions: PrVersion[];
  /** What a run may use at most. */
  budget: string;
}

export interface PrVersionRequest {
  preset?: string;
  instructions?: string;
}

export type VersionCommand =
  | { action: "list" }
  | { action: "new"; request: PrVersionRequest; yes: boolean }
  | { action: "build"; id: string; yes: boolean }
  | { action: "stop"; id: string; yes: boolean }
  | { action: "close"; id: string; side: "original" | "version"; yes: boolean };

const USAGE =
  "Use list, new <preset and/or what should differ>, build <id>, stop <id> or close <id> original|version. Writes need --yes.";

/** `list` with no argument; every write must be named and confirmed with --yes. */
export function parseVersionArgs(arg: string): VersionCommand | { error: string } {
  const yes = /(^|\s)--yes(\s|$)/.test(arg);
  const [action = "list", ...rest] = arg
    .replace(/(^|\s)--yes(?=\s|$)/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (action === "list") return { action: "list" };
  if (action === "new") {
    const preset = VERSION_PRESETS.find((p) => p.key === rest[0])?.key;
    const instructions = (preset ? rest.slice(1) : rest).join(" ");
    if (!preset && !instructions) return { error: USAGE };
    return {
      action,
      yes,
      request: { ...(preset ? { preset } : {}), ...(instructions ? { instructions } : {}) },
    };
  }
  if ((action === "build" || action === "stop") && rest.length === 1)
    return { action, id: rest[0]!, yes };
  if (action === "close" && rest.length === 2 && (rest[1] === "original" || rest[1] === "version"))
    return { action, id: rest[0]!, side: rest[1], yes };
  return { error: USAGE };
}

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

export function versionText(v: PrVersion): string {
  const lines = [
    `${v.id}: ${v.status} (${v.preset ?? "custom"}, by ${clean(v.requestedBy)}, ${clean(v.model)})`,
  ];
  if (v.error) lines.push(clean(v.error));
  if (v.plan) {
    lines.push(`Plan: ${clean(v.plan.approach)}`, `Interface: ${clean(v.plan.interface)}`);
    for (const d of v.plan.differences) lines.push(`- differs: ${clean(d)}`);
    for (const r of v.plan.risks) lines.push(`- risk: ${clean(r)}`);
  }
  if (v.pullRequest)
    lines.push(`Draft pull request #${v.pullRequest.number} ${clean(v.pullRequest.url)}`);
  return lines.join("\n");
}

export function versionListText(r: PrVersionList): string {
  if (!r.versions.length) return "No different version of this pull request has been asked for.";
  return r.versions.map(versionText).join("\n\n");
}

/** What a write would do, shown when --yes is missing. */
export function versionConfirmText(command: VersionCommand, budget: string): string {
  if (command.action === "new")
    return `An agent will write a plan for a different version (a billed run; nothing is built yet). ${budget} Run again with --yes.`;
  if (command.action === "build")
    return `The agent will build the plan, commit it to a new branch and open a draft pull request (a billed run). ${budget} Run again with --yes.`;
  if (command.action === "close")
    return `This closes the ${command.side} pull request with a note. Run again with --yes.`;
  return "This stops the run. Run again with --yes.";
}
