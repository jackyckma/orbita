import { describe, expect, it } from "vitest";
import { oauthTokenIdentityApiKeyId } from "./token-identity.js";

describe("oauthTokenIdentityApiKeyId", () => {
  const rowId = "22222222-2222-4222-8222-222222222222";

  it("uses the consent-bound API key when present", () => {
    expect(oauthTokenIdentityApiKeyId("real-key-id", rowId)).toBe("real-key-id");
  });

  it("uses a stable per-grant id when consent did not bind a key", () => {
    const first = oauthTokenIdentityApiKeyId(null, rowId);
    const second = oauthTokenIdentityApiKeyId(undefined, rowId);
    expect(first).toBe(`oauth-grant:${rowId}`);
    expect(second).toBe(first);
  });
});