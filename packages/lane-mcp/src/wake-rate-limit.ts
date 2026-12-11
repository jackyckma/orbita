const DEFAULT_WAKE_RATE_LIMIT_SECONDS = 600;
const DEFAULT_WAKE_DAILY_CAP = 6;

/** In-process guard keyed by (client_id, credential_name). */
const wakeStateByKey = new Map<
  string,
  { lastWakeMs?: number; wakeTimestampsMs: number[] }
>();

/** Clears in-process wake state (unit tests only). */
export function resetInMemoryWakeRateLimitStateForTests(): void {
  wakeStateByKey.clear();
}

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

export function wakeDailyCapFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.ORBITA_WAKE_DAILY_CAP;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_WAKE_DAILY_CAP;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_WAKE_DAILY_CAP;
  }
  return parsed;
}

export function wakeRateLimitKey(
  clientId: string,
  credentialName: string,
): string {
  return `${clientId}\u0000${credentialName}`;
}

export function utcDayId(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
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

export type WakeReserveResult =
  | { ok: true; reservedAtMs: number }
  | { ok: false; kind: "rate_limited"; retry_after_seconds: number }
  | {
      ok: false;
      kind: "daily_cap_reached";
      daily_cap: number;
      wakes_today: number;
    };

export type WakeRateLimitStore = {
  tryReserveWake: (input: {
    clientId: string;
    credentialName: string;
    limitSeconds: number;
    dailyCap: number;
    nowMs: number;
    lastTriggeredAtIso?: string | null;
    /** Successful wakes today from audit notes (multi-replica hint). */
    wakesTodayFromAudit?: number;
  }) => WakeReserveResult;
  releaseReservation: (input: {
    clientId: string;
    credentialName: string;
    reservedAtMs: number;
  }) => void;
  countWakesSince: (input: {
    clientId: string;
    credentialName: string;
    sinceMs: number;
  }) => number;
  countWakesOnUtcDay: (input: {
    clientId: string;
    credentialName: string;
    dayId: string;
  }) => number;
};

function pruneWakeTimestamps(state: { wakeTimestampsMs: number[] }, nowMs: number) {
  const cutoff = nowMs - 7 * 24 * 60 * 60 * 1000;
  state.wakeTimestampsMs = state.wakeTimestampsMs.filter((ts) => ts >= cutoff);
}

export function createInMemoryWakeRateLimitStore(): WakeRateLimitStore {
  return {
    tryReserveWake(input) {
      const key = wakeRateLimitKey(input.clientId, input.credentialName);
      let state = wakeStateByKey.get(key);
      if (!state) {
        state = { wakeTimestampsMs: [] };
        wakeStateByKey.set(key, state);
      }
      pruneWakeTimestamps(state, input.nowMs);

      const limitMs = input.limitSeconds * 1000;
      const candidates: number[] = [];
      if (state.lastWakeMs !== undefined) candidates.push(state.lastWakeMs);
      if (input.lastTriggeredAtIso) {
        const parsed = Date.parse(input.lastTriggeredAtIso);
        if (Number.isFinite(parsed)) candidates.push(parsed);
      }
      if (limitMs > 0 && candidates.length > 0) {
        const lastMs = Math.max(...candidates);
        const elapsed = input.nowMs - lastMs;
        if (elapsed < limitMs) {
          return {
            ok: false,
            kind: "rate_limited",
            retry_after_seconds: Math.ceil((limitMs - elapsed) / 1000),
          };
        }
      }

      const todayId = utcDayId(input.nowMs);
      const wakesInStore = state.wakeTimestampsMs.filter(
        (ts) => utcDayId(ts) === todayId,
      ).length;
      const wakesToday = Math.max(
        wakesInStore,
        input.wakesTodayFromAudit ?? 0,
      );
      if (input.dailyCap > 0 && wakesToday >= input.dailyCap) {
        return {
          ok: false,
          kind: "daily_cap_reached",
          daily_cap: input.dailyCap,
          wakes_today: wakesToday,
        };
      }

      // defer: multi-replica — replace this in-process map with a shared Postgres row
      // (UPDATE … WHERE last_wake_at < now - interval) or pg_advisory_xact_lock per
      // (client_id, credential_name) before recording the reservation.
      state.lastWakeMs = input.nowMs;
      state.wakeTimestampsMs.push(input.nowMs);
      return { ok: true, reservedAtMs: input.nowMs };
    },

    releaseReservation(input) {
      const key = wakeRateLimitKey(input.clientId, input.credentialName);
      const state = wakeStateByKey.get(key);
      if (!state) return;
      state.wakeTimestampsMs = state.wakeTimestampsMs.filter(
        (ts) => ts !== input.reservedAtMs,
      );
      if (state.lastWakeMs === input.reservedAtMs) {
        state.lastWakeMs =
          state.wakeTimestampsMs.length > 0
            ? Math.max(...state.wakeTimestampsMs)
            : undefined;
      }
    },

    countWakesSince(input) {
      const key = wakeRateLimitKey(input.clientId, input.credentialName);
      const state = wakeStateByKey.get(key);
      if (!state) return 0;
      return state.wakeTimestampsMs.filter((ts) => ts >= input.sinceMs).length;
    },

    countWakesOnUtcDay(input) {
      const key = wakeRateLimitKey(input.clientId, input.credentialName);
      const state = wakeStateByKey.get(key);
      if (!state) return 0;
      return state.wakeTimestampsMs.filter(
        (ts) => utcDayId(ts) === input.dayId,
      ).length;
    },
  };
}

const WEBHOOK_CREDENTIAL_PREFIXES = ["cursor_webhook_", "grok_webhook_"] as const;

export function isWebhookWakeCredentialName(name: string): boolean {
  return WEBHOOK_CREDENTIAL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Outcomes that count toward daily pacing and wake stats. */
export function isCountableWakeOutcome(outcome: string | undefined): boolean {
  return outcome === "sent";
}