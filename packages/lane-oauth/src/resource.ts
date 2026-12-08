/** OAuth error that must keep its protocol `error` code (not an Orbita API code). */
export class OAuthFlowError extends Error {
  constructor(
    readonly error: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "OAuthFlowError";
  }
}

function canonicalResource(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

/**
 * RFC 8707 resource indicator. Absent means "this server's only resource".
 * Any other absolute URI is invalid_target. A trailing slash still matches.
 */
export function assertResourceIndicator(
  resource: unknown,
  mcpResource: string,
): void {
  if (resource == null || resource === "") return;

  const values = Array.isArray(resource) ? resource : [resource];
  if (values.length === 0) return;

  const expected = canonicalResource(mcpResource);
  for (const value of values) {
    if (typeof value !== "string" || canonicalResource(value) !== expected) {
      throw new OAuthFlowError(
        "invalid_target",
        "resource indicator does not match this MCP server",
      );
    }
  }
}

/** RFC 9728 path-inserted metadata URL for a resource that has a path. */
export function protectedResourceMetadataPath(mcpResource: string): string {
  const path = new URL(mcpResource).pathname.replace(/\/+$/, "");
  return `/.well-known/oauth-protected-resource${path}`;
}
