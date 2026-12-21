import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createLogger } from "@orbita/platform";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDbImport, parseImportMaxBytes, type RunMigrationsFn } from "./db-import.js";
import { wrapDumpStreamWithPassphraseEncryption } from "./db-export-crypto.js";
import { parsePgConnection } from "./pg-connection.js";
import { defaultPgDumpSpawner, spawnPgDump, type PgDumpSpawner } from "./pg-dump.js";
import { defaultPgCliSpawner, type PgCliSpawner } from "./pg-restore.js";

const logger = createLogger(process.env.NODE_ENV ?? "development");

const MIN_EXPORT_PASSPHRASE_LEN = 8;
/** Extra room for multipart boundaries and small text fields around the archive. */
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

async function readBodyWithByteLimit(
  request: Request,
  archiveMaxBytes: number,
): Promise<{ ok: true; body: Buffer } | { ok: false }> {
  const cap = archiveMaxBytes + MULTIPART_OVERHEAD_BYTES;
  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > cap) {
      return { ok: false };
    }
  }
  if (!request.body) {
    return { ok: true, body: Buffer.alloc(0) };
  }
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return { ok: true, body: Buffer.concat(chunks, total) };
}

export type AdminDbExportDeps = {
  databaseUrl: string;
  backupDir?: string;
  importMaxBytes?: number;
  pgDumpSpawner?: PgDumpSpawner;
  pgCliSpawner?: PgCliSpawner;
  pgDumpBinary?: string;
  pgRestoreBinary?: string;
  runMigrations?: RunMigrationsFn;
};

function exportFilename(database: string, encrypted: boolean): string {
  const day = new Date().toISOString().slice(0, 10);
  const base = `orbita-${database}-${day}.dump`;
  return encrypted ? `${base}.enc` : base;
}

function safeExportErrorMessage(stderr: string): string {
  const trimmed = stderr.trim().slice(0, 200);
  if (!trimmed) return "pg_dump failed";
  if (/password|pgpass/i.test(trimmed)) return "pg_dump failed";
  return "pg_dump failed";
}

function pgDumpStdoutToResponseStream(
  child: ReturnType<typeof spawnPgDump>,
  options: { includeSecrets: boolean; passphrase: string },
): ReadableStream<Uint8Array> {
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4096);
  });

  // Attached before any read so an early exit or a missing binary is never missed.
  const exited = new Promise<Error | null>((resolve) => {
    child.once("error", resolve);
    child.once("close", (code) =>
      resolve(code === 0 ? null : new Error(safeExportErrorMessage(stderr))),
    );
  });

  const source: Readable = options.includeSecrets
    ? wrapDumpStreamWithPassphraseEncryption(child.stdout, options.passphrase)
    : child.stdout;
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await chunks.next();
        if (!done) {
          controller.enqueue(new Uint8Array(value));
          return;
        }
        // End the download only once pg_dump is known to have succeeded.
        const failure = await exited;
        if (failure) throw failure;
        controller.close();
      } catch (err) {
        logger.error("admin db export: pg_dump failed");
        child.kill("SIGTERM");
        controller.error(err);
      }
    },
    cancel() {
      child.kill("SIGTERM");
      source.destroy();
    },
  });
}

function importActor(c: { req: { header: (name: string) => string | undefined } }): string {
  if (c.req.header("x-orbita-admin-token")) return "admin-token";
  return "admin-session";
}

