import { Hono } from "hono";
import type { OAuthRuntimeConfig } from "../config.js";
import { protectedResourceMetadataPath } from "../resource.js";

function protectedResourceDocument(config: OAuthRuntimeConfig) {
  return {
    resource: config.mcpResource,
    authorization_servers: [config.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: config.scopes,
  };
}

export function createOAuthMetadataRoutes(config: OAuthRuntimeConfig): Hono {
  const app = new Hono();
  const document = () => protectedResourceDocument(config);
  const headers = { "Access-Control-Allow-Origin": "*" };

  app.get("/.well-known/oauth-protected-resource", (c) =>
    c.json(document(), 200, headers),
  );

  // RFC 9728: resource https://host/v1/mcp is also published at
  // /.well-known/oauth-protected-resource/v1/mcp
  const suffixed = protectedResourceMetadataPath(config.mcpResource);
  if (suffixed !== "/.well-known/oauth-protected-resource") {
    app.get(suffixed, (c) => c.json(document(), 200, headers));
  }

  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json(
      {
        issuer: config.issuer,
        authorization_endpoint: `${config.issuer}/oauth/authorize`,
        token_endpoint: `${config.issuer}/oauth/token`,
        registration_endpoint: `${config.issuer}/oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: config.scopes,
      },
      200,
      {
        "Access-Control-Allow-Origin": "*",
      },
    ),
  );

  return app;
}
