import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PgConnection } from "./pg-connection.js";
import { PG_DUMP_SECRET_TABLE_DATA_EXCLUDES } from "./pg-dump.js";

export type PgCliSpawner = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcessWithoutNullStreams;

export const defaultPgCliSpawner: PgCliSpawner = (file, args, options) =>
  spawn(file, [...args], {
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
  });

export function buildPgRestoreListArgs(archivePath: string): string[] {
  return ["--list", archivePath];
}

export function buildPgRestoreArgs(
  conn: PgConnection,
  archivePath: string,
  options?: { useListFile?: string },
): string[] {
  const args = [
    "--single-transaction",
    "--exit-on-error",
    "--clean",
    "--if-exists",
    "--no-owner",
    "--no-acl",
    "-h",
    conn.host,
    "-p",
    conn.port,
    "-U",
    conn.user,
    "-d",
    conn.database,
  ];
  if (options?.useListFile) {
    args.push("-L", options.useListFile);
  }
  args.push(archivePath);
  return args;
}

const SECRET_TABLE_NAMES = PG_DUMP_SECRET_TABLE_DATA_EXCLUDES.map((qualified) =>
  qualified.replace(/^public\./, ""),
);

/** True when the archive TOC includes TABLE DATA for a secret-class table. */
export function archiveIncludesSecretTableData(tocListing: string): boolean {
  for (const table of SECRET_TABLE_NAMES) {
    const pattern = new RegExp(`TABLE DATA public ${table}\\b`);
    if (pattern.test(tocListing)) return true;
  }
  return false;
}

const REQUIRED_PUBLIC_TABLES = [
  "sessions",
  "messages",
  "api_keys",
  "credentials",
  "notes",
] as const;

/** Refuse restore when core Orbita tables are missing from the dump TOC. */
export function assertMigrationCompatibleArchive(tocListing: string): void {
  for (const table of REQUIRED_PUBLIC_TABLES) {
    const pattern = new RegExp(`TABLE public ${table}\\b`);
    if (!pattern.test(tocListing)) {
      throw new Error(`incompatible archive: missing table public.${table}`);
    }
  }
}

/**
 * When the archive omitted secret table data, exclude those tables from pg_restore
 * so the live credentials vault and related secrets stay untouched.
 */
export function filterTocPreservingSecretTables(tocListing: string): string {
  const lines = tocListing.split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (!line.trim() || line.startsWith(";")) {
      kept.push(line);
      continue;
    }
    const mentionsSecret = SECRET_TABLE_NAMES.some((table) =>
      new RegExp(`\\bpublic ${table}\\b`).test(line),
    );
    if (!mentionsSecret) kept.push(line);
  }
  return `${kept.join("\n")}\n`;
}

export function spawnPgRestoreList(
  spawner: PgCliSpawner,
  archivePath: string,
  options?: { binary?: string },
): ChildProcessWithoutNullStreams {
  const binary = options?.binary ?? "pg_restore";
  return spawner(binary, buildPgRestoreListArgs(archivePath), {});
}

export function spawnPgRestore(
  spawner: PgCliSpawner,
  conn: PgConnection,
  archivePath: string,
  options?: { binary?: string; useListFile?: string },
): ChildProcessWithoutNullStreams {
  const binary = options?.binary ?? "pg_restore";
  const spawnOptions: SpawnOptions = {
    env: { ...process.env, PGPASSWORD: conn.password },
  };
  return spawner(
    binary,
    buildPgRestoreArgs(conn, archivePath, { useListFile: options?.useListFile }),
    spawnOptions,
  );
}

export async function collectChildStdout(child: ChildProcessWithoutNullStreams): Promise<string> {
  const chunks: Buffer[] = [];
  child.stdout.on("data", (c: Buffer) => chunks.push(c));
  const stderrChunks: Buffer[] = [];
  child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else {
        const errText = Buffer.concat(stderrChunks).toString("utf8").trim().slice(0, 200);
        reject(new Error(errText || `process exited ${code}`));
      }
    });
  });
  return Buffer.concat(chunks).toString("utf8");
}

export async function waitForChildExit(
  child: ChildProcessWithoutNullStreams,
  safeMessage: string,
): Promise<void> {
  const stderrChunks: Buffer[] = [];
  child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else {
        const errText = Buffer.concat(stderrChunks).toString("utf8").trim();
        if (/password|pgpass/i.test(errText)) reject(new Error(safeMessage));
        else reject(new Error(safeMessage));
      }
    });
  });
}

export async function writeStreamToFile(
  source: NodeJS.ReadableStream,
  destPath: string,
  maxBytes: number,
): Promise<number> {
  let total = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) {
        cb(new Error("upload too large"));
        return;
      }
      cb(null, chunk);
    },
  });
  await pipeline(source, limiter, createWriteStream(destPath, { mode: 0o600 }));
  return total;
}
