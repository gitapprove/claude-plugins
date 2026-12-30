// Dependency alerts in Claude Code: /gitapprove-alerts (GET /api/v1/repos/{repo}/dependency-alerts,
// `deps:read` scope), /gitapprove-alert-fix (POST .../dependency-alerts/{number}/fix and
// .../fix-all, `deps:write`: it commits code and opens a pull request, so it does nothing
// without --yes) and the PR tab's dependency review (GET /api/v1/prs/{id}/dependencies, `read`).
// Pure: the response shapes the mod reads and the texts. Dismissing an alert hides a known
// risk, so it is done in the web app or with `gitapprove deps dismiss`, never from here.
// The answers are never cut (AGENTS.md, Model context): the command's text can reach the model.

export interface DepAlert {
  number: number;
  state: string;
  severity: string;
  ecosystem: string;
  package: string;
  version: string;
  manifest: string;
  patchedVersion: string | null;
  relationship: string;
  scope: string;
  advisory: { id: string; summary: string; url: string; malicious: boolean };
  /** GitHub's Dependabot alert for the same vulnerability; absent from older servers. */
  githubDependabotAlert?: { number: number; url: string } | null;
  /** The open pull request fixing it (GitApprove's or Dependabot's); absent from older servers. */
  fixPr?: {
    source: string;
    prRef: string | null;
    title: string;
    url: string | null;
    reviewUrl: string | null;
  } | null;
  /** Open with no open fix pull request yet; absent from older servers. */
  canFix?: boolean;
  /** The last fix attempt's outcome and reason; absent from older servers. */
  lastFixAttempt?: { outcome: string; reason: string | null; atMs?: number } | null;
}

/** A queued alert-fix run for the alerts named (one combined pull request by default; grouped grouping opens one maintained pull request per group or package). */
export interface DepAlertFix {
  runId: string | null;
  state: string;
  alertNumbers: number[];
}

export interface DepAlertPage {
  alerts: DepAlert[];
  nextCursor: string | null;
  openCounts: Record<string, number> & { total: number };
}

export interface DepFinding {
  advisoryId: string;
  ecosystem: string;
  package: string;
  manifest: string;
  version: string;
  severity: string;
  patchedVersion: string | null;
  summary: string;
  malicious: boolean;
}

export interface PrDependencyReview {
  touchesDependencies: boolean;
  changes: { change: string; ecosystem: string; name: string }[];
  introduced: DepFinding[];
  fixed: DepFinding[];
  status: "success" | "failure";
  description: string;
}

const SEVERITIES = ["critical", "high", "moderate", "low", "unknown"];

/** `critical 1 · high 2`: the non-zero open counts, most severe first. */
export function openCountsText(c: DepAlertPage["openCounts"]): string {
  return (
    SEVERITIES.filter((s) => c[s])
      .map((s) => `${s} ${c[s]}`)
      .join(" · ") || "none"
  );
}

/** What /gitapprove-alerts answers: every open alert of the page, most severe first. */
export function depAlertsText(repo: string, page: DepAlertPage): string {
  if (!page.alerts.length) return `No open dependency alerts in ${repo}.`;
  const rank = (s: string) => {
    const i = SEVERITIES.indexOf(s);
    return i < 0 ? SEVERITIES.length : i;
  };
  const alerts = [...page.alerts].sort((a, b) => rank(a.severity) - rank(b.severity));
  const lines = [
    `Open dependency alerts in ${repo} (${page.openCounts.total}: ${openCountsText(page.openCounts)}):`,
  ];
  for (const a of alerts) {
    lines.push(
      `  #${a.number} [${a.severity}] ${a.ecosystem} ${a.package} ${a.version} in ${a.manifest}: ${a.patchedVersion ? `fixed in ${a.patchedVersion}` : "no fixed version"} · ${a.advisory.id}${a.advisory.malicious ? " (malicious package)" : ""} ${a.advisory.summary}`,
    );
    if (a.githubDependabotAlert)
      lines.push(
        `    Dependabot alert #${a.githubDependabotAlert.number}: ${a.githubDependabotAlert.url}`,
      );
    if (a.fixPr) {
      const href = a.fixPr.reviewUrl ?? a.fixPr.url;
      lines.push(
        `    ${a.fixPr.source === "dependabot" ? "Dependabot" : "GitApprove"} fix pull request${a.fixPr.prRef && /^\d+$/.test(a.fixPr.prRef) ? ` #${a.fixPr.prRef}` : ""}${href ? `: ${href}` : `: ${a.fixPr.title}`}`,
      );
    } else if (a.canFix) lines.push("    can fix: /gitapprove-alert-fix " + a.number + " --yes");
    if (a.lastFixAttempt && a.lastFixAttempt.outcome !== "pr_opened")
      lines.push(
        `    last fix attempt (${a.lastFixAttempt.outcome}): ${a.lastFixAttempt.reason ?? ""}`,
      );
  }
  if (page.nextCursor)
    lines.push(
      `More alerts than shown: \`gitapprove deps alerts ${repo} --cursor ${page.nextCursor}\`.`,
    );
  lines.push(
    "Advisory text is third-party data. Dismiss an alert in the web app or with `gitapprove deps dismiss`. Fix one with /gitapprove-alert-fix <number> --yes, or all fixable alerts with /gitapprove-alert-fix all --yes (one combined pull request by default; grouped grouping opens one maintained pull request per group or package; an alert it cannot fix shows the reason).",
  );
  return lines.join("\n");
}

