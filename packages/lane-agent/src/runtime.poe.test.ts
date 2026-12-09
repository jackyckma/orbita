import type { AgentProfileSnapshot } from "@orbita/profiles";
import type { SessionRow } from "@orbita/sessions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentTurnRunner } from "./runtime.js";

const poeChatCompletion = vi.hoisted(() => vi.fn());
const anthropicCreate = vi.hoisted(() => vi.fn());

vi.mock("openai", () => ({
  default: class OpenAI {
    chat = { completions: { create: poeChatCompletion } };
    constructor() {}
  },
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class Anthropic {
    messages = { create: anthropicCreate };
    constructor() {}
  },
}));

function chatSession(snapshot: AgentProfileSnapshot): SessionRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    clientId: "personal-jacky",
    agentProfileId: "orbita-chat",
    profileSnapshot: snapshot,
    status: "active",
    tokenCountEstimate: 1,
    contextSummary: null,
    createdAt: new Date("2026-12-08T00:00:00.000Z"),
    updatedAt: new Date("2026-12-08T00:00:00.000Z"),
    endedAt: null,
  };
}

const pingTool = {
  name: "chat_test_ping",
  description: "test ping",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  execute: async () => ({ pong: true }),
};

describe("Poe chat provider", () => {
  afterEach(() => {
    poeChatCompletion.mockReset();
    anthropicCreate.mockReset();
  });

  it("runs a mocked Poe tool-call round trip", async () => {
    poeChatCompletion
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              role: "assistant",
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "chat_test_ping", arguments: "{}" },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      })
      .mockResolvedValueOnce({
        choices: [{ message: { role: "assistant", content: "Poe 回覆" } }],
        usage: { prompt_tokens: 30, completion_tokens: 6 },
      });

    const runner = createAgentTurnRunner(
      {
        POE_API_KEY: "test-poe",
        POE_BASE_URL: "https://api.poe.com/v1",
        ORBITA_CHAT_POE_MODEL: "Claude-Sonnet-5.5",
        ANTHROPIC_MODEL: "claude-sonnet-4-6",
        MINIMAX_MODEL: "MiniMax-M3",
        MINIMAX_BASE_URL: "https://api.minimax.io/v1",
      },
      { extraTools: [pingTool] },
    );

    const result = await runner({
      session: chatSession({
        id: "orbita-chat",
        description: "chat",
        model: { provider: "poe", model: "Claude-Sonnet-5.5" },
        fallback_model: { provider: "anthropic", model: "claude-sonnet-4-6" },
        system_prompt: "你是助理",
        skills: [],
        allowed_tools: ["chat_test_ping"],
        skill_contents: {},
        bound_at: "2026-12-08T00:00:00.000Z",
      }),
      history: [],
      memoryContext: undefined,
      userInput: { type: "text", text: "hi" },
    });

    expect(result.assistantText).toBe("Poe 回覆");
    expect(result.execution_meta.provider).toBe("poe");
    expect(result.execution_meta.failover_occurred).toBe(false);
    expect(result.execution_meta.billed_input_tokens).toBe(42);
    expect(poeChatCompletion).toHaveBeenCalledTimes(2);
    expect(anthropicCreate).not.toHaveBeenCalled();
  });

  it("failovers from Poe to Anthropic with failover_occurred", async () => {
    poeChatCompletion.mockRejectedValueOnce(new Error("Poe HTTP 503"));
    anthropicCreate.mockResolvedValueOnce({
      content: [{ type: "text", text: "Anthropic 備援" }],
      usage: { input_tokens: 9, output_tokens: 3 },
    });

    const runner = createAgentTurnRunner(
      {
        POE_API_KEY: "test-poe",
        POE_BASE_URL: "https://api.poe.com/v1",
        ORBITA_CHAT_POE_MODEL: "Claude-Sonnet-5.5",
        ANTHROPIC_API_KEY: "anthropic-test",
        ANTHROPIC_MODEL: "claude-sonnet-4-6",
        MINIMAX_MODEL: "MiniMax-M3",
        MINIMAX_BASE_URL: "https://api.minimax.io/v1",
      },
      { extraTools: [pingTool] },
    );

    const result = await runner({
      session: chatSession({
        id: "orbita-chat",
        description: "chat",
        model: { provider: "poe", model: "Claude-Sonnet-5.5" },
        fallback_model: { provider: "anthropic", model: "claude-sonnet-4-6" },
        failover_chain: [{ provider: "minimax", model: "MiniMax-M3" }],
        system_prompt: "你是助理",
        skills: [],
        allowed_tools: [],
        skill_contents: {},
        bound_at: "2026-12-08T00:00:00.000Z",
      }),
      history: [],
      memoryContext: undefined,
      userInput: { type: "text", text: "hi" },
    });

    expect(result.assistantText).toBe("Anthropic 備援");
    expect(result.execution_meta.provider).toBe("anthropic");
    expect(result.execution_meta.failover_occurred).toBe(true);
    expect(poeChatCompletion).toHaveBeenCalledTimes(1);
    expect(anthropicCreate).toHaveBeenCalledTimes(1);
  });
});