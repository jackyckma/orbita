import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  createErrorHandler,
  createLogger,
  requestIdMiddleware,
} from "@orbita/platform";
import { createAdminAuthMiddleware } from "./middleware.js";
import { createAdminDbRoutes } from "./db-routes.js";
import { defaultPgDumpSpawner, type PgDumpSpawner } from "./pg-dump.js";
import { decryptExportArchive, EXPORT_ENC_HEADER_LEN } from "./db-export-crypto.js";

const fakePgDumpScript = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../test-fixtures/fake-pg-dump.mjs",
);

function fakePgDumpSpawner(mode: string): PgDumpSpawner {
  return (_file, _args, options) =>
    defaultPgDumpSpawner(process.execPath, [fakePgDumpScript], {
      ...options,
      env: { ...options.env, ORBITA_FAKE_PG_DUMP_MODE: mode },
    });
}

function testAdminApp(spawner: PgDumpSpawner, binary?: string) {
  const app = new OpenAPIHono();
  const logger = createLogger("test");
  app.onError(createErrorHandler(logger));
  app.use("*", requestIdMiddleware);
  app.use("*", createAdminAuthMiddleware("test-admin-token", "test-secrets-key-32chars!!!!"));
  app.route(
    "/",
    createAdminDbRoutes({
      databaseUrl: "postgresql://orbita:orbita@127.0.0.1:5432/orbita",
      pgDumpSpawner: spawner,
      pgDumpBinary: binary,
    }),
  );
  return app;
}

describe("GET /db/export (real child process)", () => {
  it("streams a 3 MiB binary payload byte-identical", { timeout: 30_000 }, async () => {
    const app = testAdminApp(fakePgDumpSpawner("binary3mb"));
    const res = await app.request("http://localhost/db/export", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.length).toBe(3 * 1024 * 1024);
    const expected = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i++) {
      expected[i] = 0x80 + (i % 0x80);
    }
    expect(buf.equals(expected)).toBe(true);
  });

  it("errors the response body when the child exits 1 after partial output", async () => {
    const app = testAdminApp(fakePgDumpSpawner("fail1"));
    const res = await app.request("http://localhost/db/export", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(200);
    await expect(async () => {
      await res.arrayBuffer();
    }).rejects.toThrow();
  });

  it("does not crash the process when the pg_dump binary is missing", async () => {
    const missingSpawner: PgDumpSpawner = (file, args, options) =>
      defaultPgDumpSpawner(file, args, options);
    const app = testAdminApp(missingSpawner, "/nonexistent/orbita-pg-dump-missing");
    const res = await app.request("http://localhost/db/export", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(200);
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it("encrypts export; decrypts to original and rejects tampering", async () => {
    const app = testAdminApp(fakePgDumpSpawner("ok"));
    const res = await app.request("http://localhost/db/export?include_secrets=true", {
      headers: {
        "x-orbita-admin-token": "test-admin-token",
        "x-orbita-export-passphrase": "long-enough-pass",
      },
    });
    expect(res.status).toBe(200);
    const encrypted = Buffer.from(await res.arrayBuffer());
    expect(encrypted.subarray(0, 9).toString("utf8")).toBe("ORBEDUMP1");
    expect(encrypted.length).toBeGreaterThan(EXPORT_ENC_HEADER_LEN + 16);

    const plain = decryptExportArchive(encrypted, "long-enough-pass");
    expect(plain.subarray(0, 5).toString("utf8")).toBe("PGDMP");

    const tampered = Buffer.from(encrypted);
    const last = tampered.length - 1;
    tampered[last] = (tampered[last] ?? 0) ^ 0xff;
    expect(() => decryptExportArchive(tampered, "long-enough-pass")).toThrow();
  });

  it("stops pg_dump and does no further work after the client cancels", async () => {
    let child: ReturnType<PgDumpSpawner> | undefined;
    const spawner: PgDumpSpawner = (file, args, options) =>
      (child = fakePgDumpSpawner("binary3mb")(file, args, options));
    const res = await testAdminApp(spawner).request("http://localhost/db/export", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    const reader = res.body!.getReader();
    await reader.read();
    const exited = new Promise((resolve) => child!.once("close", resolve));
    await reader.cancel();
    await exited;
    const before = process.cpuUsage();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const used = process.cpuUsage(before);
    expect((used.user + used.system) / 1000).toBeLessThan(250);
  });
});
