import { describe, expect, it } from "vitest";
import type { ExecutorRecord } from "./executors.js";
import { preferExecutors, quotaEstimateState } from "./quota-preference.js";

const NOW = Date.parse("2026-06-01T12:00:00.000Z");

function baseRow(overrides: Partial<ExecutorRecord> = {}): ExecutorRecord {
  return {
    id: "test-exec",
    name: "Test",
    provider: "test",
    dispatch_mode: "push",
    how_to_push: "api",
    pull_cadence: null,
    capabilities: ["code"],
    capacity: "high",
    cost_model: "plan-included",
    trust: "internal",
    status: "active",
    notes: "",
    ...overrides,
  };
}

function freshQuota(
  remaining: number,
  estimatedAt = "2026-06-01T11:00:00.000Z",
  resetsAt = "2026-06-02T00:00:00.000Z",
): Partial<ExecutorRecord> {
  return {
    quota_remaining: remaining,
    quota_estimated_at: estimatedAt,
    quota_resets_at: resetsAt,
  };
}

describe("quotaEstimateState", () => {
  it("missing fields are unknown and not deferred via preferExecutors", () => {
    const row = baseRow();
    expect(quotaEstimateState(row, NOW)).toBe("unknown");
    const result = preferExecutors({ nowMs: NOW, candidates: [row] });
    expect(result.deferred).toBe(false);
    expect(result.suggested_id).toBe("test-exec");
  });

  it("only quota_remaining set is unknown", () => {
    const row = baseRow({ quota_remaining: 5 });
    expect(quotaEstimateState(row, NOW)).toBe("unknown");
  });

  it("estimated_at 49 hours old is unknown", () => {
    const row = baseRow(
      freshQuota(3, "2026-05-30T10:59:00.000Z", "2026-06-02T00:00:00.000Z"),
    );
    expect(quotaEstimateState(row, NOW)).toBe("unknown");
  });

  it("estimated_at in the future is unknown", () => {
    const row = baseRow(
      freshQuota(3, "2026-06-01T13:00:00.000Z", "2026-06-02T00:00:00.000Z"),
    );
    expect(quotaEstimateState(row, NOW)).toBe("unknown");
  });

  it("resets_at in the past is unknown", () => {
    const row = baseRow(
      freshQuota(3, "2026-06-01T11:00:00.000Z", "2026-06-01T10:00:00.000Z"),
    );
    expect(quotaEstimateState(row, NOW)).toBe("unknown");
  });

  it("fresh remaining > 0 is quota_left", () => {
    const row = baseRow(freshQuota(7));
    expect(quotaEstimateState(row, NOW)).toBe("quota_left");
  });

  it("fresh remaining 0 is short", () => {
    const row = baseRow(freshQuota(0));
    expect(quotaEstimateState(row, NOW)).toBe("short");
  });

  it("does not throw on garbage fields", () => {
    const row = baseRow({
      quota_remaining: 1,
      quota_estimated_at: "not-a-date",
      quota_resets_at: "also-bad",
    });
    expect(() => quotaEstimateState(row, NOW)).not.toThrow();
    expect(quotaEstimateState(row, NOW)).toBe("unknown");
  });
});

describe("preferExecutors", () => {
  it("one fresh remaining 0 is deferred with suggested_id null and ordered length 1", () => {
    const row = baseRow({ id: "only", ...freshQuota(0) });
    const result = preferExecutors({ nowMs: NOW, candidates: [row] });
    expect(result.ordered).toHaveLength(1);
    expect(result.deferred).toBe(true);
    expect(result.suggested_id).toBeNull();
  });

  it("one short and one unknown suggests the unknown id and deferred is false", () => {
    const short = baseRow({ id: "short-one", ...freshQuota(0) });
    const unknown = baseRow({ id: "unk-one" });
    const result = preferExecutors({ nowMs: NOW, candidates: [short, unknown] });
    expect(result.deferred).toBe(false);
    expect(result.suggested_id).toBe("unk-one");
    expect(result.ordered.map((r) => r.id)).toEqual(["unk-one", "short-one"]);
  });

  it("remaining 9 ranks before remaining 3", () => {
    const nine = baseRow({ id: "nine", ...freshQuota(9) });
    const three = baseRow({ id: "three", ...freshQuota(3) });
    const result = preferExecutors({ nowMs: NOW, candidates: [three, nine] });
    expect(result.ordered.map((r) => r.id)).toEqual(["nine", "three"]);
    expect(result.suggested_id).toBe("nine");
  });

  it("equal remaining ties break by id ascending", () => {
    const b = baseRow({ id: "b-exec", ...freshQuota(5) });
    const a = baseRow({ id: "a-exec", ...freshQuota(5) });
    const result = preferExecutors({ nowMs: NOW, candidates: [b, a] });
    expect(result.ordered.map((r) => r.id)).toEqual(["a-exec", "b-exec"]);
  });

  it("capability filter drops a row that lacks it", () => {
    const code = baseRow({ id: "coder", capabilities: ["code"], ...freshQuota(2) });
    const docs = baseRow({
      id: "writer",
      capabilities: ["docs"],
      ...freshQuota(10),
    });
    const result = preferExecutors({
      nowMs: NOW,
      candidates: [code, docs],
      capability: "code",
    });
    expect(result.ordered).toHaveLength(1);
    expect(result.ordered[0]!.id).toBe("coder");
  });

  it("empty list is not deferred", () => {
    const result = preferExecutors({ nowMs: NOW, candidates: [] });
    expect(result).toEqual({ ordered: [], deferred: false, suggested_id: null });
  });
});