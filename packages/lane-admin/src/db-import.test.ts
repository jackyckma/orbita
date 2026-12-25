import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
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
import {
  archiveIncludesSecretTableData,
  buildPgRestoreArgs,
  type PgCliSpawner,
} from "./pg-restore.js";
import {
  createMaintenanceWriteBlockMiddleware,
  isDbRestoreMaintenance,
  setDbRestoreMaintenance,
} from "./maintenance.js";
import {
  expectedRestoreConfirm,
  runDbImport,
  validateRestoreConfirm,
} from "./db-import.js";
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

const SAMPLE_TOC = `
;
; Table TOC
5335; 2606 16385 TABLE public sessions orbita
5336; 2606 16386 TABLE public messages orbita
5337; 2606 16387 TABLE public api_keys orbita
5338; 2606 16388 TABLE public credentials orbita
5339; 2606 16389 TABLE public notes orbita
`.trim();

function encryptArchive(plain: Buffer, passphrase: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from("ORBEDUMP1"), salt, iv, ciphertext, cipher.getAuthTag()]);
}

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

describe("pg_restore args", () => {
  it("restores in a single transaction and exits on the first error", () => {
    const conn = parsePgConnection("postgresql://u:p@localhost:5432/orbita");
    const args = buildPgRestoreArgs(conn, "/tmp/archive.dump");
    expect(args).toContain("--single-transaction");
    expect(args).toContain("--exit-on-error");
    expect(args).toContain("--clean");
    expect(args).toContain("--if-exists");
  });
});

describe("maintenance write block", () => {
  afterEach(() => {
    setDbRestoreMaintenance(false);
  });

  it("returns 503 for chat writes while restore maintenance is active", async () => {
    const app = new OpenAPIHono();
    app.use("*", createMaintenanceWriteBlockMiddleware());
    app.post("/v1/chat/conversations", (c) => c.json({ ok: true }));
    setDbRestoreMaintenance(true);
    const res = await app.request("http://localhost/v1/chat/conversations", { method: "POST" });
    expect(res.status).toBe(503);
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

  function buildSpawners(options: {
    listFails?: boolean;
    restoreFails?: boolean;
    restoreDelayMs?: number;
    toc?: string;
  }) {
    const pgDumpSpawner = vi.fn((_binary: string, args: readonly string[]) => {
      const out = new PassThrough();
      const child = fakeChild(out);
      const fileFlag = args.indexOf("-f");
      const snapshotPath = fileFlag >= 0 ? args[fileFlag + 1] : undefined;
      queueMicrotask(() => {
        void (async () => {
          if (snapshotPath) await writeFile(snapshotPath, "snapshot-bytes", { mode: 0o644 });
          child.emit("close", 0);
        })();
      });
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
          out.end(`${options.toc ?? SAMPLE_TOC}\n`);
          child.emit("close", 0);
        });
      } else {
        const finish = () => {
          if (options.restoreFails) child.emit("close", 1);
          else child.emit("close", 0);
        };
        if (options.restoreDelayMs) setTimeout(finish, options.restoreDelayMs);
        else queueMicrotask(finish);
      }
      return child;
    }) as unknown as PgCliSpawner;

    return { pgDumpSpawner, pgCliSpawner };
  }

  function testAdminApp(
    spawners: ReturnType<typeof buildSpawners>,
    importMaxBytes = 64,
  ) {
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
        importMaxBytes,
        pgDumpSpawner: spawners.pgDumpSpawner,
        pgCliSpawner: spawners.pgCliSpawner,
        runMigrations: vi.fn(async () => {}),
      }),
    );
    return app;
  }

  async function multipartImport(
    app: OpenAPIHono,
    confirm: string,
    bytes: Buffer,
    extra?: { passphrase?: string },
  ) {
    const form = new FormData();
    form.set("confirm", confirm);
    form.set("archive", new File([bytes], "backup.dump", { type: "application/octet-stream" }));
    if (extra?.passphrase) form.set("export_passphrase", extra.passphrase);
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
    expect(await readdir(backupDir)).toEqual([]);
  });

  it("returns 413 from Content-Length before buffering an oversized body", async () => {
    const spawners = buildSpawners({});
    const app = testAdminApp(spawners, 64);
    const res = await app.request("http://localhost/db/import", {
      method: "POST",
      headers: {
        "x-orbita-admin-token": "test-admin-token",
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(64 + 1024 * 1024 + 10),
      },
      body: "--x--",
    });
    expect(res.status).toBe(413);
    expect(spawners.pgCliSpawner).not.toHaveBeenCalled();
    expect(await readdir(backupDir)).toEqual([]);
  });

  it("clears maintenance mode when restore fails", async () => {
    const spawners = buildSpawners({ restoreFails: true });
    const app = testAdminApp(spawners);
    const res = await multipartImport(app, "RESTORE orbita", Buffer.from("tiny"));
    expect(res.status).toBe(500);
    expect(isDbRestoreMaintenance()).toBe(false);
  });

  it("deletes upload, plaintext, and TOC files after a failed restore and keeps the snapshot", async () => {
    const spawners = buildSpawners({ restoreFails: true });
    const app = testAdminApp(spawners, 4096);
    const encrypted = encryptArchive(Buffer.from("tiny-plain"), "passphrase");
    const res = await multipartImport(app, "RESTORE orbita", encrypted, {
      passphrase: "passphrase",
    });
    expect(res.status).toBe(500);
    const leftover = await readdir(backupDir);
    expect(leftover.some((name) => name.startsWith("import-upload-"))).toBe(false);
    expect(leftover.some((name) => name.endsWith(".plain"))).toBe(false);
    expect(leftover.some((name) => name.startsWith("import-toc-"))).toBe(false);
    const snapshots = leftover.filter((name) => name.startsWith("pre-restore-"));
    expect(snapshots).toHaveLength(1);
    const snapshotStat = await stat(join(backupDir, snapshots[0]!));
    expect(snapshotStat.mode & 0o777).toBe(0o600);
  });

  it("rejects a second concurrent import with 409", async () => {
    const spawners = buildSpawners({ restoreFails: true, restoreDelayMs: 250 });
    const app = testAdminApp(spawners, 4096);
    const first = multipartImport(app, "RESTORE orbita", Buffer.from("tiny"));
    const started = Date.now();
    while (!isDbRestoreMaintenance() && Date.now() - started < 1000) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(isDbRestoreMaintenance()).toBe(true);
    const second = await multipartImport(app, "RESTORE orbita", Buffer.from("tiny"));
    expect(second.status).toBe(409);
    expect(isDbRestoreMaintenance()).toBe(true);
    const firstRes = await first;
    expect(firstRes.status).toBe(500);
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
      expect(await readdir(backupDir)).toEqual([]);
    } finally {
      await rm(backupDir, { recursive: true, force: true });
    }
  });
});
