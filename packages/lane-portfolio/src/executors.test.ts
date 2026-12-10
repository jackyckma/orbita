import { describe, expect, it } from "vitest";
import {
  applyExecutorPatch,
  commitExecutorPatch,
  getExecutor,
  listExecutors,
  seedExecutors,
  type ExecutorRecord,
} from "./executors.js";

describe("personal-jacky executor seed", () => {
  const seed = seedExecutors("personal-jacky");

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
