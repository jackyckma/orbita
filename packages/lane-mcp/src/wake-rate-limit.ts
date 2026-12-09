const DEFAULT_WAKE_RATE_LIMIT_SECONDS = 600;

/** In-process guard; multi-replica wake spacing also consults audit notes when a memory DB is available. */
const lastWakeByCredential = new Map<string, number>();

export function wakeRateLimitSecondsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.ORBITA_WAKE_RATE_LIMIT_SECONDS;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_WAKE_RATE_LIMIT_SECONDS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_WAKE_RATE_LIMIT_SECONDS;
  }
  return parsed;
}

export function normalizeWakeSlug(value: string, label: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/-/g, "_");
  if (!/^[a-z][a-z0-9_]*$/.test(normalized)) {
    return null;
  }
  return normalized;
}

export type WakeRateLimitStore = {
  getLastWakeMs: (credentialName: string) => number | undefined;
  recordWake: (credentialName: string, atMs: number) => void;
};

export function createInMemoryWakeRateLimitStore(): WakeRateLimitStore {
  return {
    getLastWakeMs: (credentialName) => lastWakeByCredential.get(credentialName),
    recordWake: (credentialName, atMs) => {
      lastWakeByCredential.set(credentialName, atMs);
    },
  };
}

export function checkWakeRateLimit(input: {
  credentialName: string;
  limitSeconds: number;
  store: WakeRateLimitStore;
  nowMs?: number;
  lastTriggeredAtIso?: string | null;
}): { ok: true } | { ok: false; retry_after_seconds: number } {
  const nowMs = input.nowMs ?? Date.now();
  const limitMs = input.limitSeconds * 1000;
  const candidates: number[] = [];
  const fromStore = input.store.getLastWakeMs(input.credentialName);
  if (fromStore !== undefined) candidates.push(fromStore);
  if (input.lastTriggeredAtIso) {
    const parsed = Date.parse(input.lastTriggeredAtIso);
    if (Number.isFinite(parsed)) candidates.push(parsed);
  }
  if (candidates.length === 0 || limitMs === 0) {
    return { ok: true };
  }
  const lastMs = Math.max(...candidates);
  const elapsed = nowMs - lastMs;
  if (elapsed >= limitMs) {
    return { ok: true };
  }
  const retryAfterSeconds = Math.ceil((limitMs - elapsed) / 1000);
  return { ok: false, retry_after_seconds: retryAfterSeconds };
}

const WEBHOOK_CREDENTIAL_PREFIXES = ["cursor_webhook_", "grok_webhook_"] as const;

export function isWebhookWakeCredentialName(name: string): boolean {
  return WEBHOOK_CREDENTIAL_PREFIXES.some((prefix) => name.startsWith(prefix));
}