import postgres from "postgres";

const ENSURE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS "admin_audit" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "action" text NOT NULL,
  "actor" text NOT NULL,
  "archive_bytes" bigint,
  "outcome" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "admin_audit_created_at_idx" ON "admin_audit" ("created_at" DESC);
`;

export type AdminAuditInsert = {
  action: string;
  actor: string;
  archiveBytes: number | null;
  outcome: "success" | "failed";
};

export async function ensureAdminAuditTable(databaseUrl: string): Promise<void> {
  const client = postgres(databaseUrl, { max: 1 });
  try {
    await client.unsafe(ENSURE_TABLE_SQL);
  } finally {
    await client.end({ timeout: 5 });
  }
}

export async function appendAdminAuditRow(
  databaseUrl: string,
  row: AdminAuditInsert,
): Promise<void> {
  const client = postgres(databaseUrl, { max: 1 });
  try {
    await client.unsafe(ENSURE_TABLE_SQL);
    await client`
      INSERT INTO admin_audit (action, actor, archive_bytes, outcome)
      VALUES (${row.action}, ${row.actor}, ${row.archiveBytes}, ${row.outcome})
    `;
  } finally {
    await client.end({ timeout: 5 });
  }
}