import { and, desc, eq } from "drizzle-orm";
import type { PortfolioDb } from "../db/client.js";
import { projectCharterEvents, projectCharters } from "../db/schema.js";
import type {
  AutonomyLevel,
  CharterEvent,
  CharterKind,
  CharterStatus,
  ProjectCharter,
  ProjectCharterStore,
  TempBoost,
} from "./types.js";

type CharterRow = typeof projectCharters.$inferSelect;
type EventRow = typeof projectCharterEvents.$inferSelect;

function moneyFromDb(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100) / 100;
}

function moneyToDb(value: number | null): string | null {
  if (value === null) return null;
  return value.toFixed(2);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function boostFromDb(value: unknown): TempBoost | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.tier !== "number" ||
    typeof row.until !== "string" ||
    typeof row.reason !== "string"
  ) {
    return null;
  }
  return { tier: row.tier, until: row.until, reason: row.reason };
}

function changesFromDb(value: unknown): CharterEvent["changes"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: CharterEvent["changes"] = {};
  for (const [key, change] of Object.entries(value as Record<string, unknown>)) {
    if (!change || typeof change !== "object" || Array.isArray(change)) continue;
    const row = change as { from?: unknown; to?: unknown };
    out[key] = { from: row.from ?? null, to: row.to ?? null };
  }
  return out;
}

function charterFromRow(row: CharterRow): ProjectCharter {
  return {
    id: row.id,
    client_id: row.clientId,
    slug: row.slug,
    name: row.name,
    kind: row.kind as CharterKind,
    goal: row.goal,
    constraints: row.constraints,
    autonomy_level: row.autonomyLevel as AutonomyLevel,
    priority_tier: row.priorityTier,
    budget_eur_month: moneyFromDb(row.budgetEurMonth),
    repos: stringArray(row.repos),
    domains: stringArray(row.domains),
    status: row.status as CharterStatus,
    temp_boost: boostFromDb(row.tempBoost),
    notes: row.notes,
    updated_at: row.updatedAt.toISOString(),
    updated_by: row.updatedBy,
  };
}

function eventFromRow(row: EventRow): CharterEvent {
  return {
    id: row.id,
    client_id: row.clientId,
    slug: row.slug,
    actor: row.actor,
    reason: row.reason,
    changes: changesFromDb(row.changes),
    created_at: row.createdAt.toISOString(),
  };
}

function charterValues(charter: ProjectCharter) {
  return {
    id: charter.id,
    clientId: charter.client_id,
    slug: charter.slug,
    name: charter.name,
    kind: charter.kind,
    goal: charter.goal,
    constraints: charter.constraints,
    autonomyLevel: charter.autonomy_level,
    priorityTier: charter.priority_tier,
    budgetEurMonth: moneyToDb(charter.budget_eur_month),
    repos: charter.repos,
    domains: charter.domains,
    status: charter.status,
    tempBoost: charter.temp_boost,
    notes: charter.notes,
    updatedAt: new Date(charter.updated_at),
    updatedBy: charter.updated_by,
  };
}

function eventValues(event: CharterEvent) {
  return {
    id: event.id,
    clientId: event.client_id,
    slug: event.slug,
    actor: event.actor,
    reason: event.reason,
    changes: event.changes,
    createdAt: new Date(event.created_at),
  };
}

export function createPostgresCharterStore(db: PortfolioDb): ProjectCharterStore {
  return {
    async list(clientId) {
      const rows = await db.db
        .select()
        .from(projectCharters)
        .where(eq(projectCharters.clientId, clientId));
      return rows.map(charterFromRow);
    },
    async get(clientId, slug) {
      const rows = await db.db
        .select()
        .from(projectCharters)
        .where(and(eq(projectCharters.clientId, clientId), eq(projectCharters.slug, slug)))
        .limit(1);
      const row = rows[0];
      return row ? charterFromRow(row) : null;
    },
    async listEvents(clientId, slug, limit) {
      const rows = await db.db
        .select()
        .from(projectCharterEvents)
        .where(
          and(eq(projectCharterEvents.clientId, clientId), eq(projectCharterEvents.slug, slug)),
        )
        .orderBy(desc(projectCharterEvents.createdAt))
        .limit(limit);
      return rows.map(eventFromRow);
    },
    async insertWithEvent(charter, event) {
      await db.db.transaction(async (tx) => {
        await tx.insert(projectCharters).values(charterValues(charter));
        await tx.insert(projectCharterEvents).values(eventValues(event));
      });
    },
    async applyUpdate(clientId, slug, prepare) {
      return db.db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(projectCharters)
          .where(and(eq(projectCharters.clientId, clientId), eq(projectCharters.slug, slug)))
          .for("update")
          .limit(1);
        const row = rows[0];
        if (!row) return { status: "missing" as const };
        const current = charterFromRow(row);
        const draft = prepare(current);
        if (!draft) return { status: "unchanged" as const, charter: current };
        await tx
          .update(projectCharters)
          .set(charterValues(draft.charter))
          .where(and(eq(projectCharters.clientId, clientId), eq(projectCharters.slug, slug)));
        await tx.insert(projectCharterEvents).values(eventValues(draft.event));
        return {
          status: "changed" as const,
          charter: draft.charter,
          event: draft.event,
        };
      });
    },
  };
}
