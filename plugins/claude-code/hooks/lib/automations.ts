// Architecture violations (GET /api/v1/repos/{repo}/architecture/violations) and Automations
// (GET /api/v1/automations and /runs): the response shapes the mod reads and their plain-text
// rendering for /gitapprove-architecture and /gitapprove-automations. Read only. Pure: shared with
// the VS Code extension through plugins/vscode/src/shared.ts.
//
// The shapes follow lib/api-registry/endpoints/{architecture,automations}.ts in the main repository,
// copied loosely because this plugin is published on its own.

export interface ArchViolationLite {
  ruleId: string;
  reason: string | null;
  from: string;
  to: string;
  file: string;
  line: number | null;
  target: string;
}

export interface ArchViolationsLite {
  sha: string | null;
  enforcement: "advisory" | "error" | null;
  violations: ArchViolationLite[];
  unchecked: { file: string; why: string }[];
  checkedAt: number | null;
}

export interface AutomationLite {
  id: string;
  definition: { name: string; template: string; enabled: boolean };
  pausedReason: string | null;
  sourcePath: string | null;
  lastRun: { id: string; status: string; createdAt: number } | null;
}

export interface AutomationRunLite {
  id: string;
  status: string;
  createdAt: number;
  costCents: number;
}

/** Text from the repository or a model, without control characters. */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** A finished run's cost; an open run's is not final. */
function cost({ status, costCents }: AutomationRunLite): string {
  if (status === "queued" || status === "held" || status === "running") return "";
  if (costCents > 0 && costCents < 1) return " under $0.01";
  return " $" + (costCents / 100).toFixed(2);
}

export interface ArchMapLite {
  status: "none" | "queued" | "running" | "ready" | "failed";
  map: {
    systems: {
      id: string;
      name: string;
      summary: string;
      parts: { id: string; name: string; paths: string[] }[];
    }[];
    edges: { from: string; to: string; label: string }[];
  } | null;
  sha: string | null;
  rebuildPending: boolean;
  error: string | null;
}

/** The repository's architecture map as text: systems, their parts and how they connect. */
export function mapText(repo: string, r: ArchMapLite): string {
  if (!r.map) {
    const why =
      r.status === "queued" || r.status === "running"
        ? "is being drawn"
        : r.status === "failed"
          ? `could not be drawn: ${clean(r.error ?? "")}`
          : "has not been drawn (draw it on the repository's Architecture page)";
    return `The architecture map of ${clean(repo)} ${why}.`;
  }
  const names = new Map<string, string>();
  for (const s of r.map.systems) {
    names.set(s.id, s.name);
    for (const p of s.parts) names.set(p.id, p.name);
  }
  const lines = [
    `Architecture map of ${clean(repo)} at ${r.sha!.slice(0, 7)}${r.rebuildPending ? " (a redraw is pending)" : ""}.`,
  ];
  for (const s of r.map.systems) {
    lines.push("", `${clean(s.name)}: ${clean(s.summary)}`);
    for (const p of s.parts) lines.push(`  ${clean(p.name)}: ${p.paths.map(clean).join(", ")}`);
  }
  if (r.map.edges.length) lines.push("", "Connections:");
  for (const e of r.map.edges)
    lines.push(
      `  ${clean(names.get(e.from) ?? e.from)} -> ${clean(names.get(e.to) ?? e.to)}: ${clean(e.label)}`,
    );
  return lines.join("\n");
}

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

export function violationsText(repo: string, r: ArchViolationsLite): string {
  const lines: string[] = [];
  if (!r.enforcement)
    lines.push(
      `${clean(repo)} has no readable rules file (.gitapprove/architecture.yaml) on its default branch.`,
    );
  else if (!r.violations.length)
    lines.push(`${clean(repo)}: no violations on the default branch (${r.enforcement} rules).`);
  else {
    lines.push(
      `${clean(repo)}: ${r.violations.length} violation(s) on the default branch (${r.enforcement} rules).`,
    );
    for (const v of r.violations)
      lines.push(
        `${clean(v.file)}${v.line ? `:${v.line}` : ""} imports ${clean(v.target)} (${clean(v.ruleId)}: ${clean(v.from)} → ${clean(v.to)}${v.reason ? `; ${clean(v.reason)}` : ""})`,
      );
  }
  if (r.unchecked.length) {
    lines.push(`Not checked (${r.unchecked.length}); these do not count as passing:`);
    for (const u of r.unchecked) lines.push(`${clean(u.file)}: ${clean(u.why)}`);
  }
  lines.push(
    "To check your own changes, run `gitapprove architecture check` in the checkout (no sign-in, no AI).",
  );
  return lines.join("\n");
}

export function automationsText(automations: AutomationLite[], webBase: string): string {
  if (!automations.length) return `No automations. Make one at ${webBase}/automations`;
  const lines = automations.map((a) => {
    const state = a.pausedReason
      ? `paused: ${clean(a.pausedReason)}`
      : a.definition.enabled
        ? "on"
        : "off";
    const last = a.lastRun
      ? `last run ${a.lastRun.status} ${when(a.lastRun.createdAt)}`
      : "no runs";
    const file = a.sourcePath ? ` · from ${clean(a.sourcePath)}` : "";
    return `${clean(a.definition.name)} (${a.id}) · ${clean(a.definition.template)} · ${state} · ${last}${file}`;
  });
  return [...lines, "Runs of one: /gitapprove-automations <id>"].join("\n");
}

export function automationRunsText(
  automationId: string,
  runs: AutomationRunLite[],
  webBase: string,
  more: boolean,
): string {
  if (!runs.length) return "No runs yet.";
  const lines = runs.map(
    (r) =>
      `${when(r.createdAt)} ${r.status}${cost(r)} ${webBase}/automations/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(r.id)}`,
  );
  if (more) lines.push(`Older runs: ${webBase}/automations/${encodeURIComponent(automationId)}`);
  return lines.join("\n");
}
