import { estimateTokens } from "@orbita/sessions";

const USD_TO_EUR = 0.92;
const PER_MTOK_USD = {
  anthropic: { input: 3, output: 15 },
  minimax: { input: 0.3, output: 1.2 },
} as const;

export const ASSIST_OUTPUT_RESERVE_TOKENS = 512;

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function estimateCostEur(
  provider: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const rates = provider === "minimax" ? PER_MTOK_USD.minimax : PER_MTOK_USD.anthropic;
  const usd =
    (Math.max(0, inputTokens) * rates.input + Math.max(0, outputTokens) * rates.output) /
    1_000_000;
  return round6(usd * USD_TO_EUR);
}

export function conservativeAssistCallCostEur(promptText: string): number {
  const inputTokens = estimateTokens(promptText);
  return estimateCostEur("anthropic", inputTokens, ASSIST_OUTPUT_RESERVE_TOKENS);
}

export function assistBudgetExceeded(
  spentEur: number,
  callEur: number,
  budgetEur: number,
): boolean {
  return spentEur + callEur > budgetEur;
}

export function estimateAssistUsage(
  provider: string,
  inputTokens: number,
  outputTokens: number,
) {
  return {
    input_tokens_estimate: Math.max(0, Math.ceil(inputTokens)),
    output_tokens_estimate: Math.max(0, Math.ceil(outputTokens)),
    cost_eur_estimate: estimateCostEur(provider, inputTokens, outputTokens),
  };
}