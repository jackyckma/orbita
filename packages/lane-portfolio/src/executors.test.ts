import { describe, expect, it } from "vitest";
import {
  applyExecutorPatch,
  commitExecutorPatch,
  getExecutor,
  listExecutors,
  parseExecutorRecord,
  QUOTA_ESTIMATE_MAX_AGE_MS,
  seedExecutors,
  type ExecutorRecord,
} from "./executors.js";

const quotaBase = seedExecutors("personal-jacky").find((row) => row.id === "grok-bot")!;

describe("personal-jacky executor seed", () => {
  const seed = seedExecutors("personal-jacky");

  it("has no quota estimate keys on seeded rows", () => {
    for (const row of seed) {
      expect(row).not.toHaveProperty("quota_remaining");
      expect(row).not.toHaveProperty("quota_resets_at");
      expect(row).not.toHaveProperty("quota_estimated_at");
      expect(JSON.stringify(row)).not.toMatch(/quota_remaining|quota_resets_at|quota_estimated_at/);
    }
    expect(QUOTA_ESTIMATE_MAX_AGE_MS).toBe(48 * 60 * 60 * 1000);
  });

  it("seeds the eight dispatch rows and nothing for other clients", () => {
    expect([...seed.map((row) => row.id)].sort()).toEqual([
      "antigravity",
      "chatgpt-tasks",
      "claude-hub",
      "cursor-automations",
      "cursor-cloud-agents",
      "gemini",
      "grok-bot",
      "wsl-home-runner",
    ]);
    expect(seedExecutors("other-client")).toEqual([]);
  });

  it("matches the founder dispatch order of record", () => {
    const byId = Object.fromEntries(seed.map((row) => [row.id, row]));
    expect(byId["cursor-cloud-agents"]).toMatchObject({
      dispatch_mode: "push",
      how_to_push: "cursor_cloud_agents_api",
      capabilities: ["code", "docs"],
      capacity: "high",
      cost_model: "plan-included",
      trust: "internal",
      status: "active",
    });
    expect(byId["cursor-automations"]).toMatchObject({
      dispatch_mode: "pull",
      status: "active",
      capacity: "high",
      cost_model: "plan-included",
      trust: "internal",
    });
    expect(byId["cursor-automations"]?.pull_cadence).toMatch(/Maker\/Checker/);
    expect(byId["grok-bot"]).toMatchObject({
      dispatch_mode: "pull",
      capabilities: ["research", "browse", "content"],
      capacity: "high",
      cost_model: "plan-included",
      trust: "external-untrusted",
      status: "planned",
    });
    expect(byId["chatgpt-tasks"]).toMatchObject({
      dispatch_mode: "pull",
      capacity: "medium",
      status: "planned",
    });
    expect(byId["gemini"]).toMatchObject({
      dispatch_mode: "pull",
      capacity: "medium",
      status: "active",
      trust: "internal",
    });
    expect(byId["gemini"]?.pull_cadence).toMatch(/MCP dev mode/);
    expect(byId["antigravity"]).toMatchObject({
      dispatch_mode: "push",
      how_to_push: "mcp",
      capabilities: ["code"],
      capacity: "medium",
      status: "planned",
    });
    expect(byId["claude-hub"]).toMatchObject({
      dispatch_mode: "pull",
      pull_cadence: "daily chief-of-staff",
      capacity: "high",
      status: "active",
      trust: "internal",
    });
    expect(byId["claude-hub"]?.notes).toMatch(/45 minutes/);
    expect(byId["wsl-home-runner"]).toMatchObject({
      dispatch_mode: "pull",
      how_to_push: null,
      capabilities: ["code", "docs"],
      capacity: "medium",
      cost_model: "plan-included",
      trust: "internal",
      status: "planned",
    });
    expect(byId["wsl-home-runner"]?.pull_cadence).toMatch(/10 minutes/);
    expect(byId["wsl-home-runner"]?.notes).toMatch(/45 minutes/);
  });
});

describe("parseExecutorRecord quota fields", () => {
  const row = { ...quotaBase, capabilities: [...quotaBase.capabilities] };

  it("omits absent and null quota fields", () => {
    const parsed = parseExecutorRecord(row);
    expect(parsed).not.toHaveProperty("quota_remaining");
    expect(parseExecutorRecord({ ...row, quota_remaining: null })).not.toHaveProperty("quota_remaining");
  });

  it("accepts a full trio or a single field", () => {
    expect(
      parseExecutorRecord({
        ...row,
        quota_remaining: 3,
        quota_resets_at: "2026-12-19T00:00:00Z",
        quota_estimated_at: "2026-12-18T12:00:00+08:00",
      }),
    ).toMatchObject({
      quota_remaining: 3,
      quota_resets_at: "2026-12-19T00:00:00Z",
      quota_estimated_at: "2026-12-18T12:00:00+08:00",
    });
    expect(parseExecutorRecord({ ...row, quota_remaining: 0 })).toMatchObject({ quota_remaining: 0 });
    expect(parseExecutorRecord({ ...row, quota_remaining: 0 })).not.toHaveProperty("quota_resets_at");
  });

  it("rejects invalid quota values", () => {
    for (const quota_remaining of [-1, 1.5, "1"]) {
      expect(() => parseExecutorRecord({ ...row, quota_remaining })).toThrow(/grok-bot/);
    }
    for (const bad of ["2026-12-18", "2026-12-18T00:00:00"]) {
      expect(() => parseExecutorRecord({ ...row, quota_resets_at: bad })).toThrow(/grok-bot/);
      expect(() => parseExecutorRecord({ ...row, quota_estimated_at: bad })).toThrow(/grok-bot/);
    }
  });
});

