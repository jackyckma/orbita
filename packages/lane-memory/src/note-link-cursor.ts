/** Opaque keyset cursor for note link pages (created_at DESC, from_id, to_id, rel). */

export type NoteLinkDirection = "out" | "in";

export type NoteLinkCursorPayload = {
  created_at: string;
  from_id: string;
  to_id: string;
  rel: string;
  direction: NoteLinkDirection;
};

export function encodeNoteLinkCursor(payload: NoteLinkCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeNoteLinkCursor(cursor: string): NoteLinkCursorPayload | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as NoteLinkCursorPayload;
    if (
      typeof parsed.created_at === "string" &&
      typeof parsed.from_id === "string" &&
      typeof parsed.to_id === "string" &&
      typeof parsed.rel === "string" &&
      (parsed.direction === "out" || parsed.direction === "in") &&
      parsed.created_at.length > 0 &&
      parsed.from_id.length > 0 &&
      parsed.to_id.length > 0 &&
      parsed.rel.length > 0
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export const NOTE_LINK_DEFAULT_LIMIT = 50;
export const NOTE_LINK_MAX_LIMIT = 200;

export function clampNoteLinkLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return NOTE_LINK_DEFAULT_LIMIT;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    return NOTE_LINK_DEFAULT_LIMIT;
  }
  return Math.min(raw, NOTE_LINK_MAX_LIMIT);
}

export const NOTE_NEIGHBOR_DEFAULT_LIMIT = 50;
export const NOTE_NEIGHBOR_MAX_LIMIT = 100;

export function clampNoteNeighborLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return NOTE_NEIGHBOR_DEFAULT_LIMIT;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    return NOTE_NEIGHBOR_DEFAULT_LIMIT;
  }
  return Math.min(raw, NOTE_NEIGHBOR_MAX_LIMIT);
}

export type NoteLinksListDirection = "out" | "in" | "both";

export function parseNoteLinksDirection(raw: unknown): NoteLinksListDirection {
  if (raw === "in" || raw === "both") return raw;
  return "out";
}