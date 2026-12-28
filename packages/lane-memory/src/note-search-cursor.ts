/** Opaque offset cursor for note search pagination. */

export type NoteSearchCursorPayload = {
  offset: number;
};

export function encodeNoteSearchCursor(payload: NoteSearchCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeNoteSearchCursor(cursor: string): NoteSearchCursorPayload | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as NoteSearchCursorPayload;
    if (
      typeof parsed.offset === "number" &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export const NOTE_SEARCH_DEFAULT_LIMIT = 20;
export const NOTE_SEARCH_MAX_LIMIT = 50;
export const NOTE_SEARCH_TOP_K_MAX = 20;

export function resolveNoteSearchLimit(opts?: {
  limit?: number;
  top_k?: number;
}): number {
  if (opts?.limit !== undefined) {
    if (!Number.isInteger(opts.limit) || opts.limit < 1) {
      return NOTE_SEARCH_DEFAULT_LIMIT;
    }
    return Math.min(opts.limit, NOTE_SEARCH_MAX_LIMIT);
  }
  if (opts?.top_k !== undefined) {
    if (!Number.isInteger(opts.top_k) || opts.top_k < 1) {
      return NOTE_SEARCH_DEFAULT_LIMIT;
    }
    return Math.min(opts.top_k, NOTE_SEARCH_TOP_K_MAX);
  }
  return NOTE_SEARCH_DEFAULT_LIMIT;
}