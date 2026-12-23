import { describe, expect, it } from "vitest";
import type { ExecutorRecord } from "./executors.js";
import {
  PLATFORM_UNAVAILABLE,
  buildPlatformDailyReport,
  utcDayId,
} from "./platform-daily-report.js";

const NOW_MS = Date.parse("2026-12-23T15:00:00.000Z");
const UTC_DAY = "2026-12-23";

function baseExecutor(partial: Partial<ExecutorRecord> & Pick<ExecutorRecord, "id">): ExecutorRecord {
  const { id, ...rest } = partial;
  return {
    name: id,
    provider: "cursor",
    dispatch_mode: "push",
    how_to_push: "x",
    pull_cadence: null,
    capabilities: ["code"],
    capacity: "high",
    cost_model: "plan-included",
    trust: "internal",
    status: "active",
    notes: "",
    ...rest,
    id,
  };
}

describe("buildPlatformDailyReport", () => {
  it("returns five preset rows with tokens unavailable on every platform", () => {
    const rows = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [],
      heartbeat: null,
    });
    expect(rows.map((row) => row.id)).toEqual([
      "claude",
      "chatgpt",
      "cursor",
      "grok",
      "antigravity",
    ]);
    for (const row of rows) {
      expect(row.tokens).toEqual({
        value: PLATFORM_UNAVAILABLE,
        kind: "unavailable",
        source: "usage_ledger",
      });
      expect(row.day).toBe(UTC_DAY);
    }
  });

  it("counts cursor dispatches and wakes separately on the UTC day", () => {
    const rows = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [
        {
          kind: "dispatch",
          title: "Dispatched mynote",
          event_at: "2026-12-23T10:00:00.000Z",
          frontmatter: {
            type: "dispatch",
            outcome: "dispatched",
            repo: "mynote",
          },
        },
        {
          kind: "instruction",
          title: "Wake orbita maker",
          event_at: "2026-12-23T11:00:00.000Z",
          frontmatter: {
            type: "instruction",
            executor: "cursor",
            outcome: "sent",
            project: "orbita",
            lane: "maker",
          },
        },
      ],
      executors: [],
      heartbeat: null,
    });
    const cursor = rows.find((row) => row.id === "cursor");
    expect(cursor?.tasks).toMatchObject({ kind: "measured", value: 1 });
    expect(cursor?.wakes).toMatchObject({ kind: "measured", value: 1 });
    expect(cursor?.what.length).toBeGreaterThan(0);
  });

  it("uses estimated quota when a fresh executor trio exists", () => {
    const rows = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [
        baseExecutor({
          id: "cursor-cloud-agents",
          provider: "cursor",
          quota_remaining: 3,
          quota_estimated_at: "2026-12-23T12:00:00+00:00",
          quota_resets_at: "2026-12-24T00:00:00+00:00",
        }),
      ],
      heartbeat: null,
    });
    const cursor = rows.find((row) => row.id === "cursor");
    expect(cursor?.quota).toMatchObject({ kind: "estimated", value: 3 });
  });

  it("keeps stale quota as unavailable, not zero", () => {
    const rows = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [
        baseExecutor({
          id: "grok-bot",
          provider: "xai",
          quota_remaining: 0,
          quota_estimated_at: "2026-12-20T00:00:00+00:00",
          quota_resets_at: "2026-12-24T00:00:00+00:00",
        }),
      ],
      heartbeat: null,
    });
    const grok = rows.find((row) => row.id === "grok");
    expect(grok?.quota.value).toBe(PLATFORM_UNAVAILABLE);
  });
});

describe("utcDayId", () => {
  it("matches UTC calendar day", () => {
    expect(utcDayId(Date.parse("2026-12-23T23:59:00.000Z"))).toBe("2026-12-23");
  });
});