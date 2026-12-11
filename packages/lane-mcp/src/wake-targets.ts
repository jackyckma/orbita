import { listCredentials } from "@orbita/credentials";
import type { CredentialsDb } from "@orbita/credentials";
import { schema, type MemoryDb } from "@orbita/memory";
import { desc, eq } from "drizzle-orm";
import {
  createInMemoryWakeRateLimitStore,
  isCountableWakeOutcome,
  isWebhookWakeCredentialName,
  utcDayId,
  type WakeRateLimitStore,
} from "./wake-rate-limit.js";

const { notes } = schema;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type WakeTargetsDeps = {
  clientId: string;
  credentialsDb: CredentialsDb;
  memoryDb: MemoryDb;
  listCredentialsFn?: typeof listCredentials;
  rateLimitStore?: WakeRateLimitStore;
  nowMs?: number;
};

export type WakeTargetRow = {
  credential_name: string;
  last_triggered_at: string | null;
  wakes_today: number;
  wakes_last_7d: number;
};

function readFrontmatterString(
  frontmatter: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = frontmatter[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function inferWakeCredentialName(
  frontmatter: Record<string, unknown>,
): string | undefined {
  let credentialName = readFrontmatterString(frontmatter, "credential_name");
  if (!credentialName) {
    const lane = readFrontmatterString(frontmatter, "lane");
    const project = readFrontmatterString(frontmatter, "project") ?? "orbita";
    if (lane) {
      credentialName = `cursor_webhook_${project}_${lane}`;
    }
  }
  return credentialName;
}

export async function findLastTriggeredByCredential(
  memoryDb: MemoryDb,
  clientId: string,
): Promise<Map<string, string>> {
  const rows = await memoryDb.db
    .select({
      frontmatter: notes.frontmatter,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .where(eq(notes.clientId, clientId))
    .orderBy(desc(notes.updatedAt))
    .limit(1000);

  const latest = new Map<string, string>();
  for (const row of rows) {
    const frontmatter =
      row.frontmatter &&
      typeof row.frontmatter === "object" &&
      !Array.isArray(row.frontmatter)
        ? (row.frontmatter as Record<string, unknown>)
        : {};
    if (readFrontmatterString(frontmatter, "type") !== "instruction") {
      continue;
    }
    const credentialName = inferWakeCredentialName(frontmatter);
    if (!credentialName) continue;
    const triggeredAt =
      readFrontmatterString(frontmatter, "triggered_at") ??
      row.updatedAt.toISOString();
    const prev = latest.get(credentialName);
    if (!prev || triggeredAt > prev) {
      latest.set(credentialName, triggeredAt);
    }
  }
  return latest;
}

export async function countWakeStatsByCredentialFromAudit(
  memoryDb: MemoryDb,
  clientId: string,
  nowMs: number,
): Promise<Map<string, { wakes_today: number; wakes_last_7d: number }>> {
  const rows = await memoryDb.db
    .select({
      frontmatter: notes.frontmatter,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .where(eq(notes.clientId, clientId))
    .orderBy(desc(notes.updatedAt))
    .limit(2000);

  const todayId = utcDayId(nowMs);
  const since7d = nowMs - 7 * MS_PER_DAY;
  const stats = new Map<string, { wakes_today: number; wakes_last_7d: number }>();

  for (const row of rows) {
    const frontmatter =
      row.frontmatter &&
      typeof row.frontmatter === "object" &&
      !Array.isArray(row.frontmatter)
        ? (row.frontmatter as Record<string, unknown>)
        : {};
    if (readFrontmatterString(frontmatter, "type") !== "instruction") {
      continue;
    }
    const credentialName = inferWakeCredentialName(frontmatter);
    if (!credentialName) continue;
    const outcome = readFrontmatterString(frontmatter, "outcome");
    if (!isCountableWakeOutcome(outcome)) continue;

    const triggeredAt =
      readFrontmatterString(frontmatter, "triggered_at") ??
      row.updatedAt.toISOString();
    const triggeredMs = Date.parse(triggeredAt);
    if (!Number.isFinite(triggeredMs)) continue;

    let rowStats = stats.get(credentialName);
    if (!rowStats) {
      rowStats = { wakes_today: 0, wakes_last_7d: 0 };
      stats.set(credentialName, rowStats);
    }
    if (triggeredMs >= since7d) {
      rowStats.wakes_last_7d += 1;
    }
    if (utcDayId(triggeredMs) === todayId) {
      rowStats.wakes_today += 1;
    }
  }

  return stats;
}

export async function countSuccessfulWakesTodayForCredential(
  memoryDb: MemoryDb,
  clientId: string,
  credentialName: string,
  nowMs: number,
): Promise<number> {
  const all = await countWakeStatsByCredentialFromAudit(
    memoryDb,
    clientId,
    nowMs,
  );
  return all.get(credentialName)?.wakes_today ?? 0;
}

export async function executeWakeTargets(
  deps: WakeTargetsDeps,
): Promise<{ targets: WakeTargetRow[] }> {
  const listCredentialsFn = deps.listCredentialsFn ?? listCredentials;
  const credentials = await listCredentialsFn(deps.credentialsDb, deps.clientId);
  const webhookNames = credentials
    .map((row) => row.name)
    .filter((name) => isWebhookWakeCredentialName(name))
    .sort((a, b) => a.localeCompare(b));

  const nowMs = deps.nowMs ?? Date.now();
  const todayId = utcDayId(nowMs);
  const since7d = nowMs - 7 * MS_PER_DAY;
  const rateLimitStore = deps.rateLimitStore ?? createInMemoryWakeRateLimitStore();

  const lastTriggered = await findLastTriggeredByCredential(
    deps.memoryDb,
    deps.clientId,
  );
  const auditStats = await countWakeStatsByCredentialFromAudit(
    deps.memoryDb,
    deps.clientId,
    nowMs,
  );

  return {
    targets: webhookNames.map((credential_name) => {
      const fromAudit = auditStats.get(credential_name);
      const wakesTodayStore = rateLimitStore.countWakesOnUtcDay({
        clientId: deps.clientId,
        credentialName: credential_name,
        dayId: todayId,
      });
      const wakes7dStore = rateLimitStore.countWakesSince({
        clientId: deps.clientId,
        credentialName: credential_name,
        sinceMs: since7d,
      });
      return {
        credential_name,
        last_triggered_at: lastTriggered.get(credential_name) ?? null,
        wakes_today: Math.max(fromAudit?.wakes_today ?? 0, wakesTodayStore),
        wakes_last_7d: Math.max(fromAudit?.wakes_last_7d ?? 0, wakes7dStore),
      };
    }),
  };
}