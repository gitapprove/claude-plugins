// $.store budgeting (pure). The store is shared by every session on the machine and holds
// 4 MiB in all, so the mod keeps its own use small and tells the user when a save fails:
// - notes: at most 1 MiB across every branch's note key, tracked in an index key;
// - cached local outlines: at most 1 MiB in all and 5 entries, oldest evicted first.

export const NOTES_INDEX_KEY = "gitapprove:notes-index";
export const OUTLINE_INDEX_KEY = "gitapprove:outline-index";
export const MAX_TOTAL_NOTE_BYTES = 1024 * 1024;
export const MAX_OUTLINE_CACHE_BYTES = 1024 * 1024;
export const MAX_OUTLINE_ENTRIES = 5;

export const STORE_FULL_NOTE = "Couldn't save the note: local storage is full.";
export const NOTES_CAP_NOTE =
  "Couldn't save the note: your notes already use 1 MiB of local storage. Delete some first.";

// --- notes ---

export type NotesIndex = Record<string, number>;

/** Read the stored index defensively: { key: bytes }. */
export function normalizeNotesIndex(raw: unknown): NotesIndex {
  const out: NotesIndex = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw))
    for (const [k, v] of Object.entries(raw as Record<string, unknown>))
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
  return out;
}

export function notesTotal(index: NotesIndex): number {
  return Object.values(index).reduce((a, b) => a + b, 0);
}

/**
 * May `key` grow to `bytes`? A write that does not grow the key (a delete, a same-size edit)
 * is always allowed so the user can free space even when over the cap.
 */
export function checkNotesBudget(
  index: NotesIndex,
  key: string,
  bytes: number,
  max: number = MAX_TOTAL_NOTE_BYTES,
): { ok: true } | { ok: false; reason: string } {
  const before = index[key] ?? 0;
  if (bytes <= before) return { ok: true };
  return notesTotal(index) - before + bytes <= max
    ? { ok: true }
    : { ok: false, reason: NOTES_CAP_NOTE };
}

export function withNotesEntry(index: NotesIndex, key: string, bytes: number): NotesIndex {
  const next = { ...index };
  if (bytes <= 2)
    delete next[key]; // "[]"
  else next[key] = bytes;
  return next;
}

// --- outline cache ---

export interface OutlineEntry {
  key: string;
  bytes: number;
}

export function normalizeOutlineIndex(raw: unknown): OutlineEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: OutlineEntry[] = [];
  for (const e of raw) {
    if (
      e &&
      typeof e === "object" &&
      typeof (e as OutlineEntry).key === "string" &&
      typeof (e as OutlineEntry).bytes === "number"
    )
      out.push({ key: (e as OutlineEntry).key, bytes: (e as OutlineEntry).bytes });
  }
  return out;
}

/**
 * Add one cached outline: newest first, evict the oldest until at most 5 entries and 1 MiB.
 * An outline that alone is over the cap is not stored (`store: false`).
 */
export function planOutlineCache(
  index: OutlineEntry[],
  entry: OutlineEntry,
  max: number = MAX_OUTLINE_CACHE_BYTES,
  maxEntries: number = MAX_OUTLINE_ENTRIES,
): { store: boolean; index: OutlineEntry[]; evict: string[] } {
  if (entry.bytes > max) return { store: false, index, evict: [] };
  const kept: OutlineEntry[] = [entry, ...index.filter((e) => e.key !== entry.key)];
  const evict: string[] = [];
  let total = kept.reduce((a, e) => a + e.bytes, 0);
  while (kept.length > 1 && (kept.length > maxEntries || total > max)) {
    const old = kept.pop() as OutlineEntry;
    total -= old.bytes;
    evict.push(old.key);
  }
  return { store: true, index: kept, evict };
}
