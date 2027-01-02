import { Hono } from "hono";
import {
  createErrorHandler,
  createLogger,
  requestIdMiddleware,
} from "@orbita/platform";
import { describe, expect, it } from "vitest";
import { createAgentPrincipalAdminRoutes } from "./admin-routes.js";
import { FakeAgentPrincipalRepository } from "./fake-repository.js";

function appFor(repo: FakeAgentPrincipalRepository) {
  const app = new Hono();
  app.onError(createErrorHandler(createLogger("test")));
  app.use("*", requestIdMiddleware);
  app.route("/", createAgentPrincipalAdminRoutes(repo));
  return app;
}

const body = {
  client_id: "personal-jacky",
  kind: "external-agent",
  name: "grok-bot",
  bound_api_key_id: "key-grok",
  scopes: ["notes:read", "notes:write", "tickets:read"],
  mandate_ids: [],
};

describe("agent principal admin routes", () => {
  it("creates, lists, gets, and rebinds a principal", async () => {
    const repo = new FakeAgentPrincipalRepository();
    const app = appFor(repo);
    const created = await app.request("http://localhost/agent-principals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(created.status).toBe(201);
    const row = (await created.json()) as { id: string; bound_api_key_id: string };
    expect(row.bound_api_key_id).toBe("key-grok");

    const listed = await app.request(
      "http://localhost/agent-principals?client_id=personal-jacky",
    );
    expect(listed.status).toBe(200);
    const list = (await listed.json()) as { principals: { id: string }[] };
    expect(list.principals.map((item) => item.id)).toEqual([row.id]);

    const patched = await app.request(`http://localhost/agent-principals/${row.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "personal-jacky",
        bound_api_key_id: "key-grok-2",
        status: "suspended",
      }),
    });
    expect(patched.status).toBe(200);
    const next = (await patched.json()) as {
      bound_api_key_id: string;
      status: string;
    };
    expect(next.bound_api_key_id).toBe("key-grok-2");
    expect(next.status).toBe("suspended");
  });

  it("applies least-privilege defaults for external-agent without scopes", async () => {
    const repo = new FakeAgentPrincipalRepository();
    const app = appFor(repo);
    const created = await app.request("http://localhost/agent-principals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: "personal-jacky",
        kind: "external-agent",
        name: "grok-bot",
        bound_api_key_id: "key-grok-default",
        mandate_ids: [],
      }),
    });
    expect(created.status).toBe(201);
    const row = (await created.json()) as { scopes: string[] };
    expect(row.scopes).toEqual([
      "tickets:read",
      "tickets:claim",
      "notes:read",
      "sessions:use",
    ]);
    expect(row.scopes).not.toContain("github:read");
  });

  it("rejects a second principal bound to the same key", async () => {
    const app = appFor(new FakeAgentPrincipalRepository());
    await app.request("http://localhost/agent-principals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const again = await app.request("http://localhost/agent-principals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(again.status).toBe(409);
  });

  it("lists shadow audit rows for a client", async () => {
    const repo = new FakeAgentPrincipalRepository();
    const app = appFor(repo);
    const created = await app.request("http://localhost/agent-principals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const row = (await created.json()) as { id: string };
    await repo.appendAudit({
      client_id: "personal-jacky",
      principal_id: row.id,
      surface: "mcp",
      operation: "github_get_file",
      decision: "would-deny",
      reason_code: "missing_scope",
    });
    const audit = await app.request(
      `http://localhost/agent-audit?client_id=personal-jacky&principal_id=${row.id}`,
    );
    expect(audit.status).toBe(200);
    const payload = (await audit.json()) as {
      events: { operation: string; decision: string; reason_code: string }[];
    };
    expect(payload.events).toEqual([
      expect.objectContaining({
        operation: "github_get_file",
        decision: "would-deny",
        reason_code: "missing_scope",
      }),
    ]);
  });
});
