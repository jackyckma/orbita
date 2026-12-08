import postgres from "postgres";
import {
  commitExecutorPatch,
  parseExecutorRecord,
  type ExecutorRecord,
  type ExecutorRevision,
  type ExecutorStore,
} from "@orbita/portfolio";

type RecordRow = { record: unknown };
type RevisionRow = {
  executor_id: string;
  before: unknown;
  after: unknown;
  actor: string;
  created_at: Date | string;
};

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("executor revision payload must be an object");
  }
  return value as Record<string, unknown>;
}

function revisionFromRow(row: RevisionRow): ExecutorRevision {
  if (row.actor !== "hub") {
    throw new Error(`unexpected executor revision actor ${row.actor}`);
  }
  const at =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString();
  return {
    executor_id: row.executor_id,
    before: asObject(row.before),
    after: asObject(row.after),
    actor: "hub",
    at,
  };
}

export type PostgresExecutorStore = ExecutorStore & {
  close(): Promise<void>;
};

export function createPostgresExecutorStore(databaseUrl: string): PostgresExecutorStore {
  const sql = postgres(databaseUrl, { max: 1 });
  return {
    async listRecords(clientId) {
      const rows = await sql<RecordRow[]>`
        SELECT record FROM executor_capabilities
        WHERE client_id = ${clientId}
        ORDER BY executor_id ASC
      `;
      return rows.map((row) => parseExecutorRecord(row.record));
    },
    async history(clientId, executorId, limit = 20) {
      const rows = await sql<RevisionRow[]>`
        SELECT executor_id, before, after, actor, created_at
        FROM executor_capability_revisions
        WHERE client_id = ${clientId} AND executor_id = ${executorId}
        ORDER BY created_at DESC
        LIMIT ${limit}
      `;
      return rows.map(revisionFromRow);
    },
    async update(clientId, executorId, patch) {
      // Lock covers the read. Patching a snapshot outside this transaction
      // would let a later full-row write drop the other caller's fields.
      return sql.begin(async (tx) => {
        const lockKey = `${clientId}\n${executorId}`;
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
        const rows = await tx<RecordRow[]>`
          SELECT record FROM executor_capabilities
          WHERE client_id = ${clientId} AND executor_id = ${executorId}
        `;
        const stored = rows[0] ? [parseExecutorRecord(rows[0].record)] : [];
        const applied = commitExecutorPatch(clientId, stored, executorId, patch);
        if (!applied.ok) return applied;
        const at = new Date().toISOString();
        const record = applied.executor;
        await tx`
          INSERT INTO executor_capabilities (client_id, executor_id, record, updated_at)
          VALUES (${clientId}, ${record.id}, ${tx.json(record as unknown as postgres.JSONValue)}, ${at}::timestamptz)
          ON CONFLICT (client_id, executor_id)
          DO UPDATE SET record = EXCLUDED.record, updated_at = EXCLUDED.updated_at
        `;
        await tx`
          INSERT INTO executor_capability_revisions
            (client_id, executor_id, before, after, actor, created_at)
          VALUES (
            ${clientId},
            ${record.id},
            ${tx.json(applied.before as postgres.JSONValue)},
            ${tx.json(applied.after as postgres.JSONValue)},
            ${"hub"},
            ${at}::timestamptz
          )
        `;
        const revision: ExecutorRevision = {
          executor_id: record.id,
          before: applied.before,
          after: applied.after,
          actor: "hub",
          at,
        };
        return { ok: true as const, executor: record, revision };
      });
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}

export type { ExecutorRecord };
