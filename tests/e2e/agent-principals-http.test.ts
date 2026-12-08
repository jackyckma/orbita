import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authHeaders, createApiKeyWithId, e2eAdminToken, e2eBaseUrl } from "./helpers.js";

const runE2e = process.env.E2E_TIER_A === "1" && process.env.E2E_PRINCIPALS === "1";

async function mcpCall(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(`${e2eBaseUrl()}/v1/mcp`, {
    method: "POST",
    headers: {
      ...authHeaders(apiKey, "personal-jacky"),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  return { status: res.status, body: await res.text() };
}

describe.skipIf(!runE2e).sequential("agent principals HTTP (tier A)", () => {
  it("admin-binds a key, shadow-logs a denied tool, and marks external note authors", async () => {
    const bot = await createApiKeyWithId("personal-jacky");
    const founder = await createApiKeyWithId("personal-jacky");
    const admin = { "x-orbita-admin-token": e2eAdminToken(), "content-type": "application/json" };

    const created = await fetch(`${e2eBaseUrl()}/v1/admin/agent-principals`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        client_id: "personal-jacky",
        kind: "external-agent",
        name: "grok-bot",
        bound_api_key_id: bot.id,
        scopes: ["notes:read", "notes:write", "tickets:read", "tickets:write:research"],
        mandate_ids: [],
      }),
    });
    expect(created.status).toBe(201);
    const principal = (await created.json()) as { id: string; bound_api_key_id: string };
    expect(principal.bound_api_key_id).toBe(bot.id);

    const listed = await fetch(
      `${e2eBaseUrl()}/v1/admin/agent-principals?client_id=personal-jacky`,
      { headers: { "x-orbita-admin-token": e2eAdminToken() } },
    );
    expect(listed.status).toBe(200);
    const list = (await listed.json()) as { principals: { id: string }[] };
    expect(list.principals.some((row) => row.id === principal.id)).toBe(true);

    const who = await mcpCall(bot.key, "orbita_whoami", {});
    expect(who.status).toBe(200);
    expect(who.body).toContain(principal.id);
    expect(who.body).toContain("external-agent");

    const denied = await mcpCall(bot.key, "github_get_file", {
      repo: "jackyckma/orbita",
      path: "README.md",
    });
    expect(denied.status).toBe(200);
    expect(denied.body).not.toContain("scope_denied");

    const founderCall = await mcpCall(founder.key, "github_get_file", {
      repo: "jackyckma/orbita",
      path: "README.md",
    });
    expect(founderCall.status).toBe(200);

    const audit = await fetch(
      `${e2eBaseUrl()}/v1/admin/agent-audit?client_id=personal-jacky&principal_id=${principal.id}`,
      { headers: { "x-orbita-admin-token": e2eAdminToken() } },
    );
    expect(audit.status).toBe(200);
    const events = (await audit.json()) as {
      events: { operation: string; decision: string; reason_code: string }[];
    };
    expect(events.events.filter((event) => event.operation === "github_get_file")).toEqual([
      expect.objectContaining({ decision: "would-deny", reason_code: "missing_scope" }),
    ]);

    const noteId = randomUUID();
    const put = await fetch(`${e2eBaseUrl()}/v1/notes/${noteId}`, {
      method: "PUT",
      headers: { ...authHeaders(bot.key, "personal-jacky"), "content-type": "application/json" },
      body: JSON.stringify({ title: "from bot", body: "untrusted research note" }),
    });
    expect(put.status).toBe(200);
    const got = await fetch(`${e2eBaseUrl()}/v1/notes/${noteId}`, {
      headers: authHeaders(founder.key, "personal-jacky"),
    });
    expect(got.status).toBe(200);
    const note = (await got.json()) as { untrusted_author?: boolean; body: string };
    expect(note.untrusted_author).toBe(true);
    expect(note.body).toBe("untrusted research note");

    const founderNote = randomUUID();
    const putFounder = await fetch(`${e2eBaseUrl()}/v1/notes/${founderNote}`, {
      method: "PUT",
      headers: {
        ...authHeaders(founder.key, "personal-jacky"),
        "content-type": "application/json",
      },
      body: JSON.stringify({ body: "founder note" }),
    });
    expect(putFounder.status).toBe(200);
    const founderGot = await fetch(`${e2eBaseUrl()}/v1/notes/${founderNote}`, {
      headers: authHeaders(founder.key, "personal-jacky"),
    });
    const founderBody = (await founderGot.json()) as { untrusted_author?: boolean };
    expect(founderBody.untrusted_author).toBeUndefined();
  });
});
