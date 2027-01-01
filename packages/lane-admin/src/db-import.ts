import { chmod, mkdir, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createLogger } from "@orbita/platform";
import { appendAdminAuditRow } from "./admin-audit.js";
import { decryptExportArchive, EXPORT_ENC_MAGIC } from "./db-export-crypto.js";
import {
  setDbRestoreMaintenance,
  tryBeginDbRestoreMaintenance,
} from "./maintenance.js";
import { parsePgConnection } from "./pg-connection.js";
import { defaultPgDumpSpawner, spawnPgDumpToFile, type PgDumpSpawner } from "./pg-dump.js";
import {
  archiveIncludesSecretTableData,
  assertMigrationCompatibleArchive,
  collectChildStdout,
  filterTocPreservingSecretTables,
  defaultPgCliSpawner,
  spawnPgRestore,
  spawnPgRestoreList,
  waitForChildExit,
  writeStreamToFile,
  type PgCliSpawner,
} from "./pg-restore.js";
import postgres from "postgres";

const logger = createLogger(process.env.NODE_ENV ?? "development");

const DEFAULT_IMPORT_MAX_BYTES = 512 * 1024 * 1024;
const SECRET_FILE_MODE = 0o600;

const ROW_COUNT_TABLES = [
  "sessions",
  "messages",
  "notes",
  "api_keys",
  "credentials",
  "harnesses",
  "trajectory_events",
] as const;

export type RunMigrationsFn = (databaseUrl: string) => Promise<void>;

export type DbImportDeps = {
  databaseUrl: string;
  backupDir: string;
  importMaxBytes?: number;
  pgDumpSpawner?: PgDumpSpawner;
  pgCliSpawner?: PgCliSpawner;
  pgDumpBinary?: string;
  pgRestoreBinary?: string;
  runMigrations: RunMigrationsFn;
  now?: () => Date;
};

