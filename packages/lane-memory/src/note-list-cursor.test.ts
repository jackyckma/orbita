import { describe, expect, it } from "vitest";
import {
  clampNoteListLimit,
  decodeNoteListCursor,
  encodeNoteListCursor,
  NOTE_LIST_DEFAULT_LIMIT,
  NOTE_LIST_MAX_LIMIT,
} from "./note-list-cursor.js";

describe("note list cursor", () => {
  it("round-trips updated_at and id", () => {
    const payload = {
      updated_at: "2026-06-15T12:00:00.000Z",
      id: "11111111-1111-4111-8111-111111111111",
    };
    const cursor = encodeNoteListCursor(payload);
    expect(decodeNoteListCursor(cursor)).toEqual(payload);
  });

  it("rejects invalid cursor strings", () => {
    expect(decodeNoteListCursor("not-base64url-json")).toBeNull();
    expect(decodeNoteListCursor("")).toBeNull();
  });
});

describe("clampNoteListLimit", () => {
  it("defaults to 50 and caps at 200", () => {
    expect(clampNoteListLimit(undefined)).toBe(NOTE_LIST_DEFAULT_LIMIT);
    expect(clampNoteListLimit(999)).toBe(NOTE_LIST_MAX_LIMIT);
    expect(clampNoteListLimit(0)).toBe(NOTE_LIST_DEFAULT_LIMIT);
    expect(clampNoteListLimit(100)).toBe(100);
  });
});