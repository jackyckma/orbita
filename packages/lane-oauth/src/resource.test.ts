import { describe, expect, it } from "vitest";
import {
  OAuthFlowError,
  assertResourceIndicator,
  protectedResourceMetadataPath,
} from "./resource.js";

const MCP = "https://api.get-orbita.com/v1/mcp";

describe("assertResourceIndicator", () => {
  it("accepts a missing resource and the canonical MCP resource", () => {
    expect(() => assertResourceIndicator(undefined, MCP)).not.toThrow();
    expect(() => assertResourceIndicator("", MCP)).not.toThrow();
    expect(() => assertResourceIndicator(MCP, MCP)).not.toThrow();
    expect(() => assertResourceIndicator(`${MCP}/`, MCP)).not.toThrow();
    expect(() => assertResourceIndicator([MCP], MCP)).not.toThrow();
  });

  it("rejects a resource that is not this MCP server", () => {
    expect(() => assertResourceIndicator("https://evil.example/mcp", MCP)).toThrow(
      OAuthFlowError,
    );
    try {
      assertResourceIndicator(["https://api.get-orbita.com/v1/other"], MCP);
    } catch (error) {
      expect(error).toBeInstanceOf(OAuthFlowError);
      expect((error as OAuthFlowError).error).toBe("invalid_target");
      expect((error as OAuthFlowError).status).toBe(400);
    }
  });
});

describe("protectedResourceMetadataPath", () => {
  it("inserts the well-known suffix before /v1/mcp", () => {
    expect(protectedResourceMetadataPath(MCP)).toBe(
      "/.well-known/oauth-protected-resource/v1/mcp",
    );
  });
});
