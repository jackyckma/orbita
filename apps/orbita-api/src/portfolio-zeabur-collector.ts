import {
  collectPortfolioDeployReports,
  defaultCollectPeriod,
  type CollectPortfolioDeployResult,
} from "@orbita/portfolio";
import type { CredentialsDb } from "@orbita/credentials";
import { resolveCredentialSecret } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { getMemoryByKey, upsertMemory, upsertNote } from "@orbita/memory";
import type { SystemCollectorRunner } from "@orbita/harness";
import { OrbitaError, resolveHubClientId } from "@orbita/platform";

/** Vault name for the Coolify API token. The live harness may still say zeabur_api. */
const COOLIFY_CREDENTIAL = "coolify_api";
const RETIRED_ZEABUR_CREDENTIAL = "zeabur_api";

function coolifyBaseUrl(): string {
  return (process.env.COOLIFY_BASE_URL ?? "").trim().replace(/\/+$/, "");
}

/**
 * Instance `COOLIFY_TOKEN` is only the hub tenant's fallback.
 * Any other client must use its own vault row; returning null refuses the env token.
 */
export function coolifyTokenFromEnv(
  clientId: string,
  hubClientId: string,
  source: NodeJS.ProcessEnv = process.env,
): string | null {
  if (clientId !== hubClientId) return null;
  return (source.COOLIFY_TOKEN ?? "").trim().replace(/^Bearer\s+/i, "");
}

/**
 * Resolve the Coolify token. `zeabur_api` (the retired harness default) maps to
 * `coolify_api`. A missing vault row falls through to COOLIFY_TOKEN only for the
 * hub client. Never log the secret. null means this client has no credential and
 * must not see the instance token.
 */
async function resolveCoolifyToken(
  db: CredentialsDb,
  secretsKey: string,
  clientId: string,
  hubClientId: string,
  requestedName: string,
): Promise<string | null> {
  const name =
    requestedName === RETIRED_ZEABUR_CREDENTIAL ? COOLIFY_CREDENTIAL : requestedName;
  try {
    const secret = await resolveCredentialSecret(db, secretsKey, clientId, name);
    return secret.trim().replace(/^Bearer\s+/i, "");
  } catch (err) {
    if (err instanceof OrbitaError && err.status === 404) {
      return coolifyTokenFromEnv(clientId, hubClientId);
    }
    throw err;
  }
}

export function createPortfolioZeaburCollector(deps: {
  credentialsDb: CredentialsDb;
  secretsKey: string;
  memoryDb: MemoryDb;
  memoryEnv: MemoryEnv;
  logger?: {
    info: (obj: object, msg: string) => void;
    warn: (obj: object, msg: string) => void;
  };
}): SystemCollectorRunner {
  const hubClientId = resolveHubClientId({
    ORBITA_HUB_CLIENT_ID: process.env.ORBITA_HUB_CLIENT_ID,
  });
  return async (ctx) => {
    const clientId = ctx.clientId || hubClientId;
    const app = (ctx.config.application ?? {}) as Record<string, unknown>;
    const requestedName =
      typeof app.credential_name === "string" && app.credential_name.trim()
        ? app.credential_name.trim()
        : COOLIFY_CREDENTIAL;
    const periodHours =
      typeof app.period_hours === "number" && app.period_hours > 0
        ? app.period_hours
        : 24;

    const until = ctx.dueAt;
    const since = new Date(until.getTime() - periodHours * 3600 * 1000);
    const period =
      periodHours === 24
        ? defaultCollectPeriod(until)
        : { since: since.toISOString(), until: until.toISOString() };

    if (requestedName === RETIRED_ZEABUR_CREDENTIAL) {
      deps.logger?.warn(
        { harness_id: ctx.harnessId, credential_name: requestedName },
        "deploy collector ignores retired zeabur_api; using coolify_api",
      );
    }

    const token = await resolveCoolifyToken(
      deps.credentialsDb,
      deps.secretsKey,
      clientId,
      hubClientId,
      requestedName,
    );
    if (token === null) {
      const name =
        requestedName === RETIRED_ZEABUR_CREDENTIAL
          ? COOLIFY_CREDENTIAL
          : requestedName;
      deps.logger?.warn(
        { harness_id: ctx.harnessId, client_id: clientId, credential_name: name },
        "deploy collector refused instance COOLIFY_TOKEN for a non-hub client",
      );
      return {
        ok: false,
        error: `Credential not found: ${name}`,
      };
    }

    const result: CollectPortfolioDeployResult =
      await collectPortfolioDeployReports({
        clientId,
        period,
        token,
        baseUrl: coolifyBaseUrl(),
        putNote: async (input) => {
          const note = await upsertNote(
            deps.memoryDb,
            clientId,
            input,
            deps.memoryEnv,
          );
          return { id: note.id };
        },
        previousAskForProject: async (slug) => {
          const key = `portfolio/${slug}/deploy/last_ask`;
          const content = await getMemoryByKey(deps.memoryDb, clientId, key);
          return content && content.trim() ? content.trim() : null;
        },
      });

    for (const report of result.reports) {
      const ask =
        report.sections.find((s) => s.id === "ask")?.body?.trim() || "none";
      await upsertMemory(
        deps.memoryDb,
        clientId,
        `portfolio/${report.project}/deploy/last_ask`,
        ask,
        deps.memoryEnv,
      );
    }

    deps.logger?.info(
      {
        harness_id: ctx.harnessId,
        notes: result.noteIds.length,
        failures: result.failures.length,
        skipped: result.skipped.length,
        projects: result.reports.map((r) => ({
          project: r.project,
          status: r.status,
          sha_confidence: r.sha_confidence,
        })),
      },
      "portfolio deploy collect finished",
    );

    if (result.noteIds.length === 0) {
      return {
        ok: false,
        error:
          result.failures[0]?.error ??
          "portfolio deploy collect produced no notes",
      };
    }
    return {
      ok: true,
      detail: `notes=${result.noteIds.length}; failures=${result.failures.length}; skipped=${result.skipped.length}`,
    };
  };
}
