import { describe, expect, it } from "vitest";
import { externalAgentAuthorKeyIds, isAgentScope } from "./scopes.js";

describe("agent scope vocabulary", () => {
  it("accepts literals and function write scopes", () => {
    expect(isAgentScope("notes:write")).toBe(true);
    expect(isAgentScope("dispatch:cursor")).toBe(true);
    expect(isAgentScope("tickets:write:research")).toBe(true);
    expect(isAgentScope("tickets:write:finance")).toBe(false);
    expect(isAgentScope("admin:keys")).toBe(false);
  });

  it("collects external-agent author keys only", () => {
    const ids = externalAgentAuthorKeyIds([
      { kind: "external-agent", bound_api_key_id: "bot" },
      { kind: "human", bound_api_key_id: "founder" },
    ]);
    expect([...ids]).toEqual(["bot"]);
  });
});
