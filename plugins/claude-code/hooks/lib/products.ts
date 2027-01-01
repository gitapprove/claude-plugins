// The organization's products (GET/PATCH /api/v1/org/products): what the plugins read, the change a
// person names, and plain-text rendering. Pure: shared with the VS Code extension through
// plugins/vscode/src/shared.ts.
//
// The shape follows `OrgProductDetails` in lib/products-server.ts of the main repository. It is
// copied loosely here because this plugin is published on its own. A switch changes what the
// organization is billed and can use, so it is never immediate: the mod asks for --yes and the
// extension asks in a modal dialog.

export interface ProductPrice {
  unit: string;
  /** US cents per unit. */
  cents: number;
  /** Free each month before the price applies. */
  included: number;
  /** The lowest of several prices. */
  from?: boolean;
}

export interface OrgProductState {
  id: string;
  on: boolean;
  /** It cannot be switched off. */
  included: boolean;
  prices: ProductPrice[];
  /** Seats counted today, for a product billed by seat and by day. */
  seats: number | null;
  /** Code hosting: what is stored, and when it is deleted while hosting is off. */
  hosted: { repos: number; deleteAt: number | null } | null;
}

export type ProductsAction =
  { action: "status" } | { action: "set"; id: string; on: boolean; yes: boolean };

export const PRODUCTS_USAGE =
  "Usage: /gitapprove-products [status | <product> on|off] [--yes] (on and off change billing and need --yes)";

/**
 * `status` (or nothing) reads; `<product> on` and `<product> off` switch, and only with --yes:
 * without it the caller says what would happen and sends nothing.
 */
export function parseProductsArgs(arg: string): ProductsAction | { error: string } {
  const words = arg.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const yes = words.includes("--yes");
  const rest = words.filter((w) => w !== "--yes");
  if (!yes && (rest.length === 0 || (rest.length === 1 && rest[0] === "status")))
    return { action: "status" };
  const [id, state] = rest;
  if (rest.length === 2 && id && (state === "on" || state === "off"))
    return { action: "set", id, on: state === "on", yes };
  return { error: PRODUCTS_USAGE };
}

const NAMES: Record<string, string> = {
  review: "Code review",
  projects: "Projects",
  agents: "AI agents",
  autopilot: "Auto-approve",
  evidence: "Evidence",
  ci: "CI",
  hosting: "Code hosting",
  pages: "Pages",
  voice: "Voice",
  enterprise: "Enterprise",
};

export const productName = (id: string) => NAMES[id] ?? id;

const dollars = (cents: number) =>
  `$${Number((cents / 100).toFixed(6)).toFixed(cents % 1 ? 4 : 2)}`;

/** The product's prices in one line; empty when it has none of its own. */
export function productPriceText(p: OrgProductState): string {
  return (p.prices ?? [])
    .map(({ unit, cents, included, from }) => {
      const price = `${from ? "from " : ""}${dollars(cents)}`;
      const past = included > 0 ? ` past ${included.toLocaleString("en-US")} free` : "";
      switch (unit) {
        case "seatMonth": {
          const seats =
            p.seats === null ? "" : `, with ${p.seats} seat${p.seats === 1 ? "" : "s"} today`;
          return `${price}/seat/month${past}${seats}`;
        }
        case "month":
          return `${price}/month from the first use`;
        case "lines10k":
          return `${price}/10,000 lines${past}`;
        case "chatUnits1k":
          return `${price}/1,000 chat units${past}`;
        case "minute":
          return `${price}/minute${past}`;
        case "gbMonth":
          return `${price}/GB-month past ${included} GB${p.id === "hosting" ? " a seat" : ""}`;
        case "millionRequests":
          return `${price}/million requests${past}`;
        default:
          return price;
      }
    })
    .join("; ");
}

/** What switching the product would do, beyond its price. */
export function productEffectText(id: string, on: boolean): string {
  if (on) return "This changes what the organization is billed.";
  if (id === "hosting")
    return "The organization's repositories on the git remote become read-only at once and its write tokens are revoked; after 90 days off the stored repositories are deleted, with owners and admins emailed 30, 7 and 1 day before, and switching it on before then keeps them.";
  if (id === "projects")
    return "Projects and tickets stay readable and can be exported; changes, agents, rules and syncs stop.";
  return "Its features stop for the whole organization.";
}

/** What switching would do, said before anything is sent. */
export function productConfirmText(p: OrgProductState, on: boolean): string {
  const price = on ? productPriceText(p) : "";
  return `Switch ${productName(p.id)} ${on ? "on" : "off"}?${price ? ` It costs ${price}.` : ""} ${productEffectText(p.id, on)} Nothing was sent: run /gitapprove-products ${p.id} ${on ? "on" : "off"} --yes to confirm.`;
}

export function productsText(products: OrgProductState[]): string {
  return products
    .flatMap((p) => {
      const price = productPriceText(p);
      const lines = [
        `${productName(p.id)} (${p.id}): ${p.on ? "on" : "off"}${p.included ? ", included" : ""}.${price ? ` ${price}.` : ""}`,
      ];
      if (p.hosted?.repos)
        lines.push(
          `  Hosted repositories: ${p.hosted.repos}${p.on ? "" : ", read-only"}.${
            p.hosted.deleteAt
              ? ` They will be deleted on ${new Date(p.hosted.deleteAt).toISOString().slice(0, 10)} unless hosting is switched on before then.`
              : ""
          }`,
        );
      return lines;
    })
    .join("\n");
}
