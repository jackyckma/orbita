import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import {
  PERSONAL_JACKY_CLIENT_ID,
  createInMemoryCharterStore,
  personalJackyCharterSeeds,
  seedProjectCharters,
} from "@orbita/portfolio";
import { describe, expect, it } from "vitest";
import type { ExecutorRecord, ExecutorRevision, ExecutorStore } from "@orbita/portfolio";
import { commitExecutorPatch, seedExecutors } from "@orbita/portfolio";
import {
  HUB_CHAT_TOOL_NAMES,
  HUB_CHAT_TOOL_SPECS,
  bindHubChatTools,
  executeHubTool,
  type HubToolDeps,
} from "./hub-tools.js";
import { HUB_START_HERE_KEY } from "./start-here.js";

function memoryDbReturning(content: string | null): MemoryDb {
  const rows = content === null ? [] : [{ content }];
  const chain = {
    select() {
      return chain;
    },
    from() {
      return chain;
    },
    where() {
      return chain;
    },
    limit: async () => rows,
  };
  return { db: chain } as unknown as MemoryDb;
}

function deps(content: string | null): HubToolDeps {
  return {
    clientId: "personal-jacky",
    memoryDb: memoryDbReturning(content),
    memoryEnv: { MEMORY_TOP_K: 8 } as MemoryEnv,
    credentialsDb: {} as CredentialsDb,
    secretsKey: "test-secrets-key",
    listTools: () => [
      { name: "memory_get", description: "Read a memory" },
      { name: "web_search", description: "Search the web" },
    ],
  };
}

const REQUIRED_TOOLS = [
  "orbita_start_here",
  "project_list",
  "project_get",
  "project_update",
  "portfolio_brief",
  "memory_get",
  "memory_list",
  "memory_put",
  "note_get",
  "note_list",
  "note_search",
  "note_put",
  "note_links",
  "note_neighbors",
  "note_link",
  "github_get_file",
  "github_list_commits",
  "github_list_pull_requests",
  "trigger_automation",
  "wake_targets",
  "dispatch_cursor_agent",
  "dispatch_status",
  "executor_list",
  "executor_get",
  "executor_update",
];

