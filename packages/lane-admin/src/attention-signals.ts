import { deriveApiKeyState, isApiKeyUnlabelled } from "@orbita/auth";
import type { AdminDb } from "./settings.js";
import type {
  AttentionApiKey,
  AttentionCredential,
  AttentionSignals,
  BudgetSpend,
  FailingRun,
  InactivePrincipal,
  SuspendedKeyRef,
} from "./insights.js";

/** Chat default matches apps/orbita-api chat budget. Assist default matches lane-assist. */
const DEFAULT_CHAT_BUDGET_EUR = 20;
const DEFAULT_ASSIST_BUDGET_EUR = 5;

export type AttentionLoadOptions = {
  now?: Date;
  chatBudgetEur?: number;
  assistBudgetEur?: number;
};

function toIso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function asDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function budgetFromEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value;
}

function monthKey(now: Date): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${now.getUTCFullYear()}-${month}`;
}

function countOf(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function taskKind(task: unknown): string {
  if (task && typeof task === "object") {
    const row = task as { kind?: unknown; type?: unknown };
    if (typeof row.kind === "string" && row.kind.trim()) return row.kind.trim();
    if (typeof row.type === "string" && row.type.trim()) return row.type.trim();
  }
  return "job";
}

/** Missing optional tables (principals, audit, oauth key column) are empty, not fatal. */
function isMissingRelation(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("code" in err)) return false;
  const code = String((err as { code: unknown }).code);
  return code === "42P01" || code === "42703";
}

async function optionalQuery<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isMissingRelation(err)) return fallback;
    throw err;
  }
}

/**
 * Read-only signal collection for the attention panel.
 * Selects names, prefixes, counts, and timestamps only — never secret
 * ciphertext, key hashes, or token hashes.
 */
export async function loadAttentionSignals(
  adminDb: AdminDb,
  options: AttentionLoadOptions = {},
): Promise<AttentionSignals> {
  const now = options.now ?? new Date();
  const since24 = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const since7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const month = monthKey(now);
  const chatBudget =
    options.chatBudgetEur ??
    budgetFromEnv(process.env.ORBITA_CHAT_MONTHLY_BUDGET_EUR, DEFAULT_CHAT_BUDGET_EUR);
  const assistBudget =
    options.assistBudgetEur ??
    budgetFromEnv(process.env.ORBITA_ASSIST_MONTHLY_BUDGET_EUR, DEFAULT_ASSIST_BUDGET_EUR);

  const credentials = await loadCredentials(adminDb);
  const apiKeys = await loadApiKeys(adminDb, now);
  const failures = await loadFailureCounts(adminDb, since24, since7);
  const failingRuns = await loadFailingRuns(adminDb, since7);
  const budgets = await loadBudgets(adminDb, month, chatBudget, assistBudget);
  const wouldDeny = await optionalQuery(() => loadWouldDeny(adminDb, since7), 0);
  const principals = await optionalQuery(() => loadInactivePrincipals(adminDb), []);
  const suspendedRefs = await loadSuspendedKeyRefs(adminDb);

  return {
    credentials,
    api_keys: apiKeys,
    suspended_key_refs: suspendedRefs,
    failing_runs: failingRuns,
    tool_failures_24h: failures.tool_24h,
    tool_failures_prior_6d: failures.tool_prior,
    failover_turns_24h: failures.failover_24h,
    failover_turns_prior_6d: failures.failover_prior,
    budgets,
    would_deny_7d: wouldDeny,
    inactive_principals: principals,
  };
}

async function loadCredentials(adminDb: AdminDb): Promise<AttentionCredential[]> {
  const rows = await adminDb.sql<
    { client_id: string; name: string; expires_at: Date | string | null }[]
  >`
    SELECT client_id, name, expires_at
    FROM credentials
    WHERE expires_at IS NOT NULL
  `;
  return rows.map((row) => ({
    client_id: row.client_id,
    name: row.name,
    expires_at: toIso(row.expires_at),
  }));
}

async function loadApiKeys(adminDb: AdminDb, now: Date): Promise<AttentionApiKey[]> {
  const rows = await adminDb.sql<
    {
      key_prefix: string;
      label: string | null;
      created_at: Date | string;
      expires_at: Date | string | null;
      suspended_at: Date | string | null;
      revoked_at: Date | string | null;
      last_seen_at: Date | string | null;
    }[]
  >`
    SELECT k.key_prefix,
           k.label,
           k.created_at,
           k.expires_at,
           k.suspended_at,
           k.revoked_at,
           (
             SELECT MAX(rl.window_start)
             FROM rate_limit_counters rl
             WHERE rl.key_id = k.id AND rl.count > 0
           ) AS last_seen_at
    FROM api_keys k
  `;
  return rows.map((row) => {
    const state = deriveApiKeyState(
      {
        revokedAt: asDate(row.revoked_at),
        suspendedAt: asDate(row.suspended_at),
        expiresAt: asDate(row.expires_at),
      } as Parameters<typeof deriveApiKeyState>[0],
      now,
    );
    return {
      key_prefix: row.key_prefix,
      label: row.label,
      unlabelled: isApiKeyUnlabelled(row.label),
      state,
      created_at: toIso(row.created_at) ?? now.toISOString(),
      last_seen_at: toIso(row.last_seen_at),
    };
  });
}

async function loadFailureCounts(
  adminDb: AdminDb,
  since24: string,
  since7: string,
): Promise<{
  tool_24h: number;
  tool_prior: number;
  failover_24h: number;
  failover_prior: number;
}> {
  const [tools] = await adminDb.sql<
    { recent: number; prior: number }[]
  >`
    SELECT COUNT(*) FILTER (WHERE created_at >= ${since24}::timestamptz)::int AS recent,
           COUNT(*) FILTER (
             WHERE created_at >= ${since7}::timestamptz
               AND created_at < ${since24}::timestamptz
           )::int AS prior
    FROM trajectory_events
    WHERE event_type = 'tool_call_complete'
      AND payload->>'success' = 'false'
      AND created_at >= ${since7}::timestamptz
  `;
  const [failover] = await adminDb.sql<
    { recent: number; prior: number }[]
  >`
    SELECT COUNT(*) FILTER (WHERE created_at >= ${since24}::timestamptz)::int AS recent,
           COUNT(*) FILTER (
             WHERE created_at >= ${since7}::timestamptz
               AND created_at < ${since24}::timestamptz
           )::int AS prior
    FROM messages
    WHERE role = 'assistant'
      AND execution_meta->>'failover_occurred' = 'true'
      AND created_at >= ${since7}::timestamptz
  `;
  return {
    tool_24h: countOf(tools?.recent),
    tool_prior: countOf(tools?.prior),
    failover_24h: countOf(failover?.recent),
    failover_prior: countOf(failover?.prior),
  };
}

async function loadFailingRuns(
  adminDb: AdminDb,
  since7: string,
): Promise<FailingRun[]> {
  const harnessRows = await adminDb.sql<
    { name: string; client_id: string; collector: string | null }[]
  >`
    SELECT DISTINCT ON (h.id)
           h.name,
           h.client_id,
           NULLIF(BTRIM(h.config #>> '{application,collector}'), '') AS collector
    FROM harness_runs r
    JOIN harnesses h ON h.id = r.harness_id
    WHERE r.status = 'failed'
      AND r.started_at >= ${since7}::timestamptz
    ORDER BY h.id, r.started_at DESC
  `;
  const runs: FailingRun[] = harnessRows.map((row) => ({
    kind: row.collector ? "collector" : "harness",
    name: row.collector || row.name,
    client_id: row.client_id,
  }));

  const cronRows = await adminDb.sql<
    { client_id: string; task: Record<string, unknown> | null }[]
  >`
    SELECT client_id, task
    FROM session_jobs
    WHERE enabled IS TRUE
      AND next_run_at IS NOT NULL
      AND next_run_at < now() - interval '2 hours'
    ORDER BY next_run_at ASC
  `;
  for (const row of cronRows) {
    runs.push({
      kind: "cron",
      name: taskKind(row.task),
      client_id: row.client_id,
    });
  }
  return runs;
}

async function loadBudgets(
  adminDb: AdminDb,
  month: string,
  chatBudget: number,
  assistBudget: number,
): Promise<BudgetSpend[]> {
  const [row] = await adminDb.sql<{ chat_eur: number; assist_eur: number }[]>`
    SELECT COALESCE(SUM(eur) FILTER (WHERE source = 'chat'), 0)::float8 AS chat_eur,
           COALESCE(SUM(eur) FILTER (WHERE source LIKE 'assist:%'), 0)::float8 AS assist_eur
    FROM usage_ledger
    WHERE month = ${month}
  `;
  return [
    { name: "chat", spent_eur: Number(row?.chat_eur ?? 0) || 0, budget_eur: chatBudget },
    { name: "assist", spent_eur: Number(row?.assist_eur ?? 0) || 0, budget_eur: assistBudget },
  ];
}

async function loadWouldDeny(adminDb: AdminDb, since7: string): Promise<number> {
  const [row] = await adminDb.sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n
    FROM agent_audit
    WHERE decision = 'would-deny'
      AND at >= ${since7}::timestamptz
  `;
  return countOf(row?.n);
}

async function loadInactivePrincipals(adminDb: AdminDb): Promise<InactivePrincipal[]> {
  const rows = await adminDb.sql<
    { name: string; client_id: string; status: string }[]
  >`
    SELECT name, client_id, status
    FROM agent_principals
    WHERE status <> 'active'
    ORDER BY status, name
  `;
  return rows.map((row) => ({
    name: row.name,
    client_id: row.client_id,
    status: row.status,
  }));
}

async function loadSuspendedKeyRefs(adminDb: AdminDb): Promise<SuspendedKeyRef[]> {
  type RefRow = {
    id: string;
    key_prefix: string;
    label: string | null;
    n: number;
  };
  const principals = await optionalQuery(
    () =>
      adminDb.sql<RefRow[]>`
        SELECT k.id::text AS id,
               k.key_prefix,
               k.label,
               COUNT(*)::int AS n
        FROM api_keys k
        JOIN agent_principals p ON p.bound_api_key_id = k.id::text
        WHERE k.suspended_at IS NOT NULL
          AND k.revoked_at IS NULL
        GROUP BY k.id, k.key_prefix, k.label
      `,
    [] as RefRow[],
  );
  const oauth = await optionalQuery(
    () =>
      adminDb.sql<RefRow[]>`
        SELECT k.id::text AS id,
               k.key_prefix,
               k.label,
               COUNT(*)::int AS n
        FROM api_keys k
        JOIN oauth_refresh_tokens t ON t.api_key_id = k.id::text
        WHERE k.suspended_at IS NOT NULL
          AND k.revoked_at IS NULL
          AND t.revoked_at IS NULL
          AND t.expires_at > now()
        GROUP BY k.id, k.key_prefix, k.label
      `,
    [] as RefRow[],
  );

  const map = new Map<string, SuspendedKeyRef>();
  for (const row of principals) {
    map.set(row.id, {
      key_prefix: row.key_prefix,
      label: row.label,
      principals: countOf(row.n),
      oauth_tokens: 0,
    });
  }
  for (const row of oauth) {
    const existing = map.get(row.id);
    if (existing) {
      existing.oauth_tokens = countOf(row.n);
    } else {
      map.set(row.id, {
        key_prefix: row.key_prefix,
        label: row.label,
        principals: 0,
        oauth_tokens: countOf(row.n),
      });
    }
  }
  return [...map.values()];
}
