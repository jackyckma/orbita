import type { AgentEnv } from "@orbita/agent";
import { parseModelSpec, type ModelRef } from "./model-ref.js";

export const DEFAULT_ASSIST_MONTHLY_BUDGET_EUR = 5;

export type AssistEnv = {
  budgetEur: number;
  modelOverride: string | undefined;
  modelByCaller: Record<string, string>;
};

export function assistUsageSource(caller: string | undefined): string {
  const label = caller?.trim() && caller.trim().length > 0 ? caller.trim() : "unknown";
  return `assist:${label}`;
}

export function parseAssistBudgetEur(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_ASSIST_MONTHLY_BUDGET_EUR;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_ASSIST_MONTHLY_BUDGET_EUR;
  return value;
}

export function parseAssistModelByCaller(raw: string | undefined): Record<string, string> {
  if (raw === undefined || raw.trim() === "") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key === "string" && typeof value === "string" && value.trim().length > 0) {
        out[key.trim()] = value.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadAssistEnv(env: {
  ORBITA_ASSIST_MONTHLY_BUDGET_EUR?: string;
  ORBITA_ASSIST_MODEL?: string;
  ORBITA_ASSIST_MODEL_BY_CALLER?: string;
}): AssistEnv {
  return {
    budgetEur: parseAssistBudgetEur(env.ORBITA_ASSIST_MONTHLY_BUDGET_EUR),
    modelOverride: env.ORBITA_ASSIST_MODEL?.trim() || undefined,
    modelByCaller: parseAssistModelByCaller(env.ORBITA_ASSIST_MODEL_BY_CALLER),
  };
}

export function resolveAssistModels(
  agentEnv: AgentEnv,
  assistEnv: AssistEnv,
  caller: string | undefined,
): { primary: ModelRef; fallback: ModelRef } {
  const callerKey = caller?.trim();
  const callerSpec =
    callerKey && assistEnv.modelByCaller[callerKey]
      ? assistEnv.modelByCaller[callerKey]
      : undefined;
  const spec = callerSpec ?? assistEnv.modelOverride;
  const primary = parseModelSpec(spec, agentEnv);
  const fallback: ModelRef = {
    provider: "anthropic",
    model: agentEnv.ANTHROPIC_MODEL,
  };
  return { primary, fallback };
}