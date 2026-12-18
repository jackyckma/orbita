import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const moduleDir = dirname(fileURLToPath(import.meta.url));

export const EXECUTOR_CAPABILITIES = [
  "code",
  "docs",
  "research",
  "browse",
  "content",
  "ops",
] as const;

export const EXECUTOR_CAPACITIES = ["high", "medium", "low"] as const;
export const EXECUTOR_COST_MODELS = ["plan-included", "metered"] as const;
export const EXECUTOR_TRUST = ["internal", "external-untrusted"] as const;
export const EXECUTOR_STATUSES = ["active", "planned", "disabled"] as const;
export const DISPATCH_MODES = ["push", "pull"] as const;

/** Maximum age of a quota estimate before consumers treat it as unknown (T-0140). */
export const QUOTA_ESTIMATE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export type ExecutorCapability = (typeof EXECUTOR_CAPABILITIES)[number];
export type ExecutorCapacity = (typeof EXECUTOR_CAPACITIES)[number];
export type ExecutorCostModel = (typeof EXECUTOR_COST_MODELS)[number];
export type ExecutorTrust = (typeof EXECUTOR_TRUST)[number];
export type ExecutorStatus = (typeof EXECUTOR_STATUSES)[number];
export type DispatchMode = (typeof DISPATCH_MODES)[number];

export type ExecutorRecord = {
  id: string;
  name: string;
  provider: string;
  dispatch_mode: DispatchMode;
  how_to_push: string | null;
  pull_cadence: string | null;
  capabilities: ExecutorCapability[];
  capacity: ExecutorCapacity;
  cost_model: ExecutorCostModel;
  trust: ExecutorTrust;
  status: ExecutorStatus;
  notes: string;
  /** Hub estimate of uses left; omitted when unknown. */
  quota_remaining?: number;
  /** When the estimate says quota resets; ISO-8601 with timezone. */
  quota_resets_at?: string;
  /** When the hub last wrote the estimate; ISO-8601 with timezone. */
  quota_estimated_at?: string;
};

export type ExecutorRevision = {
  executor_id: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  actor: "hub";
  at: string;
};

export type ExecutorUpdateResult =
  | {
      ok: true;
      executor: ExecutorRecord;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }
  | { ok: false; message: string };

export type ExecutorStore = {
  listRecords(clientId: string): Promise<ExecutorRecord[]>;
  history(
    clientId: string,
    executorId: string,
    limit?: number,
  ): Promise<ExecutorRevision[]>;
  /**
   * Read the current row, apply the patch, and append history as one step.
   * Callers must not patch a snapshot and write the whole record later.
   */
  update(
    clientId: string,
    executorId: string,
    patch: unknown,
  ): Promise<
    | { ok: true; executor: ExecutorRecord; revision: ExecutorRevision }
    | { ok: false; message: string }
  >;
};

export type ExecutorPatch = Partial<{
  name: string;
  provider: string;
  dispatch_mode: DispatchMode;
  how_to_push: string | null;
  pull_cadence: string | null;
  capabilities: ExecutorCapability[];
  capacity: ExecutorCapacity;
  cost_model: ExecutorCostModel;
  trust: ExecutorTrust;
  status: ExecutorStatus;
  notes: string;
  quota_remaining: number | null;
  quota_resets_at: string | null;
  quota_estimated_at: string | null;
}>;

const PATCH_KEYS = new Set([
  "name",
  "provider",
  "dispatch_mode",
  "how_to_push",
  "pull_cadence",
  "capabilities",
  "capacity",
  "cost_model",
  "trust",
  "status",
  "notes",
  "quota_remaining",
  "quota_resets_at",
  "quota_estimated_at",
]);

const NOTES_MAX = 4000;
const PERSONAL_JACKY = "personal-jacky";

type SeedFile = {
  client_id: string;
  executors: unknown[];
};

let cachedSeed: ExecutorRecord[] | undefined;

function resolveSeedPath(): string {
  const candidates = [
    join(moduleDir, "../data/executor-registry.personal-jacky.json"),
    join(process.cwd(), "packages/lane-portfolio/data/executor-registry.personal-jacky.json"),
  ];
  for (const path of candidates) {
    try {
      readFileSync(path, "utf8");
      return path;
    } catch {
      // try next
    }
  }
  return candidates[0]!;
}

function isEnum<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

const ISO_DATETIME_WITH_TZ = /(?:Z|[+-]\d{2}:\d{2})$/;

function parseOptionalQuotaRemaining(id: string, value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`executor ${id} quota_remaining must be a non-negative integer`);
  }
  return value;
}

