import type { TurnUsage } from "@orbita/platform";
import { estimateTokens, type MessageRow } from "@orbita/sessions";

/** Rough public rates. defer: static card. upgrade: E-21 invoice rates. */
const USD_TO_EUR = 0.92;
const PER_MTOK_USD = {
  anthropic: { input: 3, output: 15 },
  minimax: { input: 0.3, output: 1.2 },
  poe: { input: 3, output: 15 },
} as const;

export function parsePoeMtokRates(source: NodeJS.ProcessEnv = process.env): {
  input: number;
  output: number;
} {
  const input = Number(source.ORBITA_CHAT_POE_INPUT_USD_PER_MTOK);
  const output = Number(source.ORBITA_CHAT_POE_OUTPUT_USD_PER_MTOK);
  return {
    input: Number.isFinite(input) && input >= 0 ? input : PER_MTOK_USD.poe.input,
    output: Number.isFinite(output) && output >= 0 ? output : PER_MTOK_USD.poe.output,
  };
}

export const CHAT_OUTPUT_RESERVE_TOKENS = 1024;
export const DEFAULT_CHAT_MONTHLY_BUDGET_EUR = 20;

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function parseChatBudgetEur(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_CHAT_MONTHLY_BUDGET_EUR;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_CHAT_MONTHLY_BUDGET_EUR;
  return value;
}

export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function estimateCostEur(
  provider: string,
  inputTokens: number,
  outputTokens: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  let rates: { input: number; output: number } = PER_MTOK_USD.anthropic;
  if (provider === "minimax") rates = PER_MTOK_USD.minimax;
  else if (provider === "poe") rates = parsePoeMtokRates(env);
  const usd =
    (Math.max(0, inputTokens) * rates.input + Math.max(0, outputTokens) * rates.output) /
    1_000_000;
  return round6(usd * USD_TO_EUR);
}

/** Pre-turn reserve uses the active primary provider's card (Poe when selected). */
export function conservativeTurnCostEur(
  inputTokens: number,
  providerPref?: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const pref = providerPref?.trim().toLowerCase();
  const provider = pref === "poe" ? "poe" : pref === "minimax" ? "minimax" : "anthropic";
  return estimateCostEur(provider, inputTokens, CHAT_OUTPUT_RESERVE_TOKENS, env);
}

export function chatBudgetExceeded(
  spentEur: number,
  turnEur: number,
  budgetEur: number,
): boolean {
  return spentEur + turnEur > budgetEur;
}

export function estimateTurnUsage(
  provider: string,
  inputTokens: number,
  outputTokens: number,
): TurnUsage {
  return {
    input_tokens_estimate: Math.max(0, Math.ceil(inputTokens)),
    output_tokens_estimate: Math.max(0, Math.ceil(outputTokens)),
    cost_eur_estimate: estimateCostEur(provider, inputTokens, outputTokens),
  };
}

export function estimatePromptTokens(
  systemPrompt: string,
  messages: MessageRow[],
  nextUserText: string,
): number {
  let total = estimateTokens(systemPrompt);
  for (const row of messages) {
    if (row.input) total += estimateTokens(JSON.stringify(row.input));
    if (row.output) total += estimateTokens(JSON.stringify(row.output));
  }
  total += estimateTokens(nextUserText);
  return total;
}
