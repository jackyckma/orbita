import { describe, expect, it } from "vitest";
import {
  addBilledTokens,
  createCapabilitiesResponse,
  emptyBilledTokens,
  estimateCallTokens,
} from "./runtime.js";

describe("agent", () => {
  it("exposes capabilities with auth metadata", () => {
    const caps = createCapabilitiesResponse("http://127.0.0.1:3000");
    expect(caps.input_modes).toContain("text");
    expect(caps.auth?.caller?.type).toBe("api_key");
    expect(caps.auth?.admin?.device_flow?.start).toBe("POST /v1/auth/device");
  });

  it("sums tokens from every model call in a tool loop", () => {
    const total = emptyBilledTokens();
    addBilledTokens(total, { input_tokens: 100, output_tokens: 20 });
    addBilledTokens(total, { input_tokens: 450, output_tokens: 40 });
    expect(total).toEqual({ input_tokens: 550, output_tokens: 60 });
  });

  it("counts tool args and tool results on the next model call", () => {
    const before = estimateCallTokens("sys", [{ role: "user", content: "hi" }], "ok");
    const after = estimateCallTokens(
      "sys",
      [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          tool_calls: [{ function: { name: "memory_get", arguments: "{\"key\":\"hub/start-here\"}" } }],
        },
        { role: "tool", content: "{\"content\":\"briefing that is long enough to add tokens\"}" },
      ],
      "done",
    );
    expect(after.input_tokens).toBeGreaterThan(before.input_tokens);
  });

  it("estimates a call when the provider omits usage", () => {
    const total = emptyBilledTokens();
    addBilledTokens(total, undefined, { input_tokens: 80, output_tokens: 12 });
    addBilledTokens(total, { input_tokens: 10, output_tokens: null }, { input_tokens: 1, output_tokens: 1 });
    expect(total).toEqual({ input_tokens: 90, output_tokens: 12 });
  });
});
