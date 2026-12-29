import type { NoteListFilters } from "./note-list-filters.js";
import { parseNoteListFilters } from "./note-list-filters.js";

/** Structured filters for note search (subset of note_list filters). */
export type NoteSearchFilters = Pick<
  NoteListFilters,
  "project" | "type" | "since" | "until"
>;

export function parseNoteSearchFilters(query: {
  project?: string;
  type?: string;
  since?: string;
  until?: string;
  updated_since?: string;
}): NoteSearchFilters {
  const full = parseNoteListFilters(query);
  const filters: NoteSearchFilters = {};
  if (full.project) filters.project = full.project;
  if (full.type) filters.type = full.type;
  if (full.since) filters.since = full.since;
  if (full.until) filters.until = full.until;
  return filters;
}

/** Append SQL filter clauses; returns the next bind index. */
export function appendNoteSearchFilterClauses(
  clauses: string[],
  values: Array<string | number>,
  startIndex: number,
  filters: NoteSearchFilters,
): number {
  let n = startIndex;
  if (filters.since) {
    clauses.push(`updated_at >= $${n++}::timestamptz`);
    values.push(filters.since.toISOString());
  }
  if (filters.until) {
    clauses.push(`updated_at < $${n++}::timestamptz`);
    values.push(filters.until.toISOString());
  }
  if (filters.project) {
    clauses.push(
      `(frontmatter->>'project') IS NOT NULL AND lower(frontmatter->>'project') = lower($${n++})`,
    );
    values.push(filters.project);
  }
  if (filters.type) {
    clauses.push(
      `(frontmatter->>'type') IS NOT NULL AND lower(frontmatter->>'type') = lower($${n++})`,
    );
    values.push(filters.type);
  }
  return n;
}