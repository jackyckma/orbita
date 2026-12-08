import { randomUUID } from "node:crypto";
import { CHARTER_ALLOCATION } from "./allocation.js";
import {
  CHARTER_PATCH_KEYS,
  type CharterEvent,
  type CharterPatch,
  type CharterSeed,
  type ProjectCharter,
  type ProjectCharterStore,
} from "./types.js";
import {
  contentOf,
  effectiveTier,
  parseCharterPatch,
  sameCharterContent,
} from "./validate.js";

export type CharterFailure = { ok: false; message: string };

export type SeedChartersResult = {
  inserted: string[];
  unchanged: string[];
  left_edited: string[];
};

const HISTORY_LIMIT = 50;

export function createInMemoryCharterStore(): ProjectCharterStore {
  const charters: ProjectCharter[] = [];
  const events: CharterEvent[] = [];
  return {
    async list(clientId) {
      return charters
        .filter((charter) => charter.client_id === clientId)
        .map((charter) => structuredClone(charter));
    },
    async get(clientId, slug) {
      const found = charters.find(
        (charter) => charter.client_id === clientId && charter.slug === slug,
      );
      return found ? structuredClone(found) : null;
    },
    async listEvents(clientId, slug, limit) {
      return events
        .filter((event) => event.client_id === clientId && event.slug === slug)
        .slice()
        .reverse()
        .slice(0, limit)
        .map((event) => structuredClone(event));
    },
    async insertWithEvent(charter, event) {
      if (
        charters.some(
          (row) => row.client_id === charter.client_id && row.slug === charter.slug,
        )
      ) {
        const error = new Error("duplicate charter") as Error & { code: string };
        error.code = "23505";
        throw error;
      }
      charters.push(structuredClone(charter));
      events.push(structuredClone(event));
    },
    async saveWithEvent(charter, event) {
      const index = charters.findIndex(
        (row) => row.client_id === charter.client_id && row.slug === charter.slug,
      );
      if (index < 0) throw new Error(`Project charter not found: ${charter.slug}`);
      charters[index] = structuredClone(charter);
      events.push(structuredClone(event));
    },
  };
}

export function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && (current as { code?: unknown }).code === "23505") return true;
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

function changesFromSeed(seed: CharterSeed): CharterEvent["changes"] {
  const changes: CharterEvent["changes"] = {};
  for (const key of CHARTER_PATCH_KEYS) {
    changes[key] = { from: null, to: seed[key] };
  }
  changes.slug = { from: null, to: seed.slug };
  return changes;
}

function diffPatch(before: ProjectCharter, patch: CharterPatch): CharterEvent["changes"] {
  const changes: CharterEvent["changes"] = {};
  for (const key of CHARTER_PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const from = before[key];
    const to = patch[key];
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    changes[key] = { from, to };
  }
  return changes;
}

export async function seedProjectCharters(
  store: ProjectCharterStore,
  input: { clientId: string; seeds: CharterSeed[]; now?: Date },
): Promise<SeedChartersResult> {
  const now = input.now ?? new Date();
  const result: SeedChartersResult = { inserted: [], unchanged: [], left_edited: [] };
  for (const seed of input.seeds) {
    const existing = await store.get(input.clientId, seed.slug);
    if (existing) {
      if (sameCharterContent(contentOf(existing), seed)) result.unchanged.push(seed.slug);
      else result.left_edited.push(seed.slug);
      continue;
    }
    const stamp = now.toISOString();
    const charter: ProjectCharter = {
      ...seed,
      id: randomUUID(),
      client_id: input.clientId,
      updated_at: stamp,
      updated_by: "seed",
    };
    const event: CharterEvent = {
      id: randomUUID(),
      client_id: input.clientId,
      slug: seed.slug,
      actor: "seed",
      reason: "initial charter seed",
      changes: changesFromSeed(seed),
      created_at: stamp,
    };
    try {
      await store.insertWithEvent(charter, event);
      result.inserted.push(seed.slug);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await store.get(input.clientId, seed.slug);
      if (!raced) throw error;
      if (sameCharterContent(contentOf(raced), seed)) result.unchanged.push(seed.slug);
      else result.left_edited.push(seed.slug);
    }
  }
  return result;
}

export type CharterListItem = {
  slug: string;
  name: string;
  priority_tier: number;
  autonomy_level: ProjectCharter["autonomy_level"];
  status: ProjectCharter["status"];
  temp_boost: ProjectCharter["temp_boost"];
  effective_tier: number;
};

