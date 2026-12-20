import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  createErrorHandler,
  createLogger,
  requestIdMiddleware,
} from "@orbita/platform";
import { createAdminAuthMiddleware } from "./middleware.js";
import { createAdminDbRoutes } from "./db-routes.js";
import {
  buildPgDumpArgs,
  PG_DUMP_SECRET_TABLE_DATA_EXCLUDES,
  spawnPgDump,
  type PgDumpSpawner,
} from "./pg-dump.js";
import { parsePgConnection } from "./pg-connection.js";

function fakeChild(stdout: PassThrough, stderr = new PassThrough()) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn();
  return child;
}

function testAdminApp(databaseUrl: string, spawner: PgDumpSpawner) {
  const app = new OpenAPIHono();
  const logger = createLogger("test");
  app.onError(createErrorHandler(logger));
  app.use("*", requestIdMiddleware);
  app.use("*", createAdminAuthMiddleware("test-admin-token", "test-secrets-key-32chars!!!!"));
  app.route("/", createAdminDbRoutes({ databaseUrl, pgDumpSpawner: spawner }));
  return app;
}

describe("pg_dump export helpers", () => {
  it("parses postgres URL without logging password in argv", () => {
    const conn = parsePgConnection("postgresql://orbita:secret%40pw@db.internal:5433/orbita");
    expect(conn.host).toBe("db.internal");
    expect(conn.port).toBe("5433");
    expect(conn.user).toBe("orbita");
    expect(conn.database).toBe("orbita");
    expect(conn.password).toBe("secret@pw");
    const args = buildPgDumpArgs(conn, { includeSecrets: false });
    expect(args).not.toContain("secret@pw");
    expect(args).not.toContain("postgresql://");
    for (const table of PG_DUMP_SECRET_TABLE_DATA_EXCLUDES) {
      expect(args).toContain(`--exclude-table-data=${table}`);
    }
  });

  it("omits secret table excludes when includeSecrets is true", () => {
    const conn = parsePgConnection("postgresql://u:p@localhost:5432/orbita");
    const args = buildPgDumpArgs(conn, { includeSecrets: true });
    expect(args.filter((a) => a.startsWith("--exclude-table-data"))).toHaveLength(0);
  });

  it("spawnPgDump uses spawn argv and PGPASSWORD env", () => {
    const spawner = vi.fn(() => fakeChild(new PassThrough())) as unknown as PgDumpSpawner;
    const conn = parsePgConnection("postgresql://orbita:pw@localhost:5432/orbita");
    spawnPgDump(spawner, conn, { includeSecrets: false, binary: "pg_dump" });
    expect(spawner).toHaveBeenCalledOnce();
    const call0 = (spawner as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const binary = call0?.[0] as string;
    const args = call0?.[1] as string[];
    const options = call0?.[2] as { env?: NodeJS.ProcessEnv };
    expect(binary).toBe("pg_dump");
    expect(args[0]).toBe("-Fc");
    expect(options.env?.PGPASSWORD).toBe("pw");
    expect(JSON.stringify(args)).not.toContain("postgresql://");
  });
});

describe("GET /db/export", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated callers", async () => {
    const spawner = vi.fn() as unknown as PgDumpSpawner;
    const app = testAdminApp("postgresql://u:p@localhost:5432/orbita", spawner);
    const res = await app.request("http://localhost/db/export");
    expect(res.status).toBe(403);
    expect((spawner as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("rejects caller API key style Authorization without admin token", async () => {
    const spawner = vi.fn() as unknown as PgDumpSpawner;
    const app = testAdminApp("postgresql://u:p@localhost:5432/orbita", spawner);
    const res = await app.request("http://localhost/db/export", {
      headers: {
        Authorization: "Bearer orb_fake_key",
        "x-orbita-client-id": "test-client",
      },
    });
    expect(res.status).toBe(403);
    expect((spawner as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("streams pg_dump stdout with secret tables excluded by default", async () => {
    vi.useRealTimers();
    const stdout = new PassThrough();
    const spawnerMock = vi.fn(() => {
      const child = fakeChild(stdout);
      stdout.on("end", () => child.emit("close", 0));
      queueMicrotask(() => stdout.end(Buffer.from("PGDMP")));
      return child;
    });
    const spawner = spawnerMock as unknown as PgDumpSpawner;
    const app = testAdminApp("postgresql://u:p@localhost:5432/orbita", spawner);
    const res = await app.request("http://localhost/db/export", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.toString("utf8")).toBe("PGDMP");
    expect(spawnerMock).toHaveBeenCalled();
    const streamArgs = (spawnerMock.mock.calls[0] as unknown as [string, string[]])[1];
    expect(streamArgs).toContain("--exclude-table-data=public.credentials");
    expect(streamArgs).toContain("--exclude-table-data=public.api_keys");
    expect(streamArgs).toContain("--exclude-table-data=public.device_auth_requests");
  });

  it("requires passphrase when include_secrets=true", async () => {
    const spawner = vi.fn() as unknown as PgDumpSpawner;
    const spawnerMock = spawner as unknown as ReturnType<typeof vi.fn>;
    const app = testAdminApp("postgresql://u:p@localhost:5432/orbita", spawner);
    const res = await app.request("http://localhost/db/export?include_secrets=true", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(400);
    expect(spawnerMock).not.toHaveBeenCalled();
  });

  it("returns encrypted prefix when include_secrets and passphrase set", async () => {
    vi.useRealTimers();
    const stdout = new PassThrough();
    const spawnerMock = vi.fn(() => {
      const child = fakeChild(stdout);
      stdout.on("end", () => {
        child.emit("close", 0);
      });
      queueMicrotask(() => stdout.end(Buffer.from("secret-dump-bytes")));
      return child;
    });
    const spawner = spawnerMock as unknown as PgDumpSpawner;
    const app = testAdminApp("postgresql://u:p@localhost:5432/orbita", spawner);
    const res = await app.request(
      "http://localhost/db/export?include_secrets=true",
      {
        headers: {
          "x-orbita-admin-token": "test-admin-token",
          "x-orbita-export-passphrase": "long-enough-pass",
        },
      },
    );
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 9).toString("utf8")).toBe("ORBEDUMP1");
    expect(spawnerMock).toHaveBeenCalled();
    const secretArgs = (spawnerMock.mock.calls[0] as unknown as [string, string[]])[1];
    expect(secretArgs.some((a) => a.startsWith("--exclude-table-data"))).toBe(false);
  });
});