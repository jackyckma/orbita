import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { OAuthRuntimeConfig } from "../config.js";
import { createOAuthMetadataRoutes } from "./metadata.js";
import { createOAuthRoutes } from "./oauth.js";

const config: OAuthRuntimeConfig = {
  issuer: "https://api.get-orbita.com",
  mcpResource: "https://api.get-orbita.com/v1/mcp",
  prmUrl: "https://api.get-orbita.com/.well-known/oauth-protected-resource",
  asMetadataUrl:
    "https://api.get-orbita.com/.well-known/oauth-authorization-server",
  defaultOrbitaClientId: "personal-jacky",
  signingSecret: "test-secret-key-32chars-min!!!!",
  scopes: ["sessions:use"],
};

describe("OAuth metadata", () => {
  const app = new Hono().route("/", createOAuthMetadataRoutes(config));

  it("serves RFC 9728 metadata at the root and the /v1/mcp path suffix", async () => {
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/v1/mcp",
    ]) {
      const res = await app.request(`https://api.get-orbita.com${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toEqual({
        resource: config.mcpResource,
        authorization_servers: [config.issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: ["sessions:use"],
      });
    }
  });

  it("serves RFC 8414 metadata with PKCE S256, DCR, and refresh", async () => {
    const res = await app.request(
      "https://api.get-orbita.com/.well-known/oauth-authorization-server",
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.issuer).toBe(config.issuer);
    expect(body.authorization_endpoint).toBe(`${config.issuer}/oauth/authorize`);
    expect(body.token_endpoint).toBe(`${config.issuer}/oauth/token`);
    expect(body.registration_endpoint).toBe(`${config.issuer}/oauth/register`);
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.grant_types_supported).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(body.response_types_supported).toEqual(["code"]);
  });
});

describe("OAuth resource indicator", () => {
  const app = new Hono().route(
    "/",
    createOAuthRoutes({
      oauthDb: {} as never,
      authDb: {} as never,
      config,
    }),
  );

  it("rejects a token request whose resource is not the MCP server", async () => {
    const res = await app.request("https://api.get-orbita.com/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: "code",
        redirect_uri: "https://gemini.google.com/cb",
        client_id: "client",
        code_verifier: "verifier",
        resource: "https://evil.example/mcp",
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_target" });
  });

  it("rejects an authorize request whose resource is not the MCP server", async () => {
    const res = await app.request(
      "https://api.get-orbita.com/oauth/authorize?response_type=code&client_id=client&redirect_uri=https%3A%2F%2Fgemini.google.com%2Fcb&code_challenge=abc&code_challenge_method=S256&resource=https%3A%2F%2Fevil.example%2Fmcp",
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("resource indicator does not match");
  });
});
