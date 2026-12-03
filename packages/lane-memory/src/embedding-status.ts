import {
  EMBEDDING_PROVIDER_OPENAI_COMPATIBLE,
  type MemoryEnv,
  embeddingModelForProvider,
} from "./config.js";
import { embedLogContext } from "./embed-log.js";
import { describeEmbedFailure, type EmbedFailureReason } from "./embed.js";

export type EmbeddingHealthStatus = "ok" | "unconfigured" | "degraded" | "unknown";

export type EmbeddingStatusSnapshot = {
  provider: string;
  configured: boolean;
  status: EmbeddingHealthStatus;
  model: string;
  base_url_host: string;
  reason?: string;
  detail?: string;
};

type Probe = { ok: boolean; reason?: string; detail?: string };

let lastProbe: Probe | null = null;

export function resetEmbeddingStatusForTests(): void {
  lastProbe = null;
}

/** True when the active provider has the env it needs to call an embeddings API. */
export function embeddingProviderConfigured(env: MemoryEnv): boolean {
  if (env.EMBEDDING_PROVIDER === EMBEDDING_PROVIDER_OPENAI_COMPATIBLE) {
    return Boolean(env.EMBEDDING_API_KEY?.trim() && embeddingModelForProvider(env));
  }
  return Boolean(env.MINIMAX_API_KEY?.trim());
}

export function embeddingMissingReason(env: MemoryEnv): string {
  if (env.EMBEDDING_PROVIDER === EMBEDDING_PROVIDER_OPENAI_COMPATIBLE) {
    if (!env.EMBEDDING_API_KEY?.trim()) return "missing_key";
    if (!embeddingModelForProvider(env)) return "missing_model";
  }
  return "missing_key";
}

/** Record a provider-level embed outcome for GET /v1/health. Ignores empty input. */
export function recordEmbeddingProbe(
  failure: EmbedFailureReason | null,
): void {
  if (failure?.reason === "empty_text") return;
  if (!failure) {
    lastProbe = { ok: true };
    return;
  }
  const detail = describeEmbedFailure(failure);
  lastProbe = {
    ok: false,
    reason: failure.reason,
    ...(detail !== failure.reason ? { detail } : {}),
  };
}

export function recordEmbeddingProbeLabel(reason: string): void {
  lastProbe = { ok: false, reason };
}

export function embeddingStatusSnapshot(env: MemoryEnv): EmbeddingStatusSnapshot {
  const context = embedLogContext(env);
  const base = {
    provider: context.provider,
    model: context.model,
    base_url_host: context.base_url_host,
  };
  if (!embeddingProviderConfigured(env)) {
    return {
      ...base,
      configured: false,
      status: "unconfigured",
      reason: embeddingMissingReason(env),
    };
  }
  if (!lastProbe) {
    return { ...base, configured: true, status: "unknown", reason: "not_probed" };
  }
  if (lastProbe.ok) {
    return { ...base, configured: true, status: "ok" };
  }
  return {
    ...base,
    configured: true,
    status: "degraded",
    ...(lastProbe.reason ? { reason: lastProbe.reason } : {}),
    ...(lastProbe.detail ? { detail: lastProbe.detail } : {}),
  };
}
