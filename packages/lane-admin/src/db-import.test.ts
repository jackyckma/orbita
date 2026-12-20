import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  createErrorHandler,
  createLogger,
  requestIdMiddleware,
} from "@orbita/platform";
import { createAdminAuthMiddleware } from "./middleware.js";
import { createAdminDbRoutes } from "./db-routes.js";
import type { PgDumpSpawner } from "./pg-dump.js";
import type { PgCliSpawner } from "./pg-restore.js";
import {
  isDbRestoreMaintenance,
  setDbRestoreMaintenance,
} from "./maintenance.js";
import {
  expectedRestoreConfirm,
  runDbImport,
  validateRestoreConfirm,
} from "./db-import.js";
import { archiveIncludesSecretTableData } from "./pg-restore.js";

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

const SAMPLE_TOC = `
;
; Table TOC
5335; 2606 16385 TABLE public sessions orbita
5336; 2606 16386 TABLE public messages orbita
5337; 2606 16387 TABLE public api_keys orbita
5338; 2606 16388 TABLE public credentials orbita
5339; 2606 16389 TABLE public notes orbita
`.trim();

describe("restore confirm", () => {
  it("requires RESTORE <db-name>", () => {
    expect(validateRestoreConfirm("RESTORE orbita", "orbita")).toEqual({ ok: true });
    expect(validateRestoreConfirm("nope", "orbita").ok).toBe(false);
    expect(expectedRestoreConfirm("orbita")).toBe("RESTORE orbita");
  });
});

describe("archive secret detection", () => {
  it("detects TABLE DATA for credentials", () => {
    const withSecrets = `${SAMPLE_TOC}\n6000; 0 0 TABLE DATA public credentials orbita\n`;
    expect(archiveIncludesSecretTableData(withSecrets)).toBe(true);
    expect(archiveIncludesSecretTableData(SAMPLE_TOC)).toBe(false);
  });
});

describe("POST /db/import", () => {
  let backupDir: string;

  beforeEach(async () => {
    setDbRestoreMaintenance(false);
    backupDir = await mkdtemp(join(tmpdir(), "orbita-import-test-"));
  });

  afterEach(async () => {
    setDbRestoreMaintenance(false);
    await rm(backupDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function buildSpawners(options: { listFails?: boolean; restoreFails?: boolean }) {
    const pgDumpSpawner = vi.fn(() => {
      const out = new PassThrough();
      const child = fakeChild(out);
      queueMicrotask(() => child.emit("close", 0));
      return child;
    }) as unknown as PgDumpSpawner;

    const pgCliSpawner = vi.fn((binary: string, args: readonly string[]) => {
      const out = new PassThrough();
      const child = fakeChild(out);
      if (args.includes("--list")) {
        queueMicrotask(() => {
          if (options.listFails) {
            child.emit("close", 1);
            return;
          }
          out.end(`${SAMPLE_TOC}\n`);
          child.emit("close", 0);
        });
      } else {
        queueMicrotask(() => {
          if (options.restoreFails) child.emit("close", 1);
          else child.emit("close", 0);
        });
      }
      return child;
    }) as unknown as PgCliSpawner;

    return { pgDumpSpawner, pgCliSpawner };
  }

  function testAdminApp(spawners: ReturnType<typeof buildSpawners>) {
    const app = new OpenAPIHono();
    const logger = createLogger("test");
    app.onError(createErrorHandler(logger));
    app.use("*", requestIdMiddleware);
    app.use("*", createAdminAuthMiddleware("test-admin-token", "test-secrets-key-32chars!!!!"));
    app.route(
      "/",
      createAdminDbRoutes({
        databaseUrl: "postgresql://u:p@localhost:5432/orbita",
        backupDir,
        importMaxBytes: 64,
        pgDumpSpawner: spawners.pgDumpSpawner,
        pgCliSpawner: spawners.pgCliSpawner,
        runMigrations: vi.fn(async () => {}),
      }),
    );
    return app;
  }

  async function multipartImport(app: OpenAPIHono, confirm: string, bytes: Buffer) {
    const form = new FormData();
    form.set("confirm", confirm);
    form.set("archive", new File([bytes], "backup.dump", { type: "application/octet-stream" }));
    return app.request("http://localhost/db/import", {
      method: "POST",
      headers: { "x-orbita-admin-token": "test-admin-token" },
      body: form,
    });
  }

  it("rejects mismatched confirm before spawning pg tools", async () => {
    const spawners = buildSpawners({});
    const app = testAdminApp(spawners);
    const res = await multipartImport(app, "RESTORE wrong", Buffer.from("x"));
    expect(res.status).toBe(400);
    expect(spawners.pgCliSpawner).not.toHaveBeenCalled();
    expect(isDbRestoreMaintenance()).toBe(false);
  });

  it("returns 413 when upload exceeds max bytes", async () => {
    const spawners = buildSpawners({});
    const app = testAdminApp(spawners);
    const res = await multipartImport(app, "RESTORE orbita", Buffer.alloc(128, 1));
    expect(res.status).toBe(413);
    expect(isDbRestoreMaintenance()).toBe(false);
  });

  it("clears maintenance mode when restore fails", async () => {
    const spawners = buildSpawners({ restoreFails: true });
    const app = testAdminApp(spawners);
    const res = await multipartImport(app, "RESTORE orbita", Buffer.from("tiny"));
    expect(res.status).toBe(500);
    expect(isDbRestoreMaintenance()).toBe(false);
  });
});

describe("runDbImport maintenance flag", () => {
  it("is cleared after thrown list validation", async () => {
    const backupDir = await mkdtemp(join(tmpdir(), "orbita-import-run-"));
    try {
      setDbRestoreMaintenance(false);
      const pgCliSpawner = vi.fn(() => {
        const child = fakeChild(new PassThrough());
        queueMicrotask(() => child.emit("close", 1));
        return child;
      }) as unknown as PgCliSpawner;
      const pgDumpSpawner = vi.fn(() => fakeChild(new PassThrough())) as unknown as PgDumpSpawner;

      const result = await runDbImport({
        deps: {
          databaseUrl: "postgresql://u:p@localhost:5432/orbita",
          backupDir,
          importMaxBytes: 4096,
          pgDumpSpawner,
          pgCliSpawner,
          runMigrations: async () => {},
        },
        confirm: "RESTORE orbita",
        uploadStream: Readable.from([Buffer.from("abc")]),
        actor: "test",
      });
      expect(result.ok).toBe(false);
      expect(isDbRestoreMaintenance()).toBe(false);
    } finally {
      await rm(backupDir, { recursive: true, force: true });
    }
  });
});