describe("applyExecutorPatch quota fields", () => {
  it("records only quota keys when setting the trio", () => {
    const applied = applyExecutorPatch(quotaBase, {
      quota_remaining: 5,
      quota_resets_at: "2026-12-20T00:00:00Z",
      quota_estimated_at: "2026-12-18T23:00:00Z",
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.before).toEqual({});
    expect(applied.after).toEqual({
      quota_remaining: 5,
      quota_resets_at: "2026-12-20T00:00:00Z",
      quota_estimated_at: "2026-12-18T23:00:00Z",
    });
    expect(applied.executor).toMatchObject(applied.after);
  });

  it("clears quota_remaining and omits the key", () => {
    const withQuota: ExecutorRecord = {
      ...quotaBase,
      capabilities: [...quotaBase.capabilities],
      quota_remaining: 2,
    };
    const applied = applyExecutorPatch(withQuota, { quota_remaining: null });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.executor).not.toHaveProperty("quota_remaining");
    expect(applied.before).toEqual({ quota_remaining: 2 });
    expect(applied.after).toEqual({});
  });

  it("keeps quota_remaining when patching notes", () => {
    const withQuota: ExecutorRecord = {
      ...quotaBase,
      capabilities: [...quotaBase.capabilities],
      quota_remaining: 7,
    };
    const applied = applyExecutorPatch(withQuota, { notes: "quota note" });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.executor.quota_remaining).toBe(7);
    expect(applied.after).toEqual({ notes: "quota note" });
    expect(applied.before.notes).toBe(quotaBase.notes);
  });
});

describe("applyExecutorPatch", () => {
  const current = seedExecutors("personal-jacky").find((row) => row.id === "grok-bot")!;

  it("records a before/after diff and rejects no-ops and unknown fields", () => {
    const applied = applyExecutorPatch(current, { status: "active" });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.before).toEqual({ status: "planned" });
    expect(applied.after).toEqual({ status: "active" });
    expect(applied.executor.status).toBe("active");

    expect(applyExecutorPatch(current, { status: "planned" }).ok).toBe(false);
    expect(applyExecutorPatch(current, {}).ok).toBe(false);
    expect(applyExecutorPatch(current, { id: "other" }).ok).toBe(false);
  });

  it("clears pull_cadence when switching to push", () => {
    const applied = applyExecutorPatch(current, {
      dispatch_mode: "push",
      how_to_push: "xai_api",
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.executor.pull_cadence).toBeNull();
    expect(applied.executor.how_to_push).toBe("xai_api");
    expect(applied.before.pull_cadence).toEqual(current.pull_cadence);
    expect(applied.after.pull_cadence).toBeNull();
  });

  it("applies a second patch on top of the stored row, not the seed", () => {
    const first = commitExecutorPatch("personal-jacky", [], "grok-bot", { status: "disabled" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = commitExecutorPatch(
      "personal-jacky",
      [first.executor],
      "grok-bot",
      { notes: "still disabled" },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.executor.status).toBe("disabled");
    expect(second.executor.notes).toBe("still disabled");
    expect(second.after).toEqual({ notes: "still disabled" });
    expect(second.before.status).toBeUndefined();
  });

  it("refuses a push row without how_to_push", () => {
    const applied = applyExecutorPatch(current, { dispatch_mode: "push" });
    expect(applied).toEqual({ ok: false, message: "push requires how_to_push" });
  });
});

describe("list and get", () => {
  it("lets a stored row replace the seed and filters by capability", () => {
    const stored: ExecutorRecord[] = [
      {
        ...seedExecutors("personal-jacky").find((row) => row.id === "grok-bot")!,
        status: "disabled",
      },
    ];
    expect(getExecutor("personal-jacky", "grok-bot", stored)?.status).toBe("disabled");
    expect(getExecutor("personal-jacky", "missing", stored)).toBeNull();
    const research = listExecutors("personal-jacky", stored, { capability: "research" });
    expect(research.map((row) => row.id).sort()).toEqual([
      "chatgpt-tasks",
      "gemini",
      "grok-bot",
    ]);
    expect(listExecutors("personal-jacky", stored, { status: "disabled" }).map((row) => row.id)).toEqual([
      "grok-bot",
    ]);
  });
});
