import { describe, expect, it } from "vitest";
import { completeToolLoop, type ToolLoopTurn } from "./runtime.js";

const toolTurn = (id: string): ToolLoopTurn => ({
  text: "",
  toolCalls: [{ id, name: "memory_get", arguments: "{}" }],
  usage: { input_tokens: 10, output_tokens: 2 },
});

const textTurn = (text: string): ToolLoopTurn => ({
  text,
  toolCalls: [],
  usage: { input_tokens: 4, output_tokens: 3 },
});

describe("completeToolLoop", () => {
  it("makes one tools-off call when the step cap is reached and uses that text", async () => {
    const enabled: boolean[] = [];
    const executed: string[] = [];
    const result = await completeToolLoop({
      maxIterations: 8,
      maxSteps: 2,
      invoke: async (toolsEnabled) => {
        enabled.push(toolsEnabled);
        if (!toolsEnabled) return textTurn("今日三點。");
        return toolTurn(`t${enabled.length}`);
      },
      execute: async (step) => {
        executed.push(step.id);
        return { success: true, result: { content: "brief" } };
      },
      recordToolUse: () => undefined,
      nudgeClosing: () => undefined,
    });
    expect(executed).toEqual(["t1", "t2"]);
    expect(enabled).toEqual([true, true, false]);
    expect(result.text).toBe("今日三點。");
    expect(result.tool_calls_made).toBe(2);
    expect(result.usage).toEqual({ input_tokens: 24, output_tokens: 7 });
  });

  it("does not execute tools past the cap, then uses the Chinese fallback when the closing call is empty", async () => {
    const recorded: unknown[] = [];
    const result = await completeToolLoop({
      maxIterations: 4,
      maxSteps: 1,
      emptyAnswer: (n) => `已執行 ${n} 個工具但未能完成回答，請再試或把問題縮窄`,
      invoke: async (toolsEnabled) => {
        if (!toolsEnabled) return textTurn("   ");
        return {
          text: "",
          toolCalls: [
            { id: "a", name: "memory_get", arguments: "{}" },
            { id: "b", name: "portfolio_brief", arguments: "{}" },
          ],
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
      execute: async () => ({ success: true }),
      recordToolUse: (_turn, results) => {
        recorded.push(results);
      },
      nudgeClosing: () => undefined,
    });
    expect(result.tool_calls_made).toBe(1);
    expect(result.text).toBe("已執行 1 個工具但未能完成回答，請再試或把問題縮窄");
    const results = recorded[0] as Array<{ id: string; output: { success?: boolean } }>;
    expect(results.map((row) => row.id)).toEqual(["a", "b"]);
    expect(results[1]?.output.success).toBe(false);
  });

  it("uses the fallback when the closing call throws", async () => {
    const result = await completeToolLoop({
      maxIterations: 2,
      maxSteps: 1,
      emptyAnswer: (n) => `已執行 ${n} 個工具但未能完成回答，請再試或把問題縮窄`,
      invoke: async (toolsEnabled) => {
        if (!toolsEnabled) throw new Error("overloaded");
        return toolTurn("only");
      },
      execute: async () => ({ success: true }),
      recordToolUse: () => undefined,
      nudgeClosing: () => undefined,
    });
    expect(result.text).toBe("已執行 1 個工具但未能完成回答，請再試或把問題縮窄");
    expect(result.tool_calls_made).toBe(1);
  });

  it("does not make a closing call when the model already returned text", async () => {
    let calls = 0;
    const result = await completeToolLoop({
      maxIterations: 4,
      maxSteps: 4,
      invoke: async () => {
        calls += 1;
        return textTurn("直接回答");
      },
      execute: async () => {
        throw new Error("should not run");
      },
      recordToolUse: () => undefined,
      nudgeClosing: () => {
        throw new Error("should not nudge");
      },
    });
    expect(calls).toBe(1);
    expect(result.text).toBe("直接回答");
    expect(result.tool_calls_made).toBe(0);
  });

  it("asks once more with tools off when the model stops with no text", async () => {
    const enabled: boolean[] = [];
    const result = await completeToolLoop({
      maxIterations: 4,
      maxSteps: 4,
      invoke: async (toolsEnabled) => {
        enabled.push(toolsEnabled);
        if (!toolsEnabled) return textTurn("補上的回答");
        return textTurn("");
      },
      execute: async () => ({ success: true }),
      recordToolUse: () => undefined,
      nudgeClosing: () => undefined,
    });
    expect(enabled).toEqual([true, false]);
    expect(result.text).toBe("補上的回答");
  });
});
