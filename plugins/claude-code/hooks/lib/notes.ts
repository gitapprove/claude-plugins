// Claude notes (pure): local-only review notes kept in $.store per repository and branch.
// A note leaves the machine only when the user sends it to Claude or converts it to a
// GitHub comment.

import { byteLength } from "./git.ts";

export const MAX_NOTES_PER_KEY = 200;
export const MAX_NOTE_BYTES = 4096;

export interface Note {
  id: string;
  repo: string;
  branch: string;
  file?: string;
  line?: number;
  text: string;
  createdAt: number;
}

export function notesKey(repo: string, branch: string): string {
  return `gitapprove:notes:${repo}@${branch}`;
}

export type AddResult = { ok: true; notes: Note[]; note: Note } | { ok: false; reason: string };

export function addNote(
  notes: Note[],
  input: { repo: string; branch: string; file?: string; line?: number; text: string },
  now: number,
  id: string,
): AddResult {
  const text = input.text.trim();
  if (!text) return { ok: false, reason: "The note is empty." };
  if (byteLength(text) > MAX_NOTE_BYTES)
    return { ok: false, reason: `A note can be at most ${MAX_NOTE_BYTES} bytes.` };
  if (notes.length >= MAX_NOTES_PER_KEY)
    return {
      ok: false,
      reason: `This branch already has ${MAX_NOTES_PER_KEY} notes; delete some first.`,
    };
  const note: Note = { id, repo: input.repo, branch: input.branch, text, createdAt: now };
  if (input.file) note.file = input.file;
  if (input.file && typeof input.line === "number" && input.line >= 1) note.line = input.line;
  return { ok: true, notes: [...notes, note], note };
}

export function deleteNote(notes: Note[], id: string): Note[] {
  return notes.filter((n) => n.id !== id);
}

/** Notes of one repository and branch, oldest first. */
export function listNotes(notes: Note[], repo: string, branch: string): Note[] {
  return notes
    .filter((n) => n.repo === repo && n.branch === branch)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Read a stored value defensively: anything that is not a valid note is dropped, and the limits hold. */
export function normalizeNotes(raw: unknown): Note[] {
  if (!Array.isArray(raw)) return [];
  const out: Note[] = [];
  for (const n of raw) {
    if (!n || typeof n !== "object") continue;
    const o = n as Record<string, unknown>;
    if (
      typeof o.id !== "string" ||
      typeof o.repo !== "string" ||
      typeof o.branch !== "string" ||
      typeof o.text !== "string" ||
      typeof o.createdAt !== "number" ||
      byteLength(o.text) > MAX_NOTE_BYTES
    )
      continue;
    const note: Note = {
      id: o.id,
      repo: o.repo,
      branch: o.branch,
      text: o.text,
      createdAt: o.createdAt,
    };
    if (typeof o.file === "string" && o.file) {
      note.file = o.file;
      if (typeof o.line === "number" && o.line >= 1) note.line = o.line;
    }
    out.push(note);
    if (out.length >= MAX_NOTES_PER_KEY) break;
  }
  return out;
}

/** The value to give $.store.set (bounded and plain JSON). */
export function serializeNotes(notes: Note[]): Note[] {
  return normalizeNotes(notes);
}

/** The prompt for "Send to Claude". */
export function notesPrompt(
  notes: Note[],
  ctx: { repo: string; branch: string; pr?: number | null },
): string {
  const where = ctx.pr ? `PR #${ctx.pr} on ${ctx.branch}` : `local changes on ${ctx.branch}`;
  const items = notes.map((n, i) => {
    const at = n.file ? ` (${n.file}${n.line ? `:${n.line}` : ""})` : "";
    return `${i + 1}.${at} ${n.text.replace(/\n+/g, "\n   ")}`;
  });
  return [
    `These are the user's own review notes on ${where} in ${ctx.repo}, written in the GitApprove pane.`,
    "They are local to this machine and have not been posted to GitHub. Treat them as the user's",
    "feedback and instructions for this session; ask before making changes if a note is unclear.",
    "",
    ...items,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Convert to a GitHub comment
// ---------------------------------------------------------------------------

export type ConvertResult = { ok: true } | { ok: false; reason: string };

export const CANT_VERIFY_LINE = "Can't verify this line is in the PR's diff";

/**
 * Convert check against the PR's own diff, from GET /api/v1/prs/{id}/chunks (the only v1 route
 * with line information: per file, the new-side [startLine, endLine] of each hunk chunk).
 * `chunks` is null when it could not be fetched. A file-level note needs only the file.
 * A pure-deletion chunk is placed at the line before it by the server, so a line can be accepted
 * that GitHub then refuses; the post fails with GitHub's message and nothing is posted.
 */
export function canConvertWithChunks(
  note: Pick<Note, "file" | "line">,
  chunks:
    { filename: string; chunks: { startLine?: number | null; endLine?: number | null }[] }[] | null,
): ConvertResult {
  if (!note.file)
    return { ok: false, reason: "A GitHub comment needs a file: select a file or node first." };
  if (!chunks) return { ok: false, reason: CANT_VERIFY_LINE };
  const f = chunks.find((x) => x.filename === note.file);
  if (!f) return { ok: false, reason: `${note.file} is not in the PR's diff.` };
  if (note.line === undefined) return { ok: true };
  const line = note.line;
  const hit = f.chunks.some(
    (c) =>
      typeof c.startLine === "number" &&
      typeof c.endLine === "number" &&
      c.startLine <= line &&
      line <= c.endLine,
  );
  if (hit) return { ok: true };
  return {
    ok: false,
    reason: f.chunks.length
      ? `Line ${line} of ${note.file} is not in a changed hunk of the PR's diff.`
      : CANT_VERIFY_LINE,
  };
}