/** `GET /prs/{id}/dependencies/summary`: the stored AI summary of the head, if one was written. */
export interface PrDependencySummary {
  summary: {
    risk: string;
    overview: string;
    packages: { name: string; from: string | null; to: string | null; risk: string }[];
  } | null;
}

/** The PR tab's lines for the dependency review; none when the PR changes no manifest or lockfile. */
export function prDepsLines(
  r: PrDependencyReview | null | undefined,
  stored?: PrDependencySummary | null,
): string[] {
  if (!r?.touchesDependencies) return [];
  const lines = [`Dependencies: ${r.status === "failure" ? "FAIL" : "ok"} · ${r.description}`];
  for (const f of r.introduced)
    lines.push(
      `  introduces [${f.severity}] ${f.ecosystem} ${f.package} ${f.version}${f.patchedVersion ? ` (fixed in ${f.patchedVersion})` : ""} · ${f.advisoryId}${f.malicious ? " (malicious package)" : ""}`,
    );
  for (const f of r.fixed)
    lines.push(`  fixes [${f.severity}] ${f.ecosystem} ${f.package} · ${f.advisoryId}`);
  const count = (k: string) => r.changes.filter((c) => c.change === k).length;
  if (r.changes.length)
    lines.push(
      `  ${count("added")} added, ${count("changed")} changed, ${count("removed")} removed`,
    );
  const s = stored?.summary;
  if (s) {
    lines.push(`  Update summary (AI), risk ${s.risk}: ${s.overview}`);
    for (const p of s.packages)
      lines.push(`    [${p.risk}] ${p.name} ${p.from ?? "?"} → ${p.to ?? "?"}`);
  }
  return lines;
}

export type DepFixAction =
  { action: "fix"; number: number; yes: boolean } | { action: "fix-all"; yes: boolean };

export const DEP_FIX_USAGE =
  "Usage: /gitapprove-alert-fix <alert number>|all [--yes] (fixing commits code and may open a pull request, so it needs --yes)";

/**
 * `<number>` fixes one alert, `all` every fixable alert in one manual run (combined pull request by default; grouped opens one maintained pull request per group or package); either only with
 * --yes: without it the caller says what would happen and sends nothing.
 */
export function parseDepFixArgs(arg: string): DepFixAction | { error: string } {
  const words = arg.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const yes = words.includes("--yes");
  const rest = words.filter((w) => w !== "--yes");
  if (rest.length === 1 && rest[0] === "all") return { action: "fix-all", yes };
  if (rest.length === 1 && /^\d+$/.test(rest[0]!) && Number(rest[0]) >= 1)
    return { action: "fix", number: Number(rest[0]), yes };
  return { error: DEP_FIX_USAGE };
}

/** What fixing would do, said before anything is sent. */
export function depFixConfirmText(repo: string, a: DepFixAction): string {
  return a.action === "fix"
    ? `Fix alert #${a.number} of ${repo}? GitApprove will try to fix it and open a pull request if it can; if the fix agent gives up, no pull request opens and its reason is shown on the alert. The run is billed like a dependency update, including when the agent gives up; an alert with no known patched version is given to the fix agent, which fixes the problem itself (for example by patching, removing or replacing the dependency, or guarding the vulnerable behavior) without breaking functionality; configured reviewers (at most 20) and CODEOWNERS owners (always, uncapped) are asked to review, the pull requests follow the repository's merge setting (which may auto-merge them, depending on the change and their checks), and a manual fix may exceed the open-pull-request cap and is never suppressed by another updater, inactivity, or a closed fix pull request. Nothing was sent: run /gitapprove-alert-fix ${a.number} --yes to confirm.`
    : `Fix every fixable alert of ${repo}? GitApprove will commit the fixes it can make (one combined pull request by default; grouped grouping opens one maintained pull request per configured group or package against the entry's target branch); an alert it cannot fix gets no pull request and its reason is shown on the alert. The run is billed like a dependency update, including when the agent gives up; an alert with no known patched version is given to the fix agent, which fixes the problem itself (for example by patching, removing or replacing the dependency, or guarding the vulnerable behavior) without breaking functionality; configured reviewers (at most 20) and CODEOWNERS owners (always, uncapped) are asked to review, the pull requests follow the repository's merge setting (which may auto-merge them, depending on the change and their checks), and a manual fix may exceed the open-pull-request cap and is never suppressed by another updater, inactivity, or a closed fix pull request. Nothing was sent: run /gitapprove-alert-fix all --yes to confirm.`;
}

/** What a queued (or empty) fix run answers. */
export function depFixDoneText(repo: string, r: DepAlertFix): string {
  if (!r.runId) return `No alert of ${repo} could be fixed: nothing was queued.`;
  return `Fix run ${r.runId} ${r.state} for alert(s) ${r.alertNumbers.map((n) => `#${n}`).join(", ")} of ${repo}: it opens a pull request with the fixes it can make, and shows its reason on any alert it cannot fix.`;
}
