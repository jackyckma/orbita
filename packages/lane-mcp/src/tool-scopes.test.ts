import { describe, expect, it } from "vitest";
import { FakeTicketRepository } from "@orbita/tickets";
import { initializeMcp, listMcpTools, minimalMcpDeps } from "./mcp-test-helpers.js";
import {
  decideToolScope,
  decideToolScopeForCall,
  mappedScopesAreValid,
  MCP_TOOL_SCOPES,
} from "./tool-scopes.js";

const principal = {
  status: "active",
  scopes: ["notes:read", "notes:write", "tickets:read", "tickets:write:research"],
};

describe("MCP tool scopes", () => {
  it("maps every registered tool and only those tools", async () => {
    const off = await listMcpTools(minimalMcpDeps());
    const on = await listMcpTools(
      minimalMcpDeps({
        ticketsEnabled: true,
        tickets: {
          repository: new FakeTicketRepository(),
          actorConfig: {
            founderKeyIds: new Set(["key-1"]),
            integratorKeyIds: new Set(),
            keyMandates: new Map(),
          },
        },
      }),
    );
    const names = [...off, ...on].map((tool) => tool.name);
    expect(new Set(Object.keys(MCP_TOOL_SCOPES))).toEqual(new Set(names));
    expect(mappedScopesAreValid()).toBe(true);
  });

  it("leaves unbound keys unrestricted in enforce mode", () => {
    expect(
      decideToolScope({
        mode: "enforce",
        principal: null,
        tool: "github_get_file",
        args: {},
      }),
    ).toEqual({ effect: "allow" });
    expect(
      decideToolScope({
        mode: "enforce",
        principal: null,
        tool: "dispatch_cursor_agent",
        args: { repo: "mynote", task: "fix the viewer" },
      }),
    ).toEqual({ effect: "allow" });
  });

  it("requires dispatch:cursor to dispatch and notes:read to check status", () => {
    const denied = decideToolScope({
      mode: "enforce",
      principal,
      tool: "dispatch_cursor_agent",
      args: { repo: "mynote", task: "fix the viewer" },
    });
    expect(denied.effect).toBe("deny");
    if (denied.effect === "deny") {
      expect(denied.message).toContain("dispatch:cursor");
    }
    expect(
      decideToolScope({
        mode: "enforce",
        principal,
        tool: "dispatch_status",
        args: {},
      }).effect,
    ).toBe("allow");
    expect(
      decideToolScope({
        mode: "enforce",
        principal: { status: "active", scopes: ["dispatch:cursor"] },
        tool: "dispatch_cursor_agent",
        args: { repo: "mynote", task: "fix the viewer" },
      }).effect,
    ).toBe("allow");
  });

  it("shadow allows a missing scope and names would-deny", () => {
    expect(
      decideToolScope({
        mode: "shadow",
        principal,
        tool: "github_get_file",
        args: { repo: "a/b", path: "README.md" },
      }),
    ).toEqual({ effect: "would-deny", reason_code: "missing_scope" });
  });

  it("enforce denies with scope_denied and allows a granted note write", () => {
    const denied = decideToolScope({
      mode: "enforce",
      principal,
      tool: "trigger_automation",
      args: {},
    });
    expect(denied.effect).toBe("deny");
    if (denied.effect === "deny") {
      expect(denied.message).toContain("scope_denied");
      expect(denied.reason_code).toBe("missing_scope");
    }
    expect(
      decideToolScope({
        mode: "enforce",
        principal,
        tool: "note_put",
        args: { body: "hello" },
      }).effect,
    ).toBe("allow");
  });

  it("checks ticket_progress against the stored ticket function", async () => {
    const research = await decideToolScopeForCall({
      mode: "enforce",
      principal,
      tool: "ticket_progress",
      args: { ticket_id: "ticket-1" },
      loadTicketFunction: async () => "research",
    });
    const dev = await decideToolScopeForCall({
      mode: "enforce",
      principal,
      tool: "ticket_progress",
      args: { ticket_id: "ticket-1" },
      loadTicketFunction: async () => "dev",
    });
    const missing = await decideToolScopeForCall({
      mode: "enforce",
      principal,
      tool: "ticket_progress",
      args: { ticket_id: "missing" },
      loadTicketFunction: async () => null,
    });
    expect(research.effect).toBe("allow");
    expect(dev.effect).toBe("deny");
    if (dev.effect === "deny") {
      expect(dev.message).toContain("tickets:write:dev");
    }
    expect(missing.effect).toBe("allow");
  });

  it("requires the function-specific write scope", () => {
    expect(
      decideToolScope({
        mode: "enforce",
        principal,
        tool: "ticket_create",
        args: { ticket: { function: "research" } },
      }).effect,
    ).toBe("allow");
    expect(
      decideToolScope({
        mode: "enforce",
        principal,
        tool: "ticket_create",
        args: { ticket: { function: "dev" } },
      }).effect,
    ).toBe("deny");
  });

  it("does not evaluate when mode is off", () => {
    expect(
      decideToolScope({
        mode: "off",
        principal,
        tool: "github_get_file",
        args: {},
      }),
    ).toEqual({ effect: "allow" });
  });

  it("blocks a suspended principal even in shadow, and still allows whoami", async () => {
    expect(
      decideToolScope({
        mode: "shadow",
        principal: { ...principal, status: "suspended" },
        tool: "note_get",
        args: {},
      }),
    ).toMatchObject({ effect: "deny", reason_code: "principal_not_active" });
    expect(
      decideToolScope({
        mode: "enforce",
        principal: { ...principal, status: "suspended" },
        tool: "orbita_whoami",
        args: {},
      }).effect,
    ).toBe("allow");

    let calls = 0;
    const session = await initializeMcp(
      minimalMcpDeps({
        authorizeTool: async (tool) => {
          calls += 1;
          if (tool === "note_put") {
            return { allow: false, message: "scope_denied: note_put requires notes:write" };
          }
          return { allow: true };
        },
      }),
    );
    const denied = (await session.callTool("note_put", { body: "x" })) as {
      isError?: boolean;
      content?: { text?: string }[];
    };
    expect(denied.isError).toBe(true);
    expect(denied.content?.[0]?.text).toContain("scope_denied");
    const allowed = await session.callTool("orbita_whoami", {});
    expect(calls).toBe(2);
    expect(JSON.stringify(allowed)).toContain("tenant-a");
    await session.close();
  });
});
