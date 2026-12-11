import type { AgentEnv } from "@orbita/agent";

export type ModelProvider = "minimax" | "anthropic";

export type ModelRef = {
  provider: ModelProvider;
  model: string;
};

/** `minimax`, `anthropic`, or `provider:model`. Unset → cheapest configured provider. */
export function parseModelSpec(spec: string | undefined, agentEnv: AgentEnv): ModelRef {
  if (spec === undefined || spec.length === 0) {
    if (agentEnv.MINIMAX_API_KEY) {
      return { provider: "minimax", model: agentEnv.MINIMAX_MODEL };
    }
    return { provider: "anthropic", model: agentEnv.ANTHROPIC_MODEL };
  }
  const trimmed = spec.trim();
  if (trimmed === "minimax") {
    return { provider: "minimax", model: agentEnv.MINIMAX_MODEL };
  }
  if (trimmed === "anthropic") {
    return { provider: "anthropic", model: agentEnv.ANTHROPIC_MODEL };
  }
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const provider = trimmed.slice(0, colon).trim().toLowerCase();
    const model = trimmed.slice(colon + 1).trim();
    if ((provider === "minimax" || provider === "anthropic") && model.length > 0) {
      return { provider, model };
    }
  }
  if (agentEnv.MINIMAX_API_KEY) {
    return { provider: "minimax", model: agentEnv.MINIMAX_MODEL };
  }
  return { provider: "anthropic", model: agentEnv.ANTHROPIC_MODEL };
}