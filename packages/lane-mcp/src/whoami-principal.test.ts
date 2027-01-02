import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { initializeMcp, minimalMcpDeps } from "./mcp-test-helpers.js";

describe("orbita_whoami principal fields", () => {
  it("includes principal_id and principal_scopes when a principal is bound", async () => {
    const session = await initializeMcp(
      minimalMcpDeps({
        apiKeyId: "key-bound",
        principal: {
          id: "a1111111-1111-4111-8111-111111111111",
          kind: "human",
          status: "active",
          scopes: ["tickets:read", "notes:read", "sessions:use"],
          mandate_ids: [],
        },
      }),
    );

    const result = (await session.callTool("orbita_whoami", {})) as CallToolResult;
    await session.close();

    const text = result.content?.[0]?.type === "text" ? result.content[0].text : "";
    expect(JSON.parse(text)).toEqual({
      client_id: "tenant-a",
      key_prefix: "test",
      key_label: null,
      scopes: ["sessions:use"],
      principal_id: "a1111111-1111-4111-8111-111111111111",
      principal_kind: "human",
      principal_status: "active",
      principal_scopes: ["tickets:read", "notes:read", "sessions:use"],
      mandate_ids: [],
    });
  });
});