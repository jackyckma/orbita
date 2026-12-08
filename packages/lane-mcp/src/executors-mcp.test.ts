import { describe, expect, it } from "vitest";
import { initializeMcp, listMcpTools, minimalMcpDeps } from "./mcp-test-helpers.js";

describe("executor MCP tools", () => {
  it("returns the personal-jacky seed and does not register executor_update", async () => {
    const deps = minimalMcpDeps({ clientId: "personal-jacky" });
    const tools = await listMcpTools(deps);
    expect(tools.map((tool) => tool.name)).not.toContain("executor_update");
    const session = await initializeMcp(deps);
    const result = await session.callTool("executor_get", { id: "grok-bot" });
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    const payload = JSON.parse(text) as {
      executor: { id: string; trust: string; status: string; dispatch_mode: string };
      history: unknown[];
    };
    expect(payload.executor).toMatchObject({
      id: "grok-bot",
      trust: "external-untrusted",
      status: "planned",
      dispatch_mode: "pull",
    });
    expect(payload.history).toEqual([]);
    await session.close();
  });
});
