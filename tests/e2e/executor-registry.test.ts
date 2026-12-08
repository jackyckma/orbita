import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createLogger } from "../../packages/lane-platform/dist/index.js";
import { createPostgresExecutorStore } from "../../apps/orbita-api/dist/executor-store.js";
import { seedExecutors } from "../../packages/lane-portfolio/dist/index.js";

const runE2e = process.env.E2E_TIER_A === "1" && process.env.DATABASE_URL;
const databaseUrl = process.env.DATABASE_URL ?? "";

describe.skipIf(!runE2e).sequential("executor registry (tier A)", () => {
  const sql = postgres(databaseUrl, { max: 1 });
  const store = createPostgresExecutorStore(databaseUrl);
  const logger = createLogger("test");
  const clientId = "e2e-executor-registry";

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

  it("appends hub history and serves the stored row over the seed", async () => {
    const seed = seedExecutors("personal-jacky").find((row) => row.id === "grok-bot");
    expect(seed?.status).toBe("planned");
    if (!seed) return;
    const next = { ...seed, status: "active" as const };
    const saved = await store.save(clientId, next, {
      executor_id: next.id,
      before: { status: "planned" },
      after: { status: "active" },
      actor: "hub",
    });
    expect(saved.actor).toBe("hub");
    const listed = await store.listRecords(clientId);
    expect(listed).toEqual([next]);
    const history = await store.history(clientId, "grok-bot");
    expect(history).toHaveLength(1);
    expect(history[0]?.before).toEqual({ status: "planned" });
    expect(history[0]?.after).toEqual({ status: "active" });
  });
});
