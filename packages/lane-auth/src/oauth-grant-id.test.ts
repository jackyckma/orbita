import { describe, expect, it } from "vitest";
import {
  formatOAuthGrantApiKeyId,
  isLegacyOAuthPlaceholderApiKeyId,
  isOAuthGrantApiKeyId,
  isPrivilegedTicketKeyId,
} from "./oauth-grant-id.js";

describe("oauth grant api key id", () => {
  it("formats a stable per-grant principal_id binding key", () => {
    const grantRowId = "11111111-1111-4111-8111-111111111111";
    const principal_id = formatOAuthGrantApiKeyId(grantRowId);
    expect(principal_id).toBe(
      "oauth-grant:11111111-1111-4111-8111-111111111111",
    );
    expect(isOAuthGrantApiKeyId(principal_id)).toBe(true);
  });

  it("never treats the legacy oauth placeholder as privileged", () => {
    expect(isLegacyOAuthPlaceholderApiKeyId("oauth")).toBe(true);
    expect(isPrivilegedTicketKeyId("oauth")).toBe(false);
    expect(
      isPrivilegedTicketKeyId(
        "oauth-grant:11111111-1111-4111-8111-111111111111",
      ),
    ).toBe(true);
  });
});