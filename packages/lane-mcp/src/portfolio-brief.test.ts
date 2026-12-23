import { describe, expect, it, vi } from "vitest";
import {
  PLATFORM_UNAVAILABLE,
  platformUtcDayId,
  type ExecutorStore,
} from "@orbita/portfolio";

vi.mock("@orbita/memory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@orbita/memory")>();
  return {
    ...actual,
    getMemoryByKey: vi.fn(async () => null),
    listNotes: vi.fn(async () => []),
    getNoteById: vi.fn(async () => null),
  };
});

import { portfolioBrief, resolvePortfolioWindow } from "./portfolio-brief.js";

describe("resolvePortfolioWindow", () => {
  const now = new Date("2026-12-11T12:00:00.000Z");

  it("defaults a missing since to the 7 days before until", () => {
    expect(resolvePortfolioWindow({ now })).toEqual({
      since: "2026-12-04T12:00:00.000Z",
      until: "2026-12-11T12:00:00.000Z",
    });
  });

  it("rejects a relative since and names an example timestamp", () => {
    expect(() => resolvePortfolioWindow({ since: "today", now })).toThrow(/2026-12-04T00:00:00.000Z/);
  });
});

describe("portfolioBrief platforms", () => {
  const memoryDb = {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => [],
            }),
          }),
        }),
      }),
    },
  } as never;

  const executorStore: ExecutorStore = {
    listRecords: vi.fn(async () => []),
    history: vi.fn(async () => []),
    update: vi.fn(),
  };

  it("includes five platform rows with unavailable tokens", async () => {
    const brief = await portfolioBrief(
      {
        clientId: "personal-jacky",
        memoryDb,
        executorStore,
        now: new Date("2026-12-23T12:00:00.000Z"),
      },
      { until: "2026-12-23T12:00:00.000Z", detail: "compact" },
    );
    expect("platforms" in brief).toBe(true);
    if (!("platforms" in brief)) return;
    expect(brief.platforms).toHaveLength(5);
    expect(brief.platforms.map((row) => row.id)).toEqual([
      "claude",
      "chatgpt",
      "cursor",
      "grok",
      "antigravity",
    ]);
    expect(brief.platforms[0]?.day).toBe(platformUtcDayId(Date.parse("2026-12-23T12:00:00.000Z")));
    for (const row of brief.platforms) {
      expect(row.tokens.value).toBe(PLATFORM_UNAVAILABLE);
    }
  });
});