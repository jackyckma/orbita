import { QUOTA_ESTIMATE_MAX_AGE_MS, type ExecutorCapability, type ExecutorRecord } from "./executors.js";

export type QuotaEstimateState = "quota_left" | "short" | "unknown";

export type PreferExecutorsInput = {
  nowMs: number;
  candidates: ExecutorRecord[];
  capability?: ExecutorCapability;
};

export type PreferExecutorsResult = {
  ordered: ExecutorRecord[];
  deferred: boolean;
  suggested_id: string | null;
};

function isFreshQuotaEstimate(record: ExecutorRecord, nowMs: number): boolean {
  const { quota_remaining, quota_estimated_at, quota_resets_at } = record;
  if (
    quota_remaining === undefined ||
    quota_estimated_at === undefined ||
    quota_resets_at === undefined
  ) {
    return false;
  }
  if (typeof quota_remaining !== "number" || !Number.isInteger(quota_remaining) || quota_remaining < 0) {
    return false;
  }
  const estimatedMs = Date.parse(quota_estimated_at);
  const resetsMs = Date.parse(quota_resets_at);
  if (Number.isNaN(estimatedMs) || Number.isNaN(resetsMs)) {
    return false;
  }
  if (estimatedMs > nowMs) return false;
  if (nowMs - estimatedMs > QUOTA_ESTIMATE_MAX_AGE_MS) return false;
  if (resetsMs <= nowMs) return false;
  return true;
}

export function quotaEstimateState(record: ExecutorRecord, nowMs: number): QuotaEstimateState {
  if (!isFreshQuotaEstimate(record, nowMs)) return "unknown";
  const remaining = record.quota_remaining!;
  if (remaining > 0) return "quota_left";
  return "short";
}

function compareQuotaLeft(a: ExecutorRecord, b: ExecutorRecord): number {
  const remA = a.quota_remaining!;
  const remB = b.quota_remaining!;
  if (remB !== remA) return remB - remA;
  return a.id.localeCompare(b.id);
}

function compareIdAsc(a: ExecutorRecord, b: ExecutorRecord): number {
  return a.id.localeCompare(b.id);
}

export function preferExecutors(input: PreferExecutorsInput): PreferExecutorsResult {
  const { nowMs, candidates, capability } = input;
  let rows = candidates;
  if (capability !== undefined) {
    rows = rows.filter((row) => row.capabilities.includes(capability));
  }

  if (rows.length === 0) {
    return { ordered: [], deferred: false, suggested_id: null };
  }

  const withState = rows.map((row) => ({
    row,
    state: quotaEstimateState(row, nowMs),
  }));

  const quotaLeft = withState
    .filter((x) => x.state === "quota_left")
    .map((x) => x.row)
    .sort(compareQuotaLeft);
  const unknown = withState
    .filter((x) => x.state === "unknown")
    .map((x) => x.row)
    .sort(compareIdAsc);
  const short = withState
    .filter((x) => x.state === "short")
    .map((x) => x.row)
    .sort(compareIdAsc);

  const ordered = [...quotaLeft, ...unknown, ...short];
  const allShort = short.length === ordered.length;
  const deferred = ordered.length > 0 && allShort;
  const firstNotShort = ordered.find((row) => quotaEstimateState(row, nowMs) !== "short");
  const suggested_id = deferred || ordered.length === 0 ? null : (firstNotShort?.id ?? null);

  return { ordered, deferred, suggested_id };
}