// GitApprove Pages (GET /api/v1/repos/{repo}/pages, and `previewUrl` on GET /api/v1/prs/{id}):
// the response shape the mod reads and plain-text rendering for /gitapprove-pages. Read only: the
// mod never changes a site or deploys (people use the web app, the CLI or the deploy-pages action).
// Pure: shared with the VS Code extension through plugins/vscode/src/shared.ts.
//
// The shapes follow lib/api-registry/endpoints/pages.ts in the main repository (the contract). They
// are copied loosely here because this plugin is published on its own.

export interface PagesDeploymentLite {
  id: string;
  kind: "production" | "preview";
  status: string;
  current: boolean;
  commitSha: string | null;
  ref: string | null;
  prNumber: number | null;
  url: string | null;
  error: string | null;
  createdAt: number;
  readyAt: number | null;
}

export interface PagesSiteLite {
  repoFullName: string;
  url: string;
  source: "branch" | "actions" | "upload";
  branch: string | null;
  directory: string;
  visibility: "private" | "repository" | "public";
  previews: boolean;
  status: "active" | "suspended";
  suspendedReason: string | null;
  paused: boolean;
  currentDeployment: PagesDeploymentLite | null;
}

export interface PagesState {
  enabled: boolean;
  baseDomain: string | null;
  site: PagesSiteLite | null;
}

/** `previewEnvironment` of GET /api/v1/prs/{id}: the preview also runs the site's function. */
export interface PreviewEnvLite {
  status: "active" | "queued" | "expired";
  expiredReason: string | null;
}

export function previewEnvText(env: PreviewEnvLite | null | undefined): string | null {
  if (!env) return null;
  if (env.status === "queued")
    return "Preview environment: waiting for a slot; the static preview works meanwhile.";
  return env.status === "active"
    ? "Preview environment: active (the preview runs the site's function)."
    : `Preview environment: expired (${env.expiredReason ?? "unknown"}); restore it in the web app or with \`gitapprove pages preview-restore\`.`;
}

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
const isWebUrl = (u: unknown): u is string =>
  typeof u === "string" && /^https?:\/\/[^\s]+$/i.test(u);

function when(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

/**
 * The site of `repo` and the preview of the branch's PR, as text. `pr` is null when the branch has
 * no GitApprove PR; its `previewUrl` is null while no preview is ready.
 */
export function pagesText(
  repo: string,
  state: PagesState | null,
  pr: {
    number: number;
    previewUrl?: string | null;
    previewEnvironment?: PreviewEnvLite | null;
  } | null,
): string {
  const lines: string[] = [];
  if (!state) lines.push(`Pages: could not read the site of ${clean(repo)}.`);
  else if (!state.enabled) lines.push("Pages is not configured on this GitApprove deployment.");
  else if (!state.site) lines.push(`${clean(repo)} has no Pages site.`);
  else {
    const s = state.site;
    lines.push(`Pages site of ${clean(s.repoFullName)}: ${clean(s.url)}`);
    const source =
      s.source === "branch"
        ? `branch ${clean(s.branch ?? "?")}, folder ${clean(s.directory)}`
        : `${s.source} uploads`;
    lines.push(
      `${s.visibility === "public" ? "Public" : s.visibility === "repository" ? "Repository access only" : "Private to the organization"} · ${source} · previews ${s.previews ? "on" : "off"}`,
    );
    if (s.status === "suspended")
      lines.push(`Suspended${s.suspendedReason ? `: ${clean(s.suspendedReason)}` : ""}.`);
    else if (s.paused) lines.push("Paused: the organization's subscription is not active.");
    const d = s.currentDeployment;
    lines.push(
      d
        ? `Current deployment ${clean(d.id)}${d.commitSha ? ` at ${clean(d.commitSha.slice(0, 7))}` : ""}, ${when(d.readyAt ?? d.createdAt)}.`
        : "Nothing is published yet.",
    );
  }
  if (!pr) lines.push("This branch has no GitApprove PR, so no preview.");
  else if (isWebUrl(pr.previewUrl)) lines.push(`Preview of PR #${pr.number}: ${pr.previewUrl}`);
  else lines.push(`PR #${pr.number} has no Pages preview ready.`);
  const env = previewEnvText(pr?.previewEnvironment);
  if (env) lines.push(env);
  return lines.join("\n");
}
