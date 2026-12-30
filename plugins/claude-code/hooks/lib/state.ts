// Pane state reducer and band text (pure).

export const TABS = ["queue", "pr", "threads", "checks", "split", "local", "quiz", "runs"] as const;
export type Tab = (typeof TABS)[number];
export const TAB_LABELS: Record<Tab, string> = {
  queue: "Queue",
  pr: "PR",
  threads: "Threads",
  checks: "Checks",
  split: "Split",
  local: "Local",
  quiz: "Quiz",
  runs: "Runs",
};
export const FILTERS = ["all", "unresolved", "mentions", "resolved"] as const;
export type Filter = (typeof FILTERS)[number];
export const SECTIONS = [
  "queue",
  "pr",
  "threads",
  "checks",
  "split",
  "local",
  "quiz",
  "runs",
] as const;
export type Section = (typeof SECTIONS)[number];

export interface SectionState {
  loading: boolean;
  error: string | null;
}
export interface PaneState {
  tab: Tab;
  selectedPrId: string | null;
  filter: Filter;
  sections: Record<Section, SectionState>;
}

export function initialPaneState(): PaneState {
  const sections = Object.fromEntries(
    SECTIONS.map((s) => [s, { loading: false, error: null }]),
  ) as Record<Section, SectionState>;
  return { tab: "pr", selectedPrId: null, filter: "unresolved", sections };
}

export type PaneAction =
  | { type: "tab"; tab: Tab }
  | { type: "selectPr"; prId: string | null }
  | { type: "filter"; filter: Filter }
  | { type: "loading"; section: Section }
  | { type: "loaded"; section: Section }
  | { type: "failed"; section: Section; error: string };

export function paneReducer(state: PaneState, a: PaneAction): PaneState {
  switch (a.type) {
    case "tab":
      return TABS.includes(a.tab) ? { ...state, tab: a.tab } : state;
    case "selectPr":
      return state.selectedPrId === a.prId ? state : { ...state, selectedPrId: a.prId };
    case "filter":
      return FILTERS.includes(a.filter) ? { ...state, filter: a.filter } : state;
    case "loading":
      return withSection(state, a.section, { loading: true, error: null });
    case "loaded":
      return withSection(state, a.section, { loading: false, error: null });
    case "failed":
      return withSection(state, a.section, { loading: false, error: a.error });
  }
}

function withSection(state: PaneState, section: Section, value: SectionState): PaneState {
  return { ...state, sections: { ...state.sections, [section]: value } };
}

// ---------------------------------------------------------------------------
// Text helpers and the band
// ---------------------------------------------------------------------------

export function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (max <= 0) return "";
  if (t.length <= max) return t;
  return max === 1 ? "…" : `${t.slice(0, max - 1)}…`;
}

export interface BandInput {
  number: number;
  ciStatus: string | null;
  unresolved: number | null;
  awaitingYou?: number | null;
}

const CI_MARK: Record<string, string> = {
  passing: "checks ✓",
  failing: "checks ✗",
  pending: "checks …",
  none: "no checks",
};

/** "PR #12 · checks ✓ · 3 unresolved", never longer than `columns`. Null when there is no PR. */
export function bandText(pr: BandInput | null, columns: number): string | null {
  if (!pr) return null;
  const segs = [`PR #${pr.number}`];
  if (pr.ciStatus) segs.push(CI_MARK[pr.ciStatus] ?? `checks ${pr.ciStatus}`);
  if (pr.unresolved !== null) segs.push(`${pr.unresolved} unresolved`);
  if (pr.awaitingYou) segs.push(`${pr.awaitingYou} awaiting you`);
  while (segs.length > 1 && segs.join(" · ").length > columns) segs.pop();
  return truncate(segs.join(" · "), columns);
}