export async function listProjectCharters(
  store: ProjectCharterStore,
  clientId: string,
  now = new Date(),
): Promise<{
  client_id: string;
  allocation: typeof CHARTER_ALLOCATION;
  projects: CharterListItem[];
}> {
  const rows = await store.list(clientId);
  const projects = rows
    .map((charter) => ({
      slug: charter.slug,
      name: charter.name,
      priority_tier: charter.priority_tier,
      autonomy_level: charter.autonomy_level,
      status: charter.status,
      temp_boost: charter.temp_boost,
      effective_tier: effectiveTier(charter, now),
    }))
    .sort((a, b) => a.effective_tier - b.effective_tier || a.slug.localeCompare(b.slug));
  return { client_id: clientId, allocation: CHARTER_ALLOCATION, projects };
}

export async function getProjectCharter(
  store: ProjectCharterStore,
  clientId: string,
  slug: string,
  now = new Date(),
): Promise<
  | {
      ok: true;
      charter: ProjectCharter & { effective_tier: number };
      history: CharterEvent[];
    }
  | CharterFailure
> {
  const charter = await store.get(clientId, slug);
  if (!charter) return { ok: false, message: `Project charter not found: ${slug}` };
  const history = await store.listEvents(clientId, slug, HISTORY_LIMIT);
  return {
    ok: true,
    charter: { ...charter, effective_tier: effectiveTier(charter, now) },
    history,
  };
}

export async function updateProjectCharter(
  store: ProjectCharterStore,
  input: {
    clientId: string;
    slug: string;
    patch: CharterPatch;
    updatedBy: string;
    reason: string;
    now?: Date;
  },
): Promise<
  | {
      ok: true;
      changed: boolean;
      charter: ProjectCharter & { effective_tier: number };
      event: CharterEvent | null;
    }
  | CharterFailure
> {
  const updatedBy = input.updatedBy.trim();
  const reason = input.reason.trim();
  if (updatedBy.length === 0 || updatedBy.length > 200) {
    return { ok: false, message: "updated_by is required (at most 200 characters)" };
  }
  if (reason.length === 0 || reason.length > 2000) {
    return { ok: false, message: "reason is required (at most 2000 characters)" };
  }
  const existing = await store.get(input.clientId, input.slug);
  if (!existing) return { ok: false, message: `Project charter not found: ${input.slug}` };
  const changes = diffPatch(existing, input.patch);
  const now = input.now ?? new Date();
  if (Object.keys(changes).length === 0) {
    return {
      ok: true,
      changed: false,
      charter: { ...existing, effective_tier: effectiveTier(existing, now) },
      event: null,
    };
  }
  const charter: ProjectCharter = {
    ...existing,
    ...input.patch,
    updated_at: now.toISOString(),
    updated_by: updatedBy,
  };
  const event: CharterEvent = {
    id: randomUUID(),
    client_id: input.clientId,
    slug: input.slug,
    actor: updatedBy,
    reason,
    changes,
    created_at: charter.updated_at,
  };
  await store.saveWithEvent(charter, event);
  return {
    ok: true,
    changed: true,
    charter: { ...charter, effective_tier: effectiveTier(charter, now) },
    event,
  };
}

export async function updateProjectCharterFromRecord(
  store: ProjectCharterStore,
  input: { clientId: string; raw: Record<string, unknown>; now?: Date },
): Promise<
  | {
      ok: true;
      changed: boolean;
      charter: ProjectCharter & { effective_tier: number };
      event: CharterEvent | null;
    }
  | CharterFailure
> {
  const slug = input.raw.slug;
  if (typeof slug !== "string" || slug.trim().length === 0) {
    return { ok: false, message: "slug is required" };
  }
  if (typeof input.raw.updated_by !== "string") {
    return { ok: false, message: "updated_by is required (at most 200 characters)" };
  }
  if (typeof input.raw.reason !== "string") {
    return { ok: false, message: "reason is required (at most 2000 characters)" };
  }
  const parsed = parseCharterPatch(input.raw);
  if (!parsed.ok) return parsed;
  return updateProjectCharter(store, {
    clientId: input.clientId,
    slug: slug.trim(),
    patch: parsed.patch,
    updatedBy: input.raw.updated_by,
    reason: input.raw.reason,
    now: input.now,
  });
}
