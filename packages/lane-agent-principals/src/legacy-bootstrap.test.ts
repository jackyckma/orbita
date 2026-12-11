import { createLogger } from "@orbita/platform";
import { describe, expect, it } from "vitest";
import { ensureLegacyFullPrincipals } from "./legacy-bootstrap.js";
import { ALL_AGENT_SCOPES, EXTERNAL_AGENT_DEFAULT_SCOPES } from "./scopes.js";
import { FakeAgentPrincipalRepository } from "./fake-repository.js";

describe("ensureLegacyFullPrincipals", () => {
  it("creates legacy-full rows for unbound keys and is idempotent", async () => {
    const repo = new FakeAgentPrincipalRepository();
    const logger = createLogger("test");
    const bindings = [
      { api_key_id: "key-a", client_id: "tenant-a" },
      { api_key_id: "key-b", client_id: "tenant-b" },
    ];
    const first = await ensureLegacyFullPrincipals(repo, bindings, logger);
    expect(first.created).toBe(2);

    const principal = await repo.getPrincipalByApiKeyId("tenant-a", "key-a");
    expect(principal?.name).toBe("legacy-full");
    expect(principal?.scopes).toEqual([...ALL_AGENT_SCOPES]);

    const second = await ensureLegacyFullPrincipals(repo, bindings, logger);
    expect(second.created).toBe(0);
  });
});

describe("external-agent default scopes", () => {
  it("matches least-privilege baseline", () => {
    expect(EXTERNAL_AGENT_DEFAULT_SCOPES).not.toContain("github:read");
    expect(EXTERNAL_AGENT_DEFAULT_SCOPES).not.toContain("admin");
    expect(EXTERNAL_AGENT_DEFAULT_SCOPES).toContain("tickets:read");
  });
});