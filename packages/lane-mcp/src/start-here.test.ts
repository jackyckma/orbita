import type { MemoryDb } from "@orbita/memory";
import { describe, expect, it } from "vitest";
import { initializeMcp, minimalMcpDeps } from "./mcp-test-helpers.js";
import {
  DEFAULT_START_HERE,
  HUB_START_HERE_KEY,
  buildStartHereResult,
} from "./start-here.js";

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

describe("buildStartHereResult", () => {
  it("returns hub/start-here when the tenant memory is present", () => {
    const result = buildStartHereResult({
      memory: "  Brain is Claude.  ",
      tools: [
        { name: "orbita_start_here", description: "first" },
        { name: "memory_get", description: "Read a memory" },
        { name: "note_search", description: "Search notes" },
      ],
    });
    expect(result.key).toBe(HUB_START_HERE_KEY);
    expect(result.source).toBe("memory");
    expect(result.content).toBe("  Brain is Claude.  ");
    expect(result.tools.map((tool) => tool.name)).toEqual([
      "memory_get",
      "note_search",
    ]);
  });

  it("returns a helpful default and still lists other tools when memory is missing", () => {
    const result = buildStartHereResult({
      memory: null,
      tools: [{ name: "memory_put", description: "Write memory" }],
    });
    expect(result.source).toBe("default");
    expect(result.content).toBe(DEFAULT_START_HERE);
    expect(result.content).toContain("hub/inbox");
    expect(result.content).toContain("hub/start-here");
    expect(result.content).toContain("detail=compact");
    expect(result.content).toContain("detail=full");
    expect(result.content).toContain("project_list");
    expect(result.content).toContain("project_get");
    expect(result.content).toContain("ticket_list");
    expect(result.content).toContain("exit immediately");
    expect(result.tools).toEqual([
      { name: "memory_put", description: "Write memory" },
    ]);
  });

  it("treats blank memory as missing", () => {
    const result = buildStartHereResult({ memory: "  \n", tools: [] });
    expect(result.source).toBe("default");
  });
});

describe("orbita_start_here tool", () => {
  it("returns tenant memory and the other tools", async () => {
    const session = await initializeMcp(
      minimalMcpDeps({ memoryDb: memoryDbReturning("hub briefing") }),
    );
    const result = await session.callTool("orbita_start_here", {});
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    const payload = JSON.parse(text) as {
      source: string;
      content: string;
      tools: Array<{ name: string }>;
    };
    expect(payload.source).toBe("memory");
    expect(payload.content).toBe("hub briefing");
    expect(payload.tools.some((tool) => tool.name === "memory_get")).toBe(true);
    expect(payload.tools.some((tool) => tool.name === "orbita_start_here")).toBe(
      false,
    );
    await session.close();
  });

  it("returns the default when hub/start-here is missing", async () => {
    const session = await initializeMcp(
      minimalMcpDeps({ memoryDb: memoryDbReturning(null) }),
    );
    const result = await session.callTool("orbita_start_here", {});
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    const payload = JSON.parse(text) as { source: string; content: string };
    expect(payload.source).toBe("default");
    expect(payload.content).toBe(DEFAULT_START_HERE);
    await session.close();
  });
});
