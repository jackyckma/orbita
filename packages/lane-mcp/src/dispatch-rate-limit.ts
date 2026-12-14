const DEFAULT_DISPATCH_DAILY_CAP = 8;

/** Minimum gap between dispatches for one client. Not an env knob. */
export const DISPATCH_MIN_INTERVAL_SECONDS = 120;

type DispatchClientState = {
  lastDispatchMs?: number;
  dispatchTimestampsMs: number[];
};

/** In-process guard keyed by client_id. */
const dispatchStateByClient = new Map<string, DispatchClientState>();

/** Clears in-process dispatch state (unit tests only). */
export function resetInMemoryDispatchRateLimitStateForTests(): void {
  dispatchStateByClient.clear();
}

export function dispatchDailyCapFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.ORBITA_DISPATCH_DAILY_CAP;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_DISPATCH_DAILY_CAP;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_DISPATCH_DAILY_CAP;
  }
  return parsed;
}

export function utcDayId(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

export type DispatchReserveResult =
  | { ok: true; reservedAtMs: number }
  | { ok: false; kind: "rate_limited"; retry_after_seconds: number }
  | {
      ok: false;
      kind: "daily_cap_reached";
      daily_cap: number;
      dispatches_today: number;
    };

export type DispatchRateLimitStore = {
  tryReserveDispatch: (input: {
    clientId: string;
    limitSeconds: number;
    dailyCap: number;
    nowMs: number;
    lastDispatchedAtIso?: string | null;
    /** Successful dispatches today from audit notes (multi-replica hint). */
    dispatchesTodayFromAudit?: number;
  }) => DispatchReserveResult;
  releaseReservation: (input: { clientId: string; reservedAtMs: number }) => void;
};

function prune(state: DispatchClientState, nowMs: number) {
  const cutoff = nowMs - 2 * 24 * 60 * 60 * 1000;
  state.dispatchTimestampsMs = state.dispatchTimestampsMs.filter((ts) => ts >= cutoff);
}

export function createInMemoryDispatchRateLimitStore(): DispatchRateLimitStore {
  return {
    tryReserveDispatch(input) {
      let state = dispatchStateByClient.get(input.clientId);
      if (!state) {
        state = { dispatchTimestampsMs: [] };
        dispatchStateByClient.set(input.clientId, state);
      }
      prune(state, input.nowMs);

      const limitMs = input.limitSeconds * 1000;
      const candidates: number[] = [];
      if (state.lastDispatchMs !== undefined) candidates.push(state.lastDispatchMs);
      if (input.lastDispatchedAtIso) {
        const parsed = Date.parse(input.lastDispatchedAtIso);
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
      const inStore = state.dispatchTimestampsMs.filter(
        (ts) => utcDayId(ts) === todayId,
      ).length;
      const dispatchesToday = Math.max(
        inStore,
        input.dispatchesTodayFromAudit ?? 0,
      );
      if (input.dailyCap > 0 && dispatchesToday >= input.dailyCap) {
        return {
          ok: false,
          kind: "daily_cap_reached",
          daily_cap: input.dailyCap,
          dispatches_today: dispatchesToday,
        };
      }

      // defer: multi-replica — replace this in-process map with a shared Postgres row
      // before recording the reservation. Audit notes already cap across replicas.
      state.lastDispatchMs = input.nowMs;
      state.dispatchTimestampsMs.push(input.nowMs);
      return { ok: true, reservedAtMs: input.nowMs };
    },

    releaseReservation(input) {
      const state = dispatchStateByClient.get(input.clientId);
      if (!state) return;
      state.dispatchTimestampsMs = state.dispatchTimestampsMs.filter(
        (ts) => ts !== input.reservedAtMs,
      );
      if (state.lastDispatchMs === input.reservedAtMs) {
        state.lastDispatchMs =
          state.dispatchTimestampsMs.length > 0
            ? Math.max(...state.dispatchTimestampsMs)
            : undefined;
      }
    },
  };
}
