import type { SessionRow } from "@orbita/sessions";
import { describe, expect, it } from "vitest";
import { estimateCostEur } from "./budget.js";
import { attachChatUsage, chatEmptyAnswer, CHAT_MAX_TOOL_STEPS } from "./turn.js";

function session(): SessionRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    clientId: "personal-jacky",
    agentProfileId: "orbita-chat",
    profileSnapshot: {
      id: "orbita-chat",
      description: "chat",
      model: { provider: "anthropic", model: "claude-sonnet-4-6" },
      system_prompt: "你是助理",
      skills: [],
      allowed_tools: [],
      skill_contents: {},
      bound_at: "2026-12-08T00:00:00.000Z",
    },
    status: "active",
    tokenCountEstimate: 1,
    contextSummary: null,
    createdAt: new Date("2026-12-08T00:00:00.000Z"),
    updatedAt: new Date("2026-12-08T00:00:00.000Z"),
    endedAt: null,
  };
}

describe("chat turn usage", () => {
  it("caps tool steps and names the Traditional Chinese empty answer", () => {
    expect(CHAT_MAX_TOOL_STEPS).toBe(12);
    expect(chatEmptyAnswer(16)).toBe("已執行 16 個工具但未能完成回答，請再試或把問題縮窄");
  });

  it("prices the summed provider tokens instead of only the final answer", async () => {
    const runner = attachChatUsage(
      async () => ({
        assistantText: "短",
        output: { natural_language: "短" },
        execution_meta: {
          model_used: "claude-sonnet-4-6",
          provider: "anthropic",
          failover_occurred: false,
          billed_input_tokens: 50_000,
          billed_output_tokens: 8_000,
        },
      }),
      { info() {} },
    );
    const result = await runner({
      session: session(),
      history: [],
      userInput: { type: "text", text: "hi" },
    });
    expect(result.execution_meta.usage?.input_tokens_estimate).toBe(50_000);
    expect(result.execution_meta.usage?.output_tokens_estimate).toBe(8_000);
    expect(result.execution_meta.usage?.cost_eur_estimate).toBe(
      estimateCostEur("anthropic", 50_000, 8_000),
    );
  });
});
