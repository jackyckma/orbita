import { ProviderCallError } from "@orbita/agent";
import type { AgentEnv } from "@orbita/agent";
import { describe, expect, it } from "vitest";
import { assistUsageSource, loadAssistEnv, resolveAssistModels } from "./config.js";
import { assistComplete, AssistBudgetError, type AssistCompleteDeps } from "./complete.js";

const agentEnv = {
  MINIMAX_API_KEY: "test-minimax",
  MINIMAX_MODEL: "MiniMax-M3",
  MINIMAX_BASE_URL: "https://api.minimax.io/v1",
  ANTHROPIC_API_KEY: "test-anthropic",
  ANTHROPIC_MODEL: "claude-sonnet-4-6",
} satisfies AgentEnv;

function taskPayload(task: string): Record<string, unknown> {
  switch (task) {
    case "format":
      return { markdown: "# Title\n\nBody" };
    case "tags":
      return { tags: ["orbita", "mynote"] };
    case "links":
      return { links: [{ title: "Other note", reason: "Related topic" }] };
    case "title":
      return { titles: ["Short", "Longer option"] };
    default:
      return { markdown: "x" };
  }
}

function fakeDeps(
  overrides: Partial<AssistCompleteDeps> & { onRecord?: (source: string) => void } = {},
): AssistCompleteDeps {
  let spent = 0;
  const onRecord = overrides.onRecord;
  const { onRecord: _drop, ...rest } = overrides;
  return {
    clientId: "tenant-a",
    assistEnv: loadAssistEnv({}),
    agentEnv,
    monthSpendEur: async () => spent,
    recordUsage: async (input) => {
      spent += input.eur;
      onRecord?.(input.source);
    },
    callModel: async (_provider, _model) => ({
      text: JSON.stringify(taskPayload(_task)),
      provider: "minimax",
      model: _model,
      inputTokens: 100,
      outputTokens: 50,
    }),
    ...rest,
  };
}

let _task: "format" | "tags" | "links" | "title" = "format";

async function run(task: typeof _task, deps: AssistCompleteDeps) {
  _task = task;
  return assistComplete(deps, { task, text: "sample note", caller: "mynote" });
}

describe("assistComplete", () => {
  it("returns markdown for format", async () => {
    const result = await run("format", fakeDeps());
    expect(result.task).toBe("format");
    expect(result.suggestions).toEqual({ markdown: "# Title\n\nBody" });
    expect(result.execution_meta.failover_occurred).toBe(false);
  });

  it("returns tags array", async () => {
    const result = await run("tags", fakeDeps());
    expect(result.suggestions).toEqual({ tags: ["orbita", "mynote"] });
  });

  it("returns link suggestions", async () => {
    const result = await run("links", fakeDeps());
    expect(result.suggestions).toEqual({
      links: [{ title: "Other note", reason: "Related topic" }],
    });
  });

  it("returns up to three titles", async () => {
    const result = await run("title", fakeDeps());
    expect(result.suggestions).toEqual({ titles: ["Short", "Longer option"] });
  });

  it("records usage with assist caller source", async () => {
    let source = "";
    await run("format", fakeDeps({ onRecord: (s) => { source = s; } }));
    expect(source).toBe(assistUsageSource("mynote"));
  });

  it("refuses when monthly budget is exceeded", async () => {
    let called = false;
    await expect(
      run(
        "format",
        fakeDeps({
          assistEnv: loadAssistEnv({ ORBITA_ASSIST_MONTHLY_BUDGET_EUR: "0" }),
          callModel: async () => {
            called = true;
            return {
              text: "{}",
              provider: "minimax",
              model: "x",
              inputTokens: 1,
              outputTokens: 1,
            };
          },
        }),
      ),
    ).rejects.toBeInstanceOf(AssistBudgetError);
    expect(called).toBe(false);
  });

  it("discloses failover in execution_meta", async () => {
    const deps = fakeDeps({
      assistEnv: loadAssistEnv({ ORBITA_ASSIST_MODEL: "minimax:fail-primary" }),
      callModel: async (provider, model) => {
        if (model === "fail-primary") {
          throw new ProviderCallError("minimax", "rate_limit_exceeded", "rate limited");
        }
        return {
          text: JSON.stringify({ tags: ["a"] }),
          provider,
          model,
          inputTokens: 10,
          outputTokens: 10,
        };
      },
    });
    const result = await run("tags", deps);
    expect(result.execution_meta.failover_occurred).toBe(true);
    expect(result.execution_meta.primary_provider_error).toBe("rate_limit_exceeded");
    expect(result.execution_meta.provider).toBe("anthropic");
  });

  it("honours per-caller model override map", () => {
    const assistEnv = loadAssistEnv({
      ORBITA_ASSIST_MODEL: "minimax",
      ORBITA_ASSIST_MODEL_BY_CALLER: JSON.stringify({ mynote: "anthropic:claude-haiku" }),
    });
    const pair = resolveAssistModels(agentEnv, assistEnv, "mynote");
    expect(pair.primary).toEqual({ provider: "anthropic", model: "claude-haiku" });
    const other = resolveAssistModels(agentEnv, assistEnv, "other");
    expect(other.primary.provider).toBe("minimax");
  });
});