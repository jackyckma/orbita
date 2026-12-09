/** Opaque keyset cursor for note list (updated_at DESC, id DESC). */

export type NoteListCursorPayload = {
  updated_at: string;
  id: string;
};

export function encodeNoteListCursor(payload: NoteListCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeNoteListCursor(
  cursor: string,
): NoteListCursorPayload | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as NoteListCursorPayload;
    if (
      typeof parsed.updated_at === "string" &&
      typeof parsed.id === "string" &&
      parsed.updated_at.length > 0 &&
      parsed.id.length > 0
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export const NOTE_LIST_DEFAULT_LIMIT = 50;
export const NOTE_LIST_MAX_LIMIT = 200;

export function clampNoteListLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return NOTE_LIST_DEFAULT_LIMIT;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    return NOTE_LIST_DEFAULT_LIMIT;
  }
  return Math.min(raw, NOTE_LIST_MAX_LIMIT);
}