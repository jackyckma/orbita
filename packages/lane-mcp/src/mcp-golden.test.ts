/** mcp-golden: legacy tool baseline when tickets flag is off. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ORBITA_MCP_SERVER_INSTRUCTIONS } from "./mcp-instructions.js";
import { initializeMcp, listMcpTools, minimalMcpDeps } from "./mcp-test-helpers.js";

const baselinePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../test-fixtures/mcp-tools-baseline.json",
);

const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as {
  tools: Array<{ name: string; inputSchema: unknown }>;
};

describe("MCP tool golden (tickets flag off)", () => {
  it("lists the legacy tools with strict input schemas", async () => {
    const tools = await listMcpTools(minimalMcpDeps());
    const listed = tools.map(({ name, inputSchema }) => ({ name, inputSchema }));
    expect(listed).toEqual(
      baseline.tools,
    );
    expect(tools).toHaveLength(26);
    expect(tools.some((tool) => tool.name === "project_list")).toBe(true);
    expect(tools.some((tool) => tool.name === "project_get")).toBe(true);
    expect(tools.some((tool) => tool.name === "project_update")).toBe(true);
    expect(tools.some((tool) => tool.name === "executor_list")).toBe(true);
    expect(tools.some((tool) => tool.name === "executor_get")).toBe(true);
    expect(tools.some((tool) => tool.name === "wake_targets")).toBe(true);
    expect(tools.some((tool) => tool.name === "dispatch_cursor_agent")).toBe(true);
    expect(tools.some((tool) => tool.name === "dispatch_status")).toBe(true);
    expect(tools.some((tool) => tool.name === "executor_update")).toBe(false);
    expect(tools.every((tool) => tool.description.trim().length > 0)).toBe(true);
    expect(
      tools.find((tool) => tool.name === "orbita_start_here")?.description,
    ).toMatch(/first in every session/i);
    expect(
      tools.find((tool) => tool.name === "portfolio_brief")?.description,
    ).toMatch(/detail=compact is the default/);
    for (const tool of tools) {
      const schema = tool.inputSchema as { type?: string };
      expect(schema.type).toBe("object");
    }
    const serialized = JSON.stringify(tools);
    expect(serialized).not.toContain("$schema");
    expect(serialized).not.toContain("additionalProperties");
    expect(serialized).not.toContain("exclusiveMinimum");
    expect(serialized).not.toContain("exclusiveMaximum");
  });

  it("sets initialize instructions (always, including tickets off)", async () => {
    const session = await initializeMcp(minimalMcpDeps());
    expect(session.instructions).toBe(ORBITA_MCP_SERVER_INSTRUCTIONS);
    expect(session.instructions).toContain("call orbita_start_here first");
    expect(session.instructions).toContain("ticket_propose");
    expect(session.instructions).toContain("ticket_list");
    expect(session.instructions).toContain("exit immediately");
    expect(session.instructions).toContain("ticket-executors");
    await session.close();
  });
});
