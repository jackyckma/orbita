import type { MessageRow, SessionRow } from "@orbita/sessions";
import { beforeEach, describe, expect, it, vi } from "vitest";

const anthropicCreate = vi.hoisted(() => vi.fn());
const minimaxCreate = vi.hoisted(() => vi.fn());

vi.mock("@anthropic-ai/sdk", () => ({
  default: class Anthropic {
    messages = { create: anthropicCreate };
  },
}));

vi.mock("openai", () => ({
  default: class OpenAI {
    chat = { completions: { create: minimaxCreate } };
  },
}));

import { createAgentTurnRunner } from "./runtime.js";

const env = {
  ANTHROPIC_API_KEY: "test-anthropic",
  ANTHROPIC_MODEL: "claude-sonnet-4-6",
  MINIMAX_API_KEY: "test-minimax",
  MINIMAX_MODEL: "MiniMax-M3",
  MINIMAX_BASE_URL: "https://api.minimax.io/v1",
};

function session(provider: "anthropic" | "minimax"): SessionRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    clientId: "personal-jacky",
    agentProfileId: "orbita-chat",
    profileSnapshot: {
      id: "orbita-chat",
      description: "chat",
      model: { provider, model: provider === "anthropic" ? "claude-sonnet-4-6" : "MiniMax-M3" },
      fallback_model: {
        provider: provider === "anthropic" ? "minimax" : "anthropic",
        model: provider === "anthropic" ? "MiniMax-M3" : "claude-sonnet-4-6",
      },
      system_prompt: "你是助理",
      skills: [],
      allowed_tools: ["memory_get"],
      skill_contents: {},
      bound_at: "2026-12-11T00:00:00.000Z",
    },
    status: "active",
    tokenCountEstimate: 1,
    contextSummary: null,
    createdAt: new Date("2026-12-11T00:00:00.000Z"),
    updatedAt: new Date("2026-12-11T00:00:00.000Z"),
    endedAt: null,
  };
}

function history(): MessageRow[] {
  return [
    {
      id: "22222222-2222-4222-8222-222222222222",
      sessionId: "11111111-1111-4111-8111-111111111111",
      sequence: 1,
      role: "user",
      input: { type: "text", text: "請用三句話講今日重點" },
      output: null,
      executionMeta: null,
      createdAt: new Date("2026-12-11T00:00:00.000Z"),
    },
  ];
}

const memoryTool = {
  name: "memory_get",
  description: "read",
  parameters: { type: "object", properties: {} },
  execute: async () => ({ content: "brief" }),
};

describe("provider tool loop closing call", () => {
  beforeEach(() => {
    anthropicCreate.mockReset();
    minimaxCreate.mockReset();
  });

  it("stops Anthropic tool calls at the step cap and returns the tools-off answer", async () => {
    anthropicCreate.mockImplementation(async (body: { tools?: unknown; system?: string }) => {
      if (!body.tools) {
        expect(body.system).toContain("工具已停用");
        return {
          content: [{ type: "text", text: "今日三點。" }],
          usage: { input_tokens: 8, output_tokens: 4 },
        };
      }
      return {
        content: [
          {
            type: "tool_use",
            id: `tool-${anthropicCreate.mock.calls.length}`,
            name: "memory_get",
            input: { key: "hub/start-here" },
          },
        ],
        usage: { input_tokens: 3, output_tokens: 2 },
      };
    });

    const runner = createAgentTurnRunner(env, {
      extraTools: [memoryTool],
      toolLoop: {
        maxIterations: 8,
        maxSteps: 2,
        emptyAnswer: (n) => `已執行 ${n} 個工具但未能完成回答，請再試或把問題縮窄`,
      },
    });
    const result = await runner({
      session: session("anthropic"),
      history: history(),
      userInput: { type: "text", text: "請用三句話講今日重點" },
      memoryContext: "",
    });

    expect(anthropicCreate).toHaveBeenCalledTimes(3);
    expect(result.assistantText).toBe("今日三點。");
    expect(result.execution_meta.tool_calls_made).toBe(2);
    expect(result.execution_meta.failover_occurred).toBe(false);
    expect(result.output.natural_language).toBe("今日三點。");
  });

  it("returns the Chinese fallback when the Anthropic closing call is empty", async () => {
    anthropicCreate.mockImplementation(async (body: { tools?: unknown }) => {
      if (!body.tools) {
        return {
          content: [{ type: "text", text: "" }],
          usage: { input_tokens: 2, output_tokens: 1 },
        };
      }
      return {
        content: [
          { type: "tool_use", id: "t1", name: "memory_get", input: { key: "hub/latest-brief" } },
        ],
        usage: { input_tokens: 2, output_tokens: 1 },
      };
    });
    const runner = createAgentTurnRunner(env, {
      extraTools: [memoryTool],
      toolLoop: {
        maxSteps: 1,
        maxIterations: 4,
        emptyAnswer: (n) => `已執行 ${n} 個工具但未能完成回答，請再試或把問題縮窄`,
      },
    });
    const result = await runner({
      session: session("anthropic"),
      history: history(),
      userInput: { type: "text", text: "今日重點" },
      memoryContext: "",
    });
    expect(result.assistantText).toBe("已執行 1 個工具但未能完成回答，請再試或把問題縮窄");
  });

  it("stops MiniMax tool calls and omits tools on the closing call", async () => {
    minimaxCreate.mockImplementation(async (body: { tools?: unknown }) => {
      if (!body.tools) {
        return {
          choices: [{ message: { role: "assistant", content: "備援也回答了。" } }],
          usage: { prompt_tokens: 6, completion_tokens: 3 },
        };
      }
      return {
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "memory_get", arguments: "{\"key\":\"hub/start-here\"}" },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      };
    });
    const runner = createAgentTurnRunner(env, {
      extraTools: [memoryTool],
      toolLoop: { maxSteps: 1, maxIterations: 4 },
    });
    const result = await runner({
      session: session("minimax"),
      history: history(),
      userInput: { type: "text", text: "今日重點" },
      memoryContext: "",
    });
    expect(minimaxCreate).toHaveBeenCalledTimes(2);
    const closing = minimaxCreate.mock.calls[1]?.[0] as { tools?: unknown; messages?: Array<{ content?: string }> };
    expect(closing.tools).toBeUndefined();
    expect(closing.messages?.some((message) => String(message.content).includes("工具已停用"))).toBe(true);
    expect(result.assistantText).toBe("備援也回答了。");
    expect(result.execution_meta.tool_calls_made).toBe(1);
  });
});