export function parseImportMaxBytes(envValue: string | undefined): number {
  if (!envValue) return DEFAULT_IMPORT_MAX_BYTES;
  const parsed = Number.parseInt(envValue, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_IMPORT_MAX_BYTES;
  return parsed;
}

export function expectedRestoreConfirm(databaseName: string): string {
  return `RESTORE ${databaseName}`;
}

export function validateRestoreConfirm(
  confirm: unknown,
  databaseName: string,
): { ok: true } | { ok: false; error: string } {
  const expected = expectedRestoreConfirm(databaseName);
  if (typeof confirm !== "string" || confirm.trim() !== expected) {
    return {
      ok: false,
      error: `confirm must equal ${JSON.stringify(expected)}`,
    };
  }
  return { ok: true };
}

async function readTableRowCounts(databaseUrl: string): Promise<Record<string, number>> {
  const client = postgres(databaseUrl, { max: 1 });
  const out: Record<string, number> = {};
  try {
    for (const table of ROW_COUNT_TABLES) {
      const rows = await client.unsafe(`SELECT count(*)::bigint AS c FROM "${table}"`);
      const row = rows[0] as { c: string } | undefined;
      out[table] = row ? Number(row.c) : 0;
    }
  } finally {
    await client.end({ timeout: 5 });
  }
  return out;
}

async function unlinkQuiet(path: string | undefined): Promise<void> {
  if (!path) return;
  try {
    await unlink(path);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? (err as { code?: string }).code : undefined;
    if (code !== "ENOENT") {
      logger.error("admin db import: temp file cleanup failed");
    }
  }
}

async function maybeDecryptArchive(
  archivePath: string,
  passphrase: string | undefined,
): Promise<{ archivePath: string; plainPath?: string }> {
  const { open, readFile } = await import("node:fs/promises");
  const fh = await open(archivePath, "r");
  const magicBuf = Buffer.alloc(EXPORT_ENC_MAGIC.length);
  await fh.read(magicBuf, 0, EXPORT_ENC_MAGIC.length, 0);
  await fh.close();
  if (magicBuf.compare(EXPORT_ENC_MAGIC) !== 0) {
    return { archivePath };
  }
  if (!passphrase || passphrase.length < 8) {
    throw new Error("encrypted archive requires export_passphrase (min 8 characters)");
  }
  const encrypted = await readFile(archivePath);
  const plain = decryptExportArchive(encrypted, passphrase);
  const plainPath = `${archivePath}.plain`;
  await writeFile(plainPath, plain, { mode: SECRET_FILE_MODE });
  return { archivePath: plainPath, plainPath };
}

export type DbImportResult =
  | {
      ok: true;
      preRestoreSnapshot: string;
      archiveBytes: number;
      rowCounts: Record<string, number>;
      secretsIncluded: boolean;
    }
  | { ok: false; status: 400 | 409 | 413 | 500; error: string };

export async function runDbImport(params: {
  deps: DbImportDeps;
  confirm: unknown;
  uploadStream: NodeJS.ReadableStream;
  actor: string;
  exportPassphrase?: string;
}): Promise<DbImportResult> {
  const { deps, confirm, uploadStream, actor, exportPassphrase } = params;
  const importMaxBytes = deps.importMaxBytes ?? DEFAULT_IMPORT_MAX_BYTES;
  const pgDumpSpawner = deps.pgDumpSpawner ?? defaultPgDumpSpawner;
  const pgCliSpawner = deps.pgCliSpawner ?? defaultPgCliSpawner;

  let conn;
  try {
    conn = parsePgConnection(deps.databaseUrl);
  } catch {
    return { ok: false, status: 500, error: "Database import failed" };
  }

  const confirmCheck = validateRestoreConfirm(confirm, conn.database);
  if (!confirmCheck.ok) {
    return { ok: false, status: 400, error: confirmCheck.error };
  }

  if (!tryBeginDbRestoreMaintenance()) {
    return { ok: false, status: 409, error: "database import already in progress" };
  }

  const now = deps.now?.() ?? new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const uploadPath = join(deps.backupDir, `import-upload-${stamp}.dump`);
  const preSnapshotPath = join(deps.backupDir, `pre-restore-${stamp}.dump`);
  let plainPath: string | undefined;
  let filteredListPath: string | undefined;

  let archiveBytes = 0;
  let outcome: "success" | "failed" = "failed";
  try {
    await mkdir(deps.backupDir, { recursive: true });
    try {
      archiveBytes = await writeStreamToFile(uploadStream, uploadPath, importMaxBytes);
    } catch (err) {
      if (err instanceof Error && err.message === "upload too large") {
        return { ok: false, status: 413, error: "upload exceeds ORBITA_ADMIN_IMPORT_MAX_BYTES" };
      }
      return { ok: false, status: 500, error: "Database import failed" };
    }
    await chmod(uploadPath, SECRET_FILE_MODE);

    let archivePath: string;
    try {
      const decrypted = await maybeDecryptArchive(uploadPath, exportPassphrase);
      archivePath = decrypted.archivePath;
      plainPath = decrypted.plainPath;
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : "invalid encrypted archive",
      };
    }

    const listChild = spawnPgRestoreList(pgCliSpawner, archivePath, {
      binary: deps.pgRestoreBinary,
    });
    let toc: string;
    try {
      toc = await collectChildStdout(listChild);
    } catch {
      return { ok: false, status: 400, error: "invalid database archive" };
    }

    try {
      assertMigrationCompatibleArchive(toc);
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : "incompatible archive",
      };
    }

    const secretsIncluded = archiveIncludesSecretTableData(toc);

    const snapshotChild = spawnPgDumpToFile(pgDumpSpawner, conn, preSnapshotPath, {
      includeSecrets: true,
      binary: deps.pgDumpBinary,
    });
    try {
      await waitForChildExit(snapshotChild, "pre-restore snapshot failed");
      await chmod(preSnapshotPath, SECRET_FILE_MODE);
    } catch {
      return { ok: false, status: 500, error: "pre-restore snapshot failed" };
    }

    if (!secretsIncluded) {
      const filtered = filterTocPreservingSecretTables(toc);
      filteredListPath = join(deps.backupDir, `import-toc-${stamp}.list`);
      await writeFile(filteredListPath, filtered, { encoding: "utf8", mode: SECRET_FILE_MODE });
    }

    const restoreChild = spawnPgRestore(pgCliSpawner, conn, archivePath, {
      binary: deps.pgRestoreBinary,
      useListFile: filteredListPath,
    });
    try {
      await waitForChildExit(restoreChild, "database restore failed");
    } catch {
      return { ok: false, status: 500, error: "database restore failed" };
    }

    try {
      await deps.runMigrations(deps.databaseUrl);
    } catch (err) {
      logger.error("admin db import: runMigrations failed after restore");
      return { ok: false, status: 500, error: "database restore failed" };
    }

    const rowCounts = await readTableRowCounts(deps.databaseUrl);
    outcome = "success";
    return {
      ok: true,
      preRestoreSnapshot: basename(preSnapshotPath),
      archiveBytes,
      rowCounts,
      secretsIncluded,
    };
  } finally {
    await unlinkQuiet(uploadPath);
    await unlinkQuiet(plainPath);
    await unlinkQuiet(filteredListPath);
    setDbRestoreMaintenance(false);
    try {
      await appendAdminAuditRow(deps.databaseUrl, {
        action: "db_import",
        actor,
        archiveBytes,
        outcome,
      });
    } catch (err) {
      logger.error("admin db import: audit row failed");
    }
  }
}