export function createAdminDbRoutes(deps: AdminDbExportDeps): OpenAPIHono {
  const app = new OpenAPIHono();
  const spawner = deps.pgDumpSpawner ?? defaultPgDumpSpawner;
  const cliSpawner = deps.pgCliSpawner ?? defaultPgCliSpawner;
  const backupDir = deps.backupDir ?? join(tmpdir(), "orbita-backups");
  const importMaxBytes =
    deps.importMaxBytes ?? parseImportMaxBytes(process.env.ORBITA_ADMIN_IMPORT_MAX_BYTES);

  const exportRoute = createRoute({
    method: "get",
    path: "/db/export",
    tags: ["Admin"],
    summary: "Stream a PostgreSQL custom-format database backup (pg_dump -Fc)",
    request: {
      query: z.object({
        include_secrets: z
          .enum(["true", "false"])
          .optional()
          .openapi({
            description:
              "When true, include credentials vault data; requires x-orbita-export-passphrase and returns an encrypted archive.",
          }),
      }),
    },
    responses: {
      200: {
        description: "Streaming pg_dump archive",
        content: {
          "application/octet-stream": {
            schema: z.string().openapi({ format: "binary" }),
          },
        },
      },
      400: {
        description: "Invalid export options",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
      500: {
        description: "Export failed",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
    },
  });

  app.openapi(exportRoute, async (c) => {
    const includeSecrets = c.req.query("include_secrets") === "true";
    const passphrase = c.req.header("x-orbita-export-passphrase") ?? "";

    if (includeSecrets) {
      if (passphrase.length < MIN_EXPORT_PASSPHRASE_LEN) {
        return c.json(
          {
            error:
              "include_secrets requires header x-orbita-export-passphrase (min 8 characters)",
          },
          400,
        );
      }
    }

    let conn;
    try {
      conn = parsePgConnection(deps.databaseUrl);
    } catch {
      logger.error("admin db export: invalid database configuration");
      return c.json({ error: "Database export failed" }, 500);
    }

    const child = spawnPgDump(spawner, conn, {
      includeSecrets,
      binary: deps.pgDumpBinary,
    });

    const bodyStream = pgDumpStdoutToResponseStream(child, {
      includeSecrets,
      passphrase,
    });

    const filename = exportFilename(conn.database, includeSecrets);
    return new Response(bodyStream, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  });

  const importRoute = createRoute({
    method: "post",
    path: "/db/import",
    tags: ["Admin"],
    summary: "Restore a PostgreSQL custom-format backup (pg_restore)",
    responses: {
      200: {
        description: "Restore completed",
        content: {
          "application/json": {
            schema: z.object({
              ok: z.literal(true),
              pre_restore_snapshot: z.string(),
              archive_bytes: z.number(),
              secrets_included: z.boolean(),
              row_counts: z.record(z.string(), z.number()),
            }),
          },
        },
      },
      400: {
        description: "Invalid request or archive",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
      409: {
        description: "Another import is already running",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
      413: {
        description: "Upload too large",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
      500: {
        description: "Restore failed",
        content: { "application/json": { schema: z.object({ error: z.string() }) } },
      },
    },
  });

  app.openapi(importRoute, async (c) => {
    if (!deps.runMigrations) {
      logger.error("admin db import: runMigrations dependency missing");
      return c.json({ error: "Database import is not configured" }, 500);
    }

    const capped = await readBodyWithByteLimit(c.req.raw, importMaxBytes);
    if (!capped.ok) {
      return c.json({ error: "upload exceeds ORBITA_ADMIN_IMPORT_MAX_BYTES" }, 413);
    }

    let form: FormData;
    try {
      const reconstructed = new Request(c.req.url, {
        method: "POST",
        headers: c.req.raw.headers,
        body: capped.body,
      });
      form = await reconstructed.formData();
    } catch {
      return c.json({ error: "archive file is required (multipart field archive)" }, 400);
    }

    const confirm = form.get("confirm");
    const archive = form.get("archive");
    const passphraseField = form.get("export_passphrase");
    const exportPassphrase = typeof passphraseField === "string" ? passphraseField : undefined;

    if (!(archive instanceof File)) {
      return c.json({ error: "archive file is required (multipart field archive)" }, 400);
    }

    const uploadStream = Readable.fromWeb(archive.stream() as Parameters<typeof Readable.fromWeb>[0]);

    const result = await runDbImport({
      deps: {
        databaseUrl: deps.databaseUrl,
        backupDir,
        importMaxBytes,
        pgDumpSpawner: spawner,
        pgCliSpawner: cliSpawner,
        pgDumpBinary: deps.pgDumpBinary,
        pgRestoreBinary: deps.pgRestoreBinary,
        runMigrations: deps.runMigrations,
      },
      confirm,
      uploadStream,
      actor: importActor(c),
      exportPassphrase,
    });

    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }

    return c.json(
      {
        ok: true as const,
        pre_restore_snapshot: result.preRestoreSnapshot,
        archive_bytes: result.archiveBytes,
        secrets_included: result.secretsIncluded,
        row_counts: result.rowCounts,
      },
      200,
    );
  });

  return app;
}