describe("hub chat tool wiring", () => {
  it("exposes the hub MCP capabilities used by Orbita Chat", () => {
    expect(HUB_CHAT_TOOL_NAMES).toEqual(REQUIRED_TOOLS);
  });

  it("orbita_start_here reads hub/start-here through the shared handler", async () => {
    const result = await executeHubTool("orbita_start_here", {}, deps("香港也能用"));
    expect(result.isError).toBe(false);
    const payload = JSON.parse(result.text) as {
      key: string;
      source: string;
      content: string;
      tools: Array<{ name: string }>;
    };
    expect(payload.key).toBe(HUB_START_HERE_KEY);
    expect(payload.source).toBe("memory");
    expect(payload.content).toBe("香港也能用");
    expect(payload.tools.map((tool) => tool.name)).toEqual(["memory_get", "web_search"]);
  });

  it("bindHubChatTools executes memory_get via the same handler", async () => {
    const tools = bindHubChatTools(deps("briefing"));
    const memoryGet = tools.find((tool) => tool.name === "memory_get");
    expect(memoryGet).toBeDefined();
    const value = (await memoryGet!.execute({ key: "hub/start-here" })) as {
      key: string;
      content: string;
    };
    expect(value).toEqual({ key: "hub/start-here", content: "briefing" });
  });

  it("describes portfolio_brief compact as the default and full as drill-down", () => {
    const spec = HUB_CHAT_TOOL_SPECS.find((tool) => tool.name === "portfolio_brief");
    expect(spec?.description).toMatch(/detail=compact is the default/);
    expect(spec?.description).toMatch(/detail=full/);
    expect(spec?.description).toMatch(/project filter works in both modes/);
    const parameters = spec?.parameters as {
      properties?: { detail?: { enum?: string[] } };
    };
    expect(parameters.properties?.detail?.enum).toEqual(["compact", "full"]);
  });

  it("rejects a relative portfolio_brief since before reading notes", async () => {
    const result = await executeHubTool("portfolio_brief", { since: "today" }, deps(null));
    expect(result.isError).toBe(true);
    expect(result.text).toContain("2026-12-04T00:00:00.000Z");
  });

  it("rejects note_links limit above 200 before querying notes", async () => {
    const result = await executeHubTool(
      "note_links",
      { id: "11111111-1111-4111-8111-111111111111", limit: 201 },
      deps(null),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("limit must be an integer from 1 to 200");
  });

  it("rejects note_neighbors include_body when not a boolean", async () => {
    const result = await executeHubTool(
      "note_neighbors",
      { id: "11111111-1111-4111-8111-111111111111", include_body: "yes" },
      deps(null),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe("include_body must be a boolean");
  });

  it("rejects note_search limit above 50 before querying notes", async () => {
    const result = await executeHubTool(
      "note_search",
      { query: "orbita", limit: 51 },
      deps(null),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("limit must be an integer from 1 to 50");
  });

  it("rejects an unknown portfolio_brief detail before reading notes", async () => {
    const result = await executeHubTool(
      "portfolio_brief",
      { since: "2026-08-17T00:00:00.000Z", detail: "huge" },
      deps(null),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe("detail must be compact or full");
  });

  it("lists the personal-jacky seed and refuses executor_update outside the hub", async () => {
    const listed = await executeHubTool("executor_list", {}, deps(null));
    expect(listed.isError).toBe(false);
    const payload = JSON.parse(listed.text) as { executors: Array<{ id: string }> };
    expect(payload.executors.map((row) => row.id)).toContain("grok-bot");

    const denied = await executeHubTool(
      "executor_update",
      { id: "grok-bot", patch: { status: "active" } },
      deps(null),
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toBe("executor_update is hub-only");
  });

  it("appends a before/after revision from the hub", async () => {
    const records = new Map<string, ExecutorRecord>();
    const revisions: ExecutorRevision[] = [];
    const store: ExecutorStore = {
      async listRecords() {
        return [...records.values()];
      },
      async history(_clientId, executorId) {
        return revisions.filter((row) => row.executor_id === executorId);
      },
      async update(clientId, executorId, patch) {
        const applied = commitExecutorPatch(clientId, [...records.values()], executorId, patch);
        if (!applied.ok) return applied;
        records.set(applied.executor.id, applied.executor);
        const revision: ExecutorRevision = {
          executor_id: applied.executor.id,
          before: applied.before,
          after: applied.after,
          actor: "hub",
          at: "2026-12-08T00:00:00.000Z",
        };
        revisions.push(revision);
        return { ok: true, executor: applied.executor, revision };
      },
    };
    const hub = { ...deps(null), allowExecutorUpdate: true, executorStore: store };
    const updated = await executeHubTool(
      "executor_update",
      { id: "grok-bot", patch: { status: "active" } },
      hub,
    );
    expect(updated.isError).toBe(false);
    const body = JSON.parse(updated.text) as {
      executor: { status: string };
      revision: { before: { status: string }; after: { status: string } };
    };
    expect(body.executor.status).toBe("active");
    expect(body.revision.before.status).toBe("planned");
    expect(body.revision.after.status).toBe("active");
    const got = await executeHubTool("executor_get", { id: "grok-bot" }, hub);
    const read = JSON.parse(got.text) as { history: ExecutorRevision[] };
    expect(read.history).toHaveLength(1);
    expect(seedExecutors("personal-jacky").find((row) => row.id === "grok-bot")?.status).toBe(
      "planned",
    );
  });

  it("lists, reads, and updates charters for the hub tenant and records who and why", async () => {
    const charters = createInMemoryCharterStore();
    const now = new Date("2026-12-08T12:00:00.000Z");
    await seedProjectCharters(charters, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now,
    });
    const hub = {
      ...deps(null),
      clientId: PERSONAL_JACKY_CLIENT_ID,
      hubClientId: PERSONAL_JACKY_CLIENT_ID,
      charters,
      now,
    };
    const listed = await executeHubTool("project_list", {}, hub);
    expect(listed.isError).toBe(false);
    const listPayload = JSON.parse(listed.text) as {
      projects: Array<{ slug: string; priority_tier: number; effective_tier: number; autonomy_level: string }>;
    };
    const life = listPayload.projects.find((project) => project.slug === "life-assistant");
    expect(life).toMatchObject({ priority_tier: 3, effective_tier: 2, autonomy_level: "normal" });
    expect(listPayload.projects[0]?.slug).toBe("mynote");
    expect(listPayload.projects.find((project) => project.slug === "mynote")).toMatchObject({
      priority_tier: 1,
      effective_tier: 1,
      autonomy_level: "high",
    });
    expect(listPayload.projects.find((project) => project.slug === "orbita")?.priority_tier).toBe(1);

    const got = await executeHubTool("project_get", { slug: "jackyma-info" }, hub);
    expect(got.isError).toBe(false);
    const charter = JSON.parse(got.text) as { repos: string[]; history: unknown[]; notes: string };
    expect(charter.repos).toEqual(["jackyckma/AutoOrbit"]);
    expect(charter.notes).toContain("rc4");
    expect(charter.history).toHaveLength(1);

    const denied = await executeHubTool(
      "project_update",
      { slug: "orbita", updated_by: "other", reason: "no", priority_tier: 5 },
      { ...hub, clientId: "other-tenant" },
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toBe("project_update is only allowed for the hub tenant");

    const updated = await executeHubTool(
      "project_update",
      {
        slug: "orbita",
        updated_by: "orbita-chat",
        reason: "note the research item is still open",
        notes: "still open",
      },
      hub,
    );
    expect(updated.isError).toBe(false);
    const updatePayload = JSON.parse(updated.text) as {
      changed: boolean;
      event: { actor: string; reason: string; changes: { notes: { from: string; to: string } } };
    };
    expect(updatePayload.changed).toBe(true);
    expect(updatePayload.event.actor).toBe("orbita-chat");
    expect(updatePayload.event.reason).toContain("research item");
    expect(updatePayload.event.changes.notes.to).toBe("still open");

    const again = await seedProjectCharters(charters, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now,
    });
    expect(again.left_edited).toContain("orbita");
    expect(again.inserted).toEqual([]);
  });

  it("returns the MCP not-found error for a missing memory", async () => {
    const result = await executeHubTool(
      "memory_get",
      { key: "missing" },
      deps(null),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe("Memory not found: missing");
  });
});
