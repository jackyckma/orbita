import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMemoryEnv } from "./config.js";
import type { MemoryDb } from "./db/client.js";
import { resetEmbedRateLimitBreakerForTests } from "./embed-breaker.js";
import { setEmbedLogger } from "./embed-log.js";
import { resetEmbeddingStatusForTests } from "./embedding-status.js";
import { appendNoteSearchFilterClauses } from "./note-search-filters.js";
import { searchNotesDetailed } from "./notes-service.js";

describe("appendNoteSearchFilterClauses", () => {
  it("adds project equality on frontmatter", () => {
    const clauses: string[] = [];
    const values: Array<string | number> = ["client"];
    appendNoteSearchFilterClauses(clauses, values, 2, { project: "orbita" });
    expect(clauses.join(" ")).toContain("frontmatter->>'project'");
    expect(values).toContain("orbita");
  });
});

describe("searchNotesDetailed paging and filters", () => {
  beforeEach(() => {
    resetEmbedRateLimitBreakerForTests();
    resetEmbeddingStatusForTests();
    setEmbedLogger({ warn: () => {}, info: () => {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function keywordDb(
    rows: Array<{
      id: string;
      title: string | null;
      body: string;
      updated_at: Date;
    }>,
  ): MemoryDb {
    const unsafe = vi.fn(async (sql: string, params?: Array<string | number>) => {
      if (sql.includes("count(*)")) {
        return [{ count: 0 }];
      }
      if (!sql.includes("ILIKE")) {
        return [];
      }
      const offset = (params?.[params.length - 2] as number) ?? 0;
      const limit = params?.[params.length - 1] as number;
      const page = rows.slice(offset, offset + limit);
      return page;
    });
    return { client: { unsafe } } as unknown as MemoryDb;
  }

  it("applies project filter in keyword SQL", async () => {
    const captured: string[] = [];
    const unsafe = vi.fn(async (sql: string) => {
      captured.push(sql);
      if (sql.includes("count(*)")) return [{ count: 0 }];
      if (sql.includes("ILIKE")) {
        expect(sql).toContain("frontmatter->>'project'");
        return [
          {
            id: "11111111-1111-4111-8111-111111111111",
            title: "Hub",
            body: "orbita filter test content",
            updated_at: new Date("2026-12-01T00:00:00.000Z"),
          },
        ];
      }
      return [];
    });
    const db = { client: { unsafe } } as unknown as MemoryDb;
    const env = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_API_KEY: undefined,
      EMBEDDING_MODEL: undefined,
    });
    const result = await searchNotesDetailed(db, "personal-jacky", "filter test", env, {
      filters: { project: "orbita" },
    });
    expect(result.notes).toHaveLength(1);
    expect(captured.some((sql) => sql.includes("lower($"))).toBe(true);
  });

  it("second page via cursor does not repeat the first page id", async () => {
    const rows = [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        title: "A",
        body: "shared keyword token here",
        updated_at: new Date("2026-12-03T00:00:00.000Z"),
      },
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        title: "B",
        body: "shared keyword token there",
        updated_at: new Date("2026-12-02T00:00:00.000Z"),
      },
    ];
    const db = keywordDb(rows);
    const env = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_API_KEY: undefined,
      EMBEDDING_MODEL: undefined,
    });

    const page1 = await searchNotesDetailed(db, "personal-jacky", "keyword token", env, {
      limit: 1,
    });
    expect(page1.notes).toHaveLength(1);
    expect(page1.next_cursor).toBeTruthy();

    const page2 = await searchNotesDetailed(db, "personal-jacky", "keyword token", env, {
      limit: 1,
      cursor: page1.next_cursor,
    });
    expect(page2.notes).toHaveLength(1);
    expect(page2.notes[0]!.id).not.toBe(page1.notes[0]!.id);
  });
});