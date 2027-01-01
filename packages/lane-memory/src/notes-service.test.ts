import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMemoryEnv } from "./config.js";
import type { MemoryDb } from "./db/client.js";
import { resetEmbedRateLimitBreakerForTests } from "./embed-breaker.js";
import { setEmbedLogger } from "./embed-log.js";
import { resetEmbeddingStatusForTests } from "./embedding-status.js";
import {
  embeddingMetaFromEmbed,
  formatNoteContextLines,
  keywordSearchPatterns,
  noteMatchesKeywordQuery,
  searchNotesDetailed,
} from "./notes-service.js";

describe("embeddingMetaFromEmbed", () => {
  it("returns indexed:true when embedding succeeded", () => {
    expect(
      embeddingMetaFromEmbed([0.1, 0.2], null),
    ).toEqual({ indexed: true });
  });

  it("surfaces structured failure reason when embedding is null", () => {
    expect(
      embeddingMetaFromEmbed(null, { reason: "missing_key" }),
    ).toEqual({ indexed: false, failure: { reason: "missing_key" } });
  });

  it("returns indexed:false without failure when reason is unknown", () => {
    expect(embeddingMetaFromEmbed(null, null)).toEqual({ indexed: false });
  });
});

describe("formatNoteContextLines", () => {
  it("formats note blocks with title and id", () => {
    const text = formatNoteContextLines([
      { id: "abc", title: "Rubric", body: "# Rules\nBe concrete." },
    ]);
    expect(text).toContain("### Rubric (abc)");
    expect(text).toContain("# Rules");
  });

  it("truncates long bodies", () => {
    const text = formatNoteContextLines([
      { id: "x", title: null, body: "a".repeat(1500) },
    ]);
    expect(text.length).toBeLessThan(1500);
    expect(text).toContain("…");
  });

  it("returns empty string for no notes", () => {
    expect(formatNoteContextLines([])).toBe("");
  });
});

describe("keyword search", () => {
  it("requires every token in the title or body", () => {
    expect(keywordSearchPatterns("orbita deploy")).toEqual(["%orbita%", "%deploy%"]);
    expect(
      noteMatchesKeywordQuery("Deploy report", "orbita collector", "orbita deploy"),
    ).toBe(true);
    expect(noteMatchesKeywordQuery("Deploy report", "unrelated", "orbita deploy")).toBe(
      false,
    );
    expect(noteMatchesKeywordQuery("100% done", "body", "100%")).toBe(true);
  });
});

describe("searchNotesDetailed keyword fallback", () => {
  beforeEach(() => {
    resetEmbedRateLimitBreakerForTests();
    resetEmbeddingStatusForTests();
    setEmbedLogger({ warn: () => {}, info: () => {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("searches title and body when the embedding provider is not configured", async () => {
    const warns: Array<Record<string, unknown>> = [];
    setEmbedLogger({
      warn: (obj) => warns.push(obj),
    });
    const rows = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        title: "Coolify cutover",
        body: "note_search was empty",
        updated_at: new Date("2026-12-01T00:00:00.000Z"),
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        title: "Other",
        body: "nothing to see",
        updated_at: new Date("2026-12-02T00:00:00.000Z"),
      },
    ];
    const unsafe = vi.fn(async (sql: string) => {
      if (!sql.includes("ILIKE")) return [];
      return rows.filter((row) =>
        noteMatchesKeywordQuery(row.title, row.body, "note_search empty"),
      );
    });
    const db = { client: { unsafe } } as unknown as MemoryDb;
    const env = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_API_KEY: undefined,
      EMBEDDING_MODEL: undefined,
    });

    const result = await searchNotesDetailed(db, "personal-jacky", "note_search empty", env);

    expect(result.retrieval).toBe("keyword");
    expect(result.embedding).toEqual({ status: "unavailable", reason: "missing_key" });
    expect(result.notes.map((note) => note.id)).toEqual([
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(warns.some((entry) => entry.event === "note_search_keyword_fallback")).toBe(
      true,
    );
    expect(unsafe.mock.calls.some((call) => String(call[0]).includes("<=>"))).toBe(false);
  });

  it("builds keyword SQL that matches both title and body", async () => {
    const sqlCalls: string[] = [];
    const unsafe = vi.fn(async (sql: string) => {
      sqlCalls.push(sql);
      return [];
    });
    const db = { client: { unsafe } } as unknown as MemoryDb;
    const env = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_API_KEY: undefined,
      EMBEDDING_MODEL: undefined,
    });

    await searchNotesDetailed(db, "personal-jacky", "orbita deploy", env);

    const keywordSql = sqlCalls.find((sql) => sql.includes("ILIKE"));
    expect(keywordSql).toBeDefined();
    expect(keywordSql).toContain("COALESCE(title, '') ILIKE");
    expect(keywordSql).toContain("body ILIKE");
  });
});
