// The Git remote add-on (GET/POST /api/v1/org/git-remote-addon): the state the
// plugins read, the action a person names, and plain-text rendering. Pure:
// shared with the VS Code extension through plugins/vscode/src/shared.ts.
//
// The shape follows lib/git-remote-addon.ts in the main repository (the
// contract). It is copied loosely here because this plugin is published on
// its own. Switching the add-on changes what the organization is billed and
// whether it can push, so a write is never immediate: the mod asks for
// --yes and the extension asks in a modal dialog.

export type GitRemoteTier = "team" | "enterprise";

export interface GitRemoteAddonState {
  on: boolean;
  onAt: number | null;
  tier: GitRemoteTier | null;
  tiers: Record<GitRemoteTier, { seatCentsPerMonth: number; includedGbPerSeat: number }>;
  billing: "addon" | "passthrough" | "internal";
  writable: boolean;
  seats: number;
  seatCentsPerMonth: number;
  storageUsdPerGbMonth: number;
  hostedRepos: number;
  /** The 90-day cleanup clock while it runs; absent from older servers, null while none runs. */
  cleanup?: { offAt: number; deleteAt: number } | null;
}

export type GitRemoteAddonAction =
  { action: "status" } | { action: "set"; on: boolean; tier?: GitRemoteTier; yes: boolean };

export const GIT_REMOTE_ADDON_USAGE =
  "Usage: /gitapprove-git-remote-addon [status | on [team|enterprise] | off] [--yes] (on and off change billing and need --yes)";

/**
 * `status` (or nothing) reads; `on`, `on team`, `on enterprise` and `off`
 * switch, and only with --yes: without it the caller says what would happen
 * and sends nothing.
 */
export function parseGitRemoteAddonArgs(arg: string): GitRemoteAddonAction | { error: string } {
  const words = arg.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const yes = words.includes("--yes");
  const rest = words.filter((w) => w !== "--yes");
  if (rest.length === 0 || (rest.length === 1 && rest[0] === "status")) {
    if (yes) return { error: GIT_REMOTE_ADDON_USAGE };
    return { action: "status" };
  }
  if (rest.length === 1 && rest[0] === "off") return { action: "set", on: false, yes };
  if (rest[0] === "on" && rest.length <= 2) {
    if (rest.length === 1) return { action: "set", on: true, yes };
    if (rest[1] === "team" || rest[1] === "enterprise")
      return { action: "set", on: true, tier: rest[1], yes };
  }
  return { error: GIT_REMOTE_ADDON_USAGE };
}

const tierName = (tier: GitRemoteTier) => (tier === "team" ? "Team" : "Enterprise");

/**
 * What switching on would bill, from the state the server reports: the tier's
 * price, today's seat count and their product, and the storage rate. A
 * confirmation that only says "bills per seat" asks for a billing change
 * without naming it. No tier named means the server's default, Team.
 */
export function gitRemoteAddonPriceText(state: GitRemoteAddonState, tier?: GitRemoteTier): string {
  const t = tier ?? "team";
  const cents = state.tiers?.[t]?.seatCentsPerMonth ?? 0;
  const seats = state.seats ?? 0;
  return `${tierName(t)} is $${(cents / 100).toFixed(2)}/seat/month; with ${seats} seat${seats === 1 ? "" : "s"} today that is $${((cents * seats) / 100).toFixed(2)}/month, plus storage over the pooled allowance at $${Number(state.storageUsdPerGbMonth ?? 0).toFixed(2)}/GB-month`;
}

/** What switching would do, said before anything is sent. */
export function gitRemoteAddonConfirmText(
  on: boolean,
  tier?: GitRemoteTier,
  state?: GitRemoteAddonState,
): string {
  return on
    ? `Switch the Git remote add-on on${tier ? ` at ${tierName(tier)}` : " at Team (the default)"}? ${state ? `${gitRemoteAddonPriceText(state, tier)}.` : "It bills per seat plus storage over the pooled allowance."} Nothing was sent: run /gitapprove-git-remote-addon on${tier ? ` ${tier}` : ""} --yes to confirm.`
    : "Switch the Git remote add-on off? The organization's repositories on the git remote become read-only at once and its write tokens are revoked; after 90 days off the stored remote data is deleted, with owners and admins emailed 30, 7 and 1 day before, and turning it back on before then keeps it. Nothing was sent: run /gitapprove-git-remote-addon off --yes to confirm.";
}

export function gitRemoteAddonText(r: GitRemoteAddonState): string {
  const tierLine = (tier: GitRemoteTier) =>
    `${tierName(tier)}: $${((r.tiers?.[tier]?.seatCentsPerMonth ?? 0) / 100).toFixed(2)}/seat/month, ${r.tiers?.[tier]?.includedGbPerSeat ?? "—"} GB storage per seat pooled`;
  return [
    r.billing !== "addon"
      ? `Git remote add-on: not needed (the ${r.billing} plan covers the git remote).`
      : `Git remote add-on: ${r.on ? `on (${r.tier ? tierName(r.tier) : "?"})` : "off"}.`,
    `Writable: ${r.writable ? "yes" : "no (repositories on the git remote are read-only)"}. Seats: ${r.seats}. Hosted repositories: ${r.hostedRepos}.`,
    ...(r.cleanup?.deleteAt
      ? [
          `Cleanup: stored remote data will be deleted on ${new Date(r.cleanup.deleteAt).toISOString().slice(0, 10)} (owners and admins are emailed 30, 7 and 1 day before; turning the add-on back on before then keeps it).`,
        ]
      : []),
    `${tierLine("team")}. ${tierLine("enterprise")}. Storage over the pooled allowance: $${Number(r.storageUsdPerGbMonth ?? 0).toFixed(2)}/GB-month.`,
  ].join("\n");
}
