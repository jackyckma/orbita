/**
 * Pure helpers for GET /notes and note_list structured list filters.
 * Semantics match listNotes() — keep in sync.
 */

export const NOTE_LIST_FRONTMATTER_FILTER_KEYS = [
  "type",
  "kind",
  "project",
  "read_status",
  "status",
] as const;

export type NoteListFrontmatterFilterKey =
  (typeof NOTE_LIST_FRONTMATTER_FILTER_KEYS)[number];

export type NoteListFilters = {
  project?: string;
  type?: string;
  kind?: string;
  read_status?: string;
  status?: string;
  /** Inclusive lower bound on updated_at */
  since?: Date;
  /** Exclusive upper bound on updated_at */
  until?: Date;
};

export type NoteListFilterable = {
  frontmatter: Record<string, unknown>;
  updated_at: string;
};

function frontmatterString(
  frontmatter: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = frontmatter[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseIsoDate(raw: string | undefined): Date | undefined {
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return undefined;
  return new Date(ms);
}

/**
 * Parse known query params. Omitted / empty / invalid values mean no constraint.
 * Callers should ignore unknown query keys (not pass them here).
 */
function trimFilterValue(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function parseNoteListFilters(query: {
  project?: string;
  type?: string;
  kind?: string;
  read_status?: string;
  status?: string;
  since?: string;
  until?: string;
  /** MCP / note_list alias for since */
  updated_since?: string;
}): NoteListFilters {
  const filters: NoteListFilters = {};

  const project = trimFilterValue(query.project);
  if (project) filters.project = project;

  const type = trimFilterValue(query.type);
  if (type) filters.type = type;

  const kind = trimFilterValue(query.kind);
  if (kind) filters.kind = kind;

  const readStatus = trimFilterValue(query.read_status);
  if (readStatus) filters.read_status = readStatus;

  const status = trimFilterValue(query.status);
  if (status) filters.status = status;

  const sinceRaw = query.since ?? query.updated_since;
  const since = parseIsoDate(sinceRaw);
  if (since) filters.since = since;

  const until = parseIsoDate(query.until);
  if (until) filters.until = until;

  return filters;
}

/** Frontmatter equality filters to apply in SQL (allow-list keys only). */
export function noteListFrontmatterEqualities(
  filters: NoteListFilters,
): Partial<Record<NoteListFrontmatterFilterKey, string>> {
  const out: Partial<Record<NoteListFrontmatterFilterKey, string>> = {};
  for (const key of NOTE_LIST_FRONTMATTER_FILTER_KEYS) {
    const value = filters[key];
    if (value) out[key] = value;
  }
  return out;
}

export function noteListHasFrontmatterFilters(filters: NoteListFilters): boolean {
  return Object.keys(noteListFrontmatterEqualities(filters)).length > 0;
}

export function noteMatchesListFilters(
  note: NoteListFilterable,
  filters: NoteListFilters,
): boolean {
  for (const key of NOTE_LIST_FRONTMATTER_FILTER_KEYS) {
    const expected = filters[key];
    if (!expected) continue;
    const actual = frontmatterString(note.frontmatter, key);
    if (actual == null || actual.toLowerCase() !== expected.toLowerCase()) {
      return false;
    }
  }

  const updatedMs = Date.parse(note.updated_at);
  if (Number.isNaN(updatedMs)) return false;

  if (filters.since && updatedMs < filters.since.getTime()) {
    return false;
  }

  if (filters.until && updatedMs >= filters.until.getTime()) {
    return false;
  }

  return true;
}
