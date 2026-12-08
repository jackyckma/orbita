import postgres from "postgres";
import {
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
    async save(clientId, record, revision) {
      if (revision.actor !== "hub") {
        throw new Error("executor updates are hub-only");
      }
      if (revision.executor_id !== record.id) {
        throw new Error("revision executor_id must match the record");
      }
      const at = revision.at ?? new Date().toISOString();
      await sql.begin(async (tx) => {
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
            ${tx.json(revision.before as postgres.JSONValue)},
            ${tx.json(revision.after as postgres.JSONValue)},
            ${"hub"},
            ${at}::timestamptz
          )
        `;
      });
      return {
        executor_id: record.id,
        before: revision.before,
        after: revision.after,
        actor: "hub" as const,
        at,
      };
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}

export type { ExecutorRecord };
