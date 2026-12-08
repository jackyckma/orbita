import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "../../packages/lane-platform/dist/index.js";
import { seedExecutors } from "../../packages/lane-portfolio/dist/index.js";

const runE2e = process.env.E2E_TIER_A === "1" && process.env.DATABASE_URL;
const databaseUrl = process.env.DATABASE_URL ?? "";

describe.skipIf(!runE2e).sequential("executor registry (tier A)", () => {
  // The app dist is only built in the e2e job, so load it lazily (like runMigrations below).
  let sql: ReturnType<typeof postgres>;
  let createStore: (url: string) => typeof store;
  let store: Awaited<
    ReturnType<
      (typeof import("../../apps/orbita-api/dist/executor-store.js"))["createPostgresExecutorStore"]
    >
  >;

  beforeAll(async () => {
    const { createPostgresExecutorStore } = await import(
      "../../apps/orbita-api/dist/executor-store.js"
    );
    createStore = createPostgresExecutorStore;
    sql = postgres(databaseUrl, { max: 1 });
    store = createStore(databaseUrl);
  });
  const logger = createLogger("test");
  const clientId = "personal-jacky";

  afterAll(async () => {
    await sql`DELETE FROM executor_capability_revisions WHERE client_id = ${clientId}`;
    await sql`DELETE FROM executor_capabilities WHERE client_id = ${clientId}`;
    await sql.end({ timeout: 5 });
    await store.close();
  });

  it("keeps executor tables after init.sql is applied twice", async () => {
    const { runMigrations } = await import("../../apps/orbita-api/dist/migrate.js");
    await runMigrations(databaseUrl, logger);
    await runMigrations(databaseUrl, logger);
    const rows = await sql`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('executor_capabilities', 'executor_capability_revisions')
      ORDER BY table_name
    `;
    expect(rows.map((row) => row.table_name)).toEqual([
      "executor_capabilities",
      "executor_capability_revisions",
    ]);
  });

  it("applies a later patch on the stored row and keeps the earlier field", async () => {
    const seed = seedExecutors(clientId).find((row) => row.id === "grok-bot");
    expect(seed?.status).toBe("planned");
    const first = await store.update(clientId, "grok-bot", { status: "active" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.revision.before).toEqual({ status: "planned" });
    expect(first.revision.after).toEqual({ status: "active" });
    const second = await store.update(clientId, "grok-bot", { notes: "kept with status" });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.revision.after).toEqual({ notes: "kept with status" });
    expect(second.revision.before.status).toBeUndefined();
    const listed = await store.listRecords(clientId);
    expect(listed.find((row) => row.id === "grok-bot")).toMatchObject({
      status: "active",
      notes: "kept with status",
    });
  });

  it("keeps both fields when two updates run at the same time", async () => {
    const other = createStore(databaseUrl);
    const note = "concurrent note from e2e";
    try {
      const [statusResult, notesResult] = await Promise.all([
        store.update(clientId, "cursor-cloud-agents", { status: "disabled" }),
        other.update(clientId, "cursor-cloud-agents", { notes: note }),
      ]);
      expect(statusResult.ok).toBe(true);
      expect(notesResult.ok).toBe(true);
      const listed = await store.listRecords(clientId);
      expect(listed.find((row) => row.id === "cursor-cloud-agents")).toMatchObject({
        status: "disabled",
        notes: note,
      });
      const history = await store.history(clientId, "cursor-cloud-agents");
      expect(history).toHaveLength(2);
      const statusRev = history.find((row) => "status" in row.after);
      const notesRev = history.find((row) => "notes" in row.after);
      expect(statusRev?.after).toEqual({ status: "disabled" });
      expect(notesRev?.after).toEqual({ notes: note });
    } finally {
      await other.close();
    }
  });
});
