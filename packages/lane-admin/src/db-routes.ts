import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createLogger } from "@orbita/platform";
import { Readable } from "node:stream";
import { wrapDumpStreamWithPassphraseEncryption } from "./db-export-crypto.js";
import { parsePgConnection } from "./pg-connection.js";
import { defaultPgDumpSpawner, spawnPgDump, type PgDumpSpawner } from "./pg-dump.js";

const logger = createLogger(process.env.NODE_ENV ?? "development");

const MIN_EXPORT_PASSPHRASE_LEN = 8;

export type AdminDbExportDeps = {
  databaseUrl: string;
  pgDumpSpawner?: PgDumpSpawner;
  pgDumpBinary?: string;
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

  const source: Readable = options.includeSecrets
    ? wrapDumpStreamWithPassphraseEncryption(child.stdout, options.passphrase)
    : child.stdout;

  let exitCode: number | null = null;
  let spawnError: Error | null = null;
  let streamError: Error | null = null;
  let closed = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;

  const fail = (err: Error) => {
    if (streamError) return;
    streamError = err;
    source.destroy();
    child.kill("SIGTERM");
    if (controllerRef && !closed) {
      closed = true;
      try {
        controllerRef.error(err);
      } catch {
        // settled
      }
    }
  };

  const waitForExit = (): Promise<void> => {
    if (exitCode !== null || spawnError) return Promise.resolve();
    return new Promise((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
  };

  const settleAfterDump = async (controller: ReadableStreamDefaultController<Uint8Array>) => {
    await waitForExit();
    if (streamError || closed) return;
    if (spawnError) {
      closed = true;
      controller.error(spawnError);
      return;
    }
    if (exitCode !== 0) {
      closed = true;
      controller.error(new Error(safeExportErrorMessage(stderr)));
      return;
    }
    closed = true;
    controller.close();
  };

  const waitForBackpressure = async (
    controller: ReadableStreamDefaultController<Uint8Array>,
  ) => {
    while (!streamError && controller.desiredSize !== null && controller.desiredSize <= 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };

  child.on("error", (err) => {
    spawnError = err;
    fail(err);
  });
  child.on("close", (code) => {
    exitCode = code;
  });

  source.on("error", (err) => fail(err));

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      void (async () => {
        try {
          for await (const chunk of source) {
            if (streamError || closed) return;
            controller.enqueue(new Uint8Array(chunk as Buffer));
            await waitForBackpressure(controller);
          }
          await settleAfterDump(controller);
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      })();
    },
    cancel() {
      child.kill("SIGTERM");
      source.destroy();
    },
  });
}

export function createAdminDbRoutes(deps: AdminDbExportDeps): OpenAPIHono {
  const app = new OpenAPIHono();
  const spawner = deps.pgDumpSpawner ?? defaultPgDumpSpawner;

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

  return app;
}