function parseOptionalIsoDateTime(id: string, field: string, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`executor ${id} ${field} must be an ISO-8601 date-time with timezone`);
  }
  if (!value.includes("T")) {
    throw new Error(`executor ${id} ${field} must be an ISO-8601 date-time with timezone`);
  }
  if (!ISO_DATETIME_WITH_TZ.test(value)) {
    throw new Error(`executor ${id} ${field} must be an ISO-8601 date-time with timezone`);
  }
  if (Number.isNaN(Date.parse(value))) {
    throw new Error(`executor ${id} ${field} must be an ISO-8601 date-time with timezone`);
  }
  return value;
}

function parsePatchQuotaRemaining(value: unknown): number | "clear" | "invalid" {
  if (value === null) return "clear";
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return "invalid";
  return value;
}

function parsePatchIsoDateTime(value: unknown): string | "clear" | "invalid" {
  if (value === null) return "clear";
  if (typeof value !== "string" || !value.includes("T") || !ISO_DATETIME_WITH_TZ.test(value)) {
    return "invalid";
  }
  if (Number.isNaN(Date.parse(value))) return "invalid";
  return value;
}

function dispatchError(record: Pick<ExecutorRecord, "dispatch_mode" | "how_to_push" | "pull_cadence">): string | null {
  if (record.dispatch_mode === "push") {
    if (!record.how_to_push) return "push requires how_to_push";
    if (record.pull_cadence) return "push must not set pull_cadence";
    return null;
  }
  if (!record.pull_cadence) return "pull requires pull_cadence";
  if (record.how_to_push) return "pull must not set how_to_push";
  return null;
}

export function parseExecutorRecord(value: unknown): ExecutorRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("executor record must be an object");
  }
  const row = value as Record<string, unknown>;
  const id = row.id;
  if (typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
    throw new Error("executor id must be a lowercase slug");
  }
  if (typeof row.name !== "string" || row.name.trim().length === 0) {
    throw new Error(`executor ${id} name is required`);
  }
  if (typeof row.provider !== "string" || row.provider.trim().length === 0) {
    throw new Error(`executor ${id} provider is required`);
  }
  if (!isEnum(row.dispatch_mode, DISPATCH_MODES)) {
    throw new Error(`executor ${id} dispatch_mode must be push or pull`);
  }
  const how =
    row.how_to_push === null
      ? null
      : typeof row.how_to_push === "string" && row.how_to_push.trim().length > 0
        ? row.how_to_push.trim()
        : undefined;
  const cadence =
    row.pull_cadence === null
      ? null
      : typeof row.pull_cadence === "string" && row.pull_cadence.trim().length > 0
        ? row.pull_cadence.trim()
        : undefined;
  if (how === undefined || cadence === undefined) {
    throw new Error(`executor ${id} how_to_push and pull_cadence must be a string or null`);
  }
  if (!Array.isArray(row.capabilities) || row.capabilities.length === 0) {
    throw new Error(`executor ${id} capabilities must be a non-empty list`);
  }
  const capabilities: ExecutorCapability[] = [];
  for (const item of row.capabilities) {
    if (!isEnum(item, EXECUTOR_CAPABILITIES)) {
      throw new Error(`executor ${id} has unknown capability ${String(item)}`);
    }
    if (!capabilities.includes(item)) capabilities.push(item);
  }
  if (!isEnum(row.capacity, EXECUTOR_CAPACITIES)) {
    throw new Error(`executor ${id} capacity must be high, medium, or low`);
  }
  if (!isEnum(row.cost_model, EXECUTOR_COST_MODELS)) {
    throw new Error(`executor ${id} cost_model must be plan-included or metered`);
  }
  if (!isEnum(row.trust, EXECUTOR_TRUST)) {
    throw new Error(`executor ${id} trust must be internal or external-untrusted`);
  }
  if (!isEnum(row.status, EXECUTOR_STATUSES)) {
    throw new Error(`executor ${id} status must be active, planned, or disabled`);
  }
  if (typeof row.notes !== "string" || row.notes.length > NOTES_MAX) {
    throw new Error(`executor ${id} notes must be a string up to ${NOTES_MAX} characters`);
  }
  const record: ExecutorRecord = {
    id,
    name: row.name.trim(),
    provider: row.provider.trim(),
    dispatch_mode: row.dispatch_mode,
    how_to_push: how,
    pull_cadence: cadence,
    capabilities,
    capacity: row.capacity,
    cost_model: row.cost_model,
    trust: row.trust,
    status: row.status,
    notes: row.notes,
  };
  const dispatch = dispatchError(record);
  if (dispatch) throw new Error(`executor ${id}: ${dispatch}`);

  const quotaRemaining = parseOptionalQuotaRemaining(id, row.quota_remaining);
  if (quotaRemaining !== undefined) record.quota_remaining = quotaRemaining;
  const quotaResetsAt = parseOptionalIsoDateTime(id, "quota_resets_at", row.quota_resets_at);
  if (quotaResetsAt !== undefined) record.quota_resets_at = quotaResetsAt;
  const quotaEstimatedAt = parseOptionalIsoDateTime(id, "quota_estimated_at", row.quota_estimated_at);
  if (quotaEstimatedAt !== undefined) record.quota_estimated_at = quotaEstimatedAt;

  return record;
}

