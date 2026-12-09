import { HUB_CHAT_TOOL_NAMES } from "@orbita/mcp";
import { describe, expect, it } from "vitest";
import {
  CHAT_ALLOWED_TOOLS,
  buildChatSystemPrompt,
  resolveChatModelPair,
} from "./profile.js";

describe("Orbita Chat model and tools", () => {
  it("gives the model the hub tools plus web_search", () => {
    expect(CHAT_ALLOWED_TOOLS).toEqual([...HUB_CHAT_TOOL_NAMES, "web_search"]);
  });

  it("tells the model to keep portfolio_brief compact unless drilling in", () => {
    const prompt = buildChatSystemPrompt("已儲存的開場");
    expect(prompt).toContain("detail=compact");
    expect(prompt).toContain("detail=full");
    expect(prompt).toContain("project_list");
    expect(prompt).toContain("project_get");
    expect(prompt).toContain("ticket_list");
    expect(prompt).toContain("executor_list");
    expect(prompt).toContain("已儲存的開場");
  });

  it("uses Anthropic first unless ORBITA_CHAT_PROVIDER=minimax", () => {
    const env = {
      ANTHROPIC_MODEL: "claude-sonnet-4-6",
      MINIMAX_MODEL: "MiniMax-M3",
      ORBITA_CHAT_POE_MODEL: "Claude-Sonnet-5.5",
    };
    expect(resolveChatModelPair(env, undefined).primary.provider).toBe("anthropic");
    expect(resolveChatModelPair(env, "minimax").primary.provider).toBe("minimax");
    expect(resolveChatModelPair(env, "minimax").fallback.provider).toBe("anthropic");
  });

  it("uses Poe first with anthropic then minimax when ORBITA_CHAT_PROVIDER=poe", () => {
    const env = {
      ANTHROPIC_MODEL: "claude-sonnet-4-6",
      MINIMAX_MODEL: "MiniMax-M3",
      ORBITA_CHAT_POE_MODEL: "Claude-Sonnet-5.5",
    };
    const chain = resolveChatModelPair(env, "poe");
    expect(chain.primary).toEqual({ provider: "poe", model: "Claude-Sonnet-5.5" });
    expect(chain.fallback.provider).toBe("anthropic");
    expect(chain.failover_chain).toEqual([{ provider: "minimax", model: "MiniMax-M3" }]);
  });
});