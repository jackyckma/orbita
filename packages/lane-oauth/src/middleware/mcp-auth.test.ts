import { describe, expect, it, vi, afterEach } from "vitest";
import { Hono } from "hono";
import {
  createErrorHandler,
  createLogger,
  keySuspended,
  requestIdMiddleware,
} from "@orbita/platform";
import * as authModule from "@orbita/auth";
import type { OAuthRuntimeConfig } from "../config.js";
import { signAccessToken } from "../jwt.js";
import { createMcpAuthMiddleware } from "./mcp-auth.js";

const oauthConfig: OAuthRuntimeConfig = {
  issuer: "https://api.example",
  signingSecret: "test-secret",
  mcpResource: "https://api.example/mcp",
  prmUrl: "https://api.example/.well-known/oauth-protected-resource",
  asMetadataUrl: "https://api.example/.well-known/oauth-authorization-server",
  defaultOrbitaClientId: "default-client",
  scopes: ["sessions:use"],
};

function mcpApp() {
  const app = new Hono();
  const logger = createLogger("test");
  app.onError(createErrorHandler(logger));
  app.use("*", requestIdMiddleware);
  app.use("*", createMcpAuthMiddleware({ db: {} } as never, oauthConfig));
  app.get("/mcp", (c) => {
    const auth = c.get("auth") as {
      apiKey: { id: string; keyPrefix: string; label: string | null };
    };
    return c.json({
      id: auth.apiKey.id,
      key_prefix: auth.apiKey.keyPrefix,
      label: auth.apiKey.label,
    });
  });
  return app;
}

describe("createMcpAuthMiddleware", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 401 with resource_metadata when no credentials are sent", async () => {
    const res = await mcpApp().request("http://localhost/mcp");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe(
      'Bearer realm="orbita", resource_metadata="https://api.example/.well-known/oauth-protected-resource", scope="sessions:use"',
    );
  });

  it("rejects suspended API keys with key_suspended", async () => {
    vi.spyOn(authModule, "resolveApiKeyBearerToken").mockRejectedValue(
      keySuspended(),
    );
    const res = await mcpApp().request("http://localhost/mcp", {
      headers: {
        Authorization: "Bearer orb_secret",
        "x-orbita-client-id": "client-a",
      },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("key_suspended");
  });

  it("keeps legacy tokens without api_key_id on the oauth placeholder", async () => {
    const spy = vi.spyOn(authModule, "resolveApiKeyById");
    const token = signAccessToken(
      {
        iss: oauthConfig.issuer,
        aud: oauthConfig.mcpResource,
        sub: "client-a",
        scope: "sessions:use",
        client_id: "oauth-app",
      },
      oauthConfig.signingSecret,
    );
    const res = await mcpApp().request("http://localhost/mcp", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: "oauth",
      key_prefix: "oauth",
      label: null,
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("uses the per-grant api key id without resolving api_keys", async () => {
    const spy = vi.spyOn(authModule, "resolveApiKeyById");
    const grantId = "oauth-grant:11111111-1111-4111-8111-111111111111";
    const token = signAccessToken(
      {
        iss: oauthConfig.issuer,
        aud: oauthConfig.mcpResource,
        sub: "client-a",
        scope: "sessions:use",
        client_id: "oauth-app",
        api_key_id: grantId,
      },
      oauthConfig.signingSecret,
    );
    const res = await mcpApp().request("http://localhost/mcp", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: grantId,
      key_prefix: "oauth-grant",
      label: null,
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("resolves the bound API key id, prefix, and label", async () => {
    vi.spyOn(authModule, "resolveApiKeyById").mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      keyPrefix: "orb_live1234",
      keyHash: "hash",
      allowedClientIds: ["client-a"],
      scopes: ["sessions:use", "sessions:create"],
      label: "grok-bot",
      purpose: null,
      rateLimitPerMinute: null,
      expiresAt: null,
      suspendedAt: null,
      revokedAt: null,
      createdAt: new Date(),
    });
    const token = signAccessToken(
      {
        iss: oauthConfig.issuer,
        aud: oauthConfig.mcpResource,
        sub: "client-a",
        scope: "sessions:use",
        client_id: "oauth-app",
        api_key_id: "11111111-1111-4111-8111-111111111111",
      },
      oauthConfig.signingSecret,
    );
    const res = await mcpApp().request("http://localhost/mcp", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      key_prefix: "orb_live1234",
      label: "grok-bot",
    });
  });

  it("rejects a suspended key bound to an OAuth token", async () => {
    vi.spyOn(authModule, "resolveApiKeyById").mockRejectedValue(keySuspended());
    const token = signAccessToken(
      {
        iss: oauthConfig.issuer,
        aud: oauthConfig.mcpResource,
        sub: "client-a",
        scope: "sessions:use",
        client_id: "oauth-app",
        api_key_id: "11111111-1111-4111-8111-111111111111",
      },
      oauthConfig.signingSecret,
    );
    const res = await mcpApp().request("http://localhost/mcp", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("key_suspended");
  });
});