function loadPersonalJackySeed(): ExecutorRecord[] {
  if (cachedSeed) return cachedSeed;
  const path = resolveSeedPath();
  const raw = JSON.parse(readFileSync(path, "utf8")) as SeedFile;
  if (raw.client_id !== PERSONAL_JACKY || !Array.isArray(raw.executors)) {
    throw new Error(`executor seed must be client ${PERSONAL_JACKY}: ${path}`);
  }
  const records = raw.executors.map((row) => parseExecutorRecord(row));
  const ids = new Set<string>();
  for (const record of records) {
    if (ids.has(record.id)) throw new Error(`duplicate executor id ${record.id}`);
    ids.add(record.id);
  }
  cachedSeed = records;
  return records;
}

export function seedExecutors(clientId: string): ExecutorRecord[] {
  if (clientId !== PERSONAL_JACKY) return [];
  return loadPersonalJackySeed().map((row) => ({ ...row, capabilities: [...row.capabilities] }));
}

export function mergeExecutors(
  seed: ExecutorRecord[],
  stored: ExecutorRecord[],
): ExecutorRecord[] {
  const byId = new Map<string, ExecutorRecord>();
  for (const row of seed) byId.set(row.id, row);
  for (const row of stored) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function listExecutors(
  clientId: string,
  stored: ExecutorRecord[],
  filter?: { status?: ExecutorStatus; capability?: ExecutorCapability },
): ExecutorRecord[] {
  return mergeExecutors(seedExecutors(clientId), stored).filter((row) => {
    if (filter?.status && row.status !== filter.status) return false;
    if (filter?.capability && !row.capabilities.includes(filter.capability)) return false;
    return true;
  });
}

export function getExecutor(
  clientId: string,
  id: string,
  stored: ExecutorRecord[],
): ExecutorRecord | null {
  return mergeExecutors(seedExecutors(clientId), stored).find((row) => row.id === id) ?? null;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function applyExecutorPatch(
  current: ExecutorRecord,
  patchInput: unknown,
):
  | { ok: true; executor: ExecutorRecord; before: Record<string, unknown>; after: Record<string, unknown> }
  | { ok: false; message: string } {
  if (!patchInput || typeof patchInput !== "object" || Array.isArray(patchInput)) {
    return { ok: false, message: "patch must be an object" };
  }
  const patch = patchInput as Record<string, unknown>;
  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: false, message: "patch must include at least one field" };
  for (const key of keys) {
    if (!PATCH_KEYS.has(key)) return { ok: false, message: `unknown patch field ${key}` };
  }

  const next: ExecutorRecord = { ...current, capabilities: [...current.capabilities] };

  if ("name" in patch) {
    if (typeof patch.name !== "string" || patch.name.trim().length === 0) {
      return { ok: false, message: "name must be a non-empty string" };
    }
    next.name = patch.name.trim();
  }
  if ("provider" in patch) {
    if (typeof patch.provider !== "string" || patch.provider.trim().length === 0) {
      return { ok: false, message: "provider must be a non-empty string" };
    }
    next.provider = patch.provider.trim();
  }
  if ("dispatch_mode" in patch) {
    if (!isEnum(patch.dispatch_mode, DISPATCH_MODES)) {
      return { ok: false, message: "dispatch_mode must be push or pull" };
    }
    next.dispatch_mode = patch.dispatch_mode;
  }
  if ("how_to_push" in patch) {
    if (patch.how_to_push === null) next.how_to_push = null;
    else if (typeof patch.how_to_push === "string" && patch.how_to_push.trim().length > 0) {
      next.how_to_push = patch.how_to_push.trim();
    } else {
      return { ok: false, message: "how_to_push must be a non-empty string or null" };
    }
  }
  if ("pull_cadence" in patch) {
    if (patch.pull_cadence === null) next.pull_cadence = null;
    else if (typeof patch.pull_cadence === "string" && patch.pull_cadence.trim().length > 0) {
      next.pull_cadence = patch.pull_cadence.trim();
    } else {
      return { ok: false, message: "pull_cadence must be a non-empty string or null" };
    }
  }
  if ("capabilities" in patch) {
    if (!Array.isArray(patch.capabilities) || patch.capabilities.length === 0) {
      return { ok: false, message: "capabilities must be a non-empty list" };
    }
    const capabilities: ExecutorCapability[] = [];
    for (const item of patch.capabilities) {
      if (!isEnum(item, EXECUTOR_CAPABILITIES)) {
        return { ok: false, message: `unknown capability ${String(item)}` };
      }
      if (!capabilities.includes(item)) capabilities.push(item);
    }
    next.capabilities = capabilities;
  }
  if ("capacity" in patch) {
    if (!isEnum(patch.capacity, EXECUTOR_CAPACITIES)) {
      return { ok: false, message: "capacity must be high, medium, or low" };
    }
    next.capacity = patch.capacity;
  }
  if ("cost_model" in patch) {
    if (!isEnum(patch.cost_model, EXECUTOR_COST_MODELS)) {
      return { ok: false, message: "cost_model must be plan-included or metered" };
    }
    next.cost_model = patch.cost_model;
  }
  if ("trust" in patch) {
    if (!isEnum(patch.trust, EXECUTOR_TRUST)) {
      return { ok: false, message: "trust must be internal or external-untrusted" };
    }
    next.trust = patch.trust;
  }
  if ("status" in patch) {
    if (!isEnum(patch.status, EXECUTOR_STATUSES)) {
      return { ok: false, message: "status must be active, planned, or disabled" };
    }
    next.status = patch.status;
  }
  if ("notes" in patch) {
    if (typeof patch.notes !== "string" || patch.notes.length > NOTES_MAX) {
      return { ok: false, message: `notes must be a string up to ${NOTES_MAX} characters` };
    }
    next.notes = patch.notes;
  }
  if ("quota_remaining" in patch) {
    const parsed = parsePatchQuotaRemaining(patch.quota_remaining);
    if (parsed === "invalid") {
      return { ok: false, message: "quota_remaining must be a non-negative integer or null" };
    }
    if (parsed === "clear") delete next.quota_remaining;
    else next.quota_remaining = parsed;
  }
  if ("quota_resets_at" in patch) {
    const parsed = parsePatchIsoDateTime(patch.quota_resets_at);
    if (parsed === "invalid") {
      return {
        ok: false,
        message: "quota_resets_at must be an ISO-8601 date-time with timezone or null",
      };
    }
    if (parsed === "clear") delete next.quota_resets_at;
    else next.quota_resets_at = parsed;
  }
  if ("quota_estimated_at" in patch) {
    const parsed = parsePatchIsoDateTime(patch.quota_estimated_at);
    if (parsed === "invalid") {
      return {
        ok: false,
        message: "quota_estimated_at must be an ISO-8601 date-time with timezone or null",
      };
    }
    if (parsed === "clear") delete next.quota_estimated_at;
    else next.quota_estimated_at = parsed;
  }

  if (patch.dispatch_mode === "push" && !("pull_cadence" in patch)) next.pull_cadence = null;
  if (patch.dispatch_mode === "pull" && !("how_to_push" in patch)) next.how_to_push = null;

  const dispatch = dispatchError(next);
  if (dispatch) return { ok: false, message: dispatch };

  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const fields = [
    "name",
    "provider",
    "dispatch_mode",
    "how_to_push",
    "pull_cadence",
    "capabilities",
    "capacity",
    "cost_model",
    "trust",
    "status",
    "notes",
    "quota_remaining",
    "quota_resets_at",
    "quota_estimated_at",
  ] as const;
  for (const field of fields) {
    const curVal = current[field];
    const nextVal = next[field];
    if (!sameValue(curVal, nextVal)) {
      if (curVal !== undefined) before[field] = curVal;
      if (nextVal !== undefined) after[field] = nextVal;
    }
  }
  if (Object.keys(before).length === 0 && Object.keys(after).length === 0) {
    return { ok: false, message: "patch does not change the executor" };
  }
  return { ok: true, executor: next, before, after };
}

/** Patch the merged row. The stored list must be the latest read, not an older snapshot. */
export function commitExecutorPatch(
  clientId: string,
  stored: ExecutorRecord[],
  executorId: string,
  patch: unknown,
): ExecutorUpdateResult {
  const current = getExecutor(clientId, executorId, stored);
  if (!current) return { ok: false, message: `Executor not found: ${executorId}` };
  return applyExecutorPatch(current, patch);
}
