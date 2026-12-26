import { describe, expect, it } from "vitest";
import type { ExecutorRecord } from "./executors.js";
import {
  PLATFORM_TICKET_OWNER,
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
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [],
      heartbeat: null,
    });
    expect(report.platforms.map((row) => row.id)).toEqual([
      "claude",
      "chatgpt",
      "cursor",
      "grok",
      "antigravity",
    ]);
    for (const row of report.platforms) {
      expect(row.tokens).toEqual({
        value: PLATFORM_UNAVAILABLE,
        kind: "unavailable",
        source: "usage_ledger",
      });
      expect(row.day).toBe(UTC_DAY);
    }
    expect(report.unattributed).toMatchObject({ kind: "measured", value: 0 });
  });

  it("counts cursor dispatches and wakes separately on the UTC day", () => {
    const report = buildPlatformDailyReport({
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
    const cursor = report.platforms.find((row) => row.id === "cursor");
    expect(cursor?.tasks).toMatchObject({ kind: "measured", value: 1 });
    expect(cursor?.wakes).toMatchObject({ kind: "measured", value: 1 });
    expect(cursor?.what.length).toBeGreaterThan(0);
  });

  it("puts gemini automation wakes in unattributed, not on a platform row", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [
        {
          kind: "instruction",
          title: "Gemini wake",
          event_at: "2026-12-23T09:00:00.000Z",
          frontmatter: {
            type: "instruction",
            executor: "gemini",
            outcome: "sent",
          },
        },
      ],
      executors: [],
      heartbeat: null,
    });
    const grok = report.platforms.find((row) => row.id === "grok");
    expect(grok?.wakes).toMatchObject({ kind: "measured", value: 0 });
    const cursor = report.platforms.find((row) => row.id === "cursor");
    expect(cursor?.wakes).toMatchObject({ kind: "measured", value: 0 });
    expect(report.unattributed).toMatchObject({ kind: "measured", value: 1 });
  });

  it("keeps chatgpt tasks unavailable when tickets were not queried (not zero)", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [baseExecutor({ id: PLATFORM_TICKET_OWNER.chatgpt, provider: "openai" })],
      heartbeat: null,
      tickets_query: { enabled: true, queried: false },
    });
    const chatgpt = report.platforms.find((row) => row.id === "chatgpt");
    expect(chatgpt?.tasks).toMatchObject({
      kind: "unavailable",
      value: PLATFORM_UNAVAILABLE,
    });
  });

  it("counts grok-bot tickets when the ticket query ran", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [baseExecutor({ id: PLATFORM_TICKET_OWNER.grok, provider: "xai" })],
      heartbeat: null,
      tickets_query: { enabled: true, queried: true },
      tickets: [
        {
          owner: PLATFORM_TICKET_OWNER.grok,
          status: "in_progress",
          title: "Research draft",
          event_at: "2026-12-23T08:00:00.000Z",
        },
      ],
    });
    const grok = report.platforms.find((row) => row.id === "grok");
    expect(grok?.tasks).toMatchObject({
      kind: "measured",
      value: 1,
      source: `tickets:owner=${PLATFORM_TICKET_OWNER.grok}`,
    });
  });

  it("reports measured zero tasks when the query ran and found no grok-bot tickets", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [],
      heartbeat: null,
      tickets_query: { enabled: true, queried: true },
      tickets: [],
    });
    const grok = report.platforms.find((row) => row.id === "grok");
    expect(grok?.tasks).toMatchObject({ kind: "measured", value: 0 });
  });

  it("attributes claude-hub agent_audit without inventing ticket zeros", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [baseExecutor({ id: PLATFORM_TICKET_OWNER.claude, provider: "anthropic" })],
      heartbeat: null,
      tickets_query: { enabled: false, queried: false },
      agent_audit: [
        {
          attributed_executor: PLATFORM_TICKET_OWNER.claude,
          decision: "allow",
          operation: "ticket_review",
          event_at: "2026-12-23T07:00:00.000Z",
        },
      ],
    });
    const claude = report.platforms.find((row) => row.id === "claude");
    expect(claude?.tasks).toMatchObject({
      kind: "measured",
      value: 1,
      source: "agent_audit:claude-hub",
    });
  });

  it("uses estimated quota when a fresh executor trio exists", () => {
    const report = buildPlatformDailyReport({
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
    const cursor = report.platforms.find((row) => row.id === "cursor");
    expect(cursor?.quota).toMatchObject({ kind: "estimated", value: 3 });
  });

  it("keeps quota unavailable when executor rows omit quota fields", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [baseExecutor({ id: PLATFORM_TICKET_OWNER.grok, provider: "xai" })],
      heartbeat: null,
    });
    const grok = report.platforms.find((row) => row.id === "grok");
    expect(grok?.quota).toMatchObject({
      kind: "unavailable",
      value: PLATFORM_UNAVAILABLE,
      source: `executor:${PLATFORM_TICKET_OWNER.grok}`,
    });
  });

  it("reports fresh hub quota_remaining 0 as estimated zero, not unavailable", () => {
    const estimatedAt = "2026-12-23T12:00:00+00:00";
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [
        baseExecutor({
          id: PLATFORM_TICKET_OWNER.grok,
          provider: "xai",
          quota_remaining: 0,
          quota_estimated_at: estimatedAt,
          quota_resets_at: "2026-12-24T00:00:00+00:00",
        }),
      ],
      heartbeat: null,
    });
    const grok = report.platforms.find((row) => row.id === "grok");
    expect(grok?.quota).toEqual({
      kind: "estimated",
      value: 0,
      source: `executor:${PLATFORM_TICKET_OWNER.grok}@${estimatedAt}`,
    });
  });

  it("keeps stale quota as unavailable, not zero", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [
        baseExecutor({
          id: PLATFORM_TICKET_OWNER.grok,
          provider: "xai",
          quota_remaining: 0,
          quota_estimated_at: "2026-12-20T00:00:00+00:00",
          quota_resets_at: "2026-12-24T00:00:00+00:00",
        }),
      ],
      heartbeat: null,
    });
    const grok = report.platforms.find((row) => row.id === "grok");
    expect(grok?.quota.value).toBe(PLATFORM_UNAVAILABLE);
  });

  it("counts Orbita harness errors only in unattributed", () => {
    const report = buildPlatformDailyReport({
      utc_day: UTC_DAY,
      now_ms: NOW_MS,
      notes: [],
      executors: [],
      heartbeat: null,
      harness_runs: [
        {
          runtime: "orbita",
          status: "failed",
          error: "timeout",
          started_at: "2026-12-23T06:00:00.000Z",
        },
      ],
    });
    for (const row of report.platforms) {
      expect(row.errors.value === 0 || row.errors.kind === "unavailable").toBe(true);
    }
    expect(report.unattributed).toMatchObject({ kind: "measured", value: 1 });
  });
});

describe("utcDayId", () => {
  it("matches UTC calendar day", () => {
    expect(utcDayId(Date.parse("2026-12-23T23:59:00.000Z"))).toBe("2026-12-23");
  });
});