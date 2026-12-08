import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { e2eAdminToken, e2eBaseUrl } from "./helpers.js";

const runE2e = process.env.E2E_TIER_A === "1" && process.env.DATABASE_URL;
const databaseUrl = process.env.DATABASE_URL ?? "";

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function mcpText(accessToken: string): Promise<{ status: number; text: string; code?: string }> {
  const res = await fetch(`${e2eBaseUrl()}/v1/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "orbita_whoami", arguments: {} },
    }),
  });
  const raw = await res.text();
  if (!res.ok) {
    let code: string | undefined;
    try {
      code = (JSON.parse(raw) as { error?: { code?: string } }).error?.code;
    } catch {
      code = undefined;
    }
    return { status: res.status, text: raw, code };
  }
  const jsonText = raw.includes("data:")
    ? raw
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .at(-1)
    : raw;
  const message = JSON.parse(jsonText ?? raw) as {
    result?: { content?: { text?: string }[] };
  };
  return {
    status: res.status,
    text: message.result?.content?.[0]?.text ?? raw,
  };
}

describe.skipIf(!runE2e).sequential("oauth bound API key (tier A)", () => {
  const sql = postgres(databaseUrl, { max: 1 });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("has the additive identity columns", async () => {
    const rows = await sql<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE (table_name = 'oauth_authorization_codes' AND column_name = 'api_key_id')
         OR (table_name = 'oauth_refresh_tokens' AND column_name = 'api_key_id')
         OR (table_name = 'notes' AND column_name = 'author_api_key_id')
      ORDER BY table_name, column_name
    `;
    expect(rows).toEqual([
      { table_name: "notes", column_name: "author_api_key_id" },
      { table_name: "oauth_authorization_codes", column_name: "api_key_id" },
      { table_name: "oauth_refresh_tokens", column_name: "api_key_id" },
    ]);
  });

  it("does not mount principal admin routes while the flag is off", async () => {
    const res = await fetch(
      `${e2eBaseUrl()}/v1/admin/agent-principals?client_id=personal-jacky`,
      { headers: { "x-orbita-admin-token": e2eAdminToken() } },
    );
    // Unregistered /v1/admin paths fall through to caller auth, which has no bearer.
    expect(res.status).toBe(401);
    const body = (await res.json()) as { principals?: unknown };
    expect(body.principals).toBeUndefined();
  });

  it("whoami reports the consent key, and a suspended key rejects the token", async () => {
    const created = await fetch(`${e2eBaseUrl()}/v1/admin/api-keys`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-orbita-admin-token": e2eAdminToken(),
      },
      body: JSON.stringify({
        allowed_client_ids: ["personal-jacky"],
        label: "e2e-oauth-bound",
      }),
    });
    expect(created.status).toBe(201);
    const key = (await created.json()) as { id: string; key: string; key_prefix: string };

    const registered = await fetch(`${e2eBaseUrl()}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "e2e",
        redirect_uris: ["https://example.com/cb"],
      }),
    });
    expect(registered.status).toBe(201);
    const client = (await registered.json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const form = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: "https://example.com/cb",
      scope: "sessions:use",
      code_challenge: challenge,
      code_challenge_method: "S256",
      api_key: key.key,
      orbita_client_id: "personal-jacky",
    });
    const approved = await fetch(`${e2eBaseUrl()}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      redirect: "manual",
    });
    expect(approved.status).toBe(302);
    const location = approved.headers.get("location");
    const code = new URL(location ?? "https://example.com/cb").searchParams.get("code");
    expect(code).toBeTruthy();

    const tokenRes = await fetch(`${e2eBaseUrl()}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://example.com/cb",
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    const who = await mcpText(tokens.access_token);
    expect(who.status).toBe(200);
    const identity = JSON.parse(who.text) as {
      key_prefix: string;
      key_label: string | null;
    };
    expect(identity.key_prefix).toBe(key.key_prefix);
    expect(identity.key_label).toBe("e2e-oauth-bound");
    expect(identity.key_prefix).not.toBe("oauth");

    const refreshed = await fetch(`${e2eBaseUrl()}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string };
    const whoAgain = await mcpText(next.access_token);
    expect(whoAgain.status).toBe(200);
    expect(JSON.parse(whoAgain.text).key_prefix).toBe(key.key_prefix);

    const suspended = await fetch(`${e2eBaseUrl()}/v1/admin/api-keys/${key.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-orbita-admin-token": e2eAdminToken(),
      },
      body: JSON.stringify({ suspended: true }),
    });
    expect(suspended.status).toBe(200);
    const rejected = await mcpText(next.access_token);
    expect(rejected.status).toBe(401);
    expect(rejected.code).toBe("key_suspended");
  });
});
