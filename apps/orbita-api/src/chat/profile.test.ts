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
    expect(prompt).toContain("hub/latest-brief");
    expect(prompt).toContain("工具最多 12 步");
    expect(prompt).toContain("owner/name");
    expect(prompt).toContain("dispatch_cursor_agent");
  });

  it("uses Anthropic first unless ORBITA_CHAT_PROVIDER=minimax", () => {
    const env = { ANTHROPIC_MODEL: "claude-sonnet-4-6", MINIMAX_MODEL: "MiniMax-M3" };
    expect(resolveChatModelPair(env, undefined).primary.provider).toBe("anthropic");
    expect(resolveChatModelPair(env, "minimax").primary.provider).toBe("minimax");
    expect(resolveChatModelPair(env, "minimax").fallback.provider).toBe("anthropic");
  });
});