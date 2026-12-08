import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { describe, expect, it } from "vitest";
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

  it("rejects an unknown portfolio_brief detail before reading notes", async () => {
    const result = await executeHubTool(
      "portfolio_brief",
      { since: "2026-08-17T00:00:00.000Z", detail: "huge" },
      deps(null),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe("detail must be compact or full");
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
