import { listCredentials } from "@orbita/credentials";
import type { CredentialsDb } from "@orbita/credentials";
import { schema, type MemoryDb } from "@orbita/memory";
import { desc, eq } from "drizzle-orm";
import { isWebhookWakeCredentialName } from "./wake-rate-limit.js";

const { notes } = schema;

export type WakeTargetsDeps = {
  clientId: string;
  credentialsDb: CredentialsDb;
  memoryDb: MemoryDb;
  listCredentialsFn?: typeof listCredentials;
};

export type WakeTargetRow = {
  credential_name: string;
  last_triggered_at: string | null;
};

function readFrontmatterString(
  frontmatter: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = frontmatter[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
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
    let credentialName = readFrontmatterString(frontmatter, "credential_name");
    if (!credentialName) {
      const lane = readFrontmatterString(frontmatter, "lane");
      const project = readFrontmatterString(frontmatter, "project") ?? "orbita";
      if (lane) {
        credentialName = `cursor_webhook_${project}_${lane}`;
      }
    }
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

export async function executeWakeTargets(
  deps: WakeTargetsDeps,
): Promise<{ targets: WakeTargetRow[] }> {
  const listCredentialsFn = deps.listCredentialsFn ?? listCredentials;
  const credentials = await listCredentialsFn(deps.credentialsDb, deps.clientId);
  const webhookNames = credentials
    .map((row) => row.name)
    .filter((name) => isWebhookWakeCredentialName(name))
    .sort((a, b) => a.localeCompare(b));

  const lastTriggered = await findLastTriggeredByCredential(
    deps.memoryDb,
    deps.clientId,
  );

  return {
    targets: webhookNames.map((credential_name) => ({
      credential_name,
      last_triggered_at: lastTriggered.get(credential_name) ?? null,
    })),
  };
}