import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import type { PgConnection } from "./pg-connection.js";

/**
 * Table data excluded from default exports (vault, token hashes, live OAuth codes).
 * Schema for these tables is still included; only row data is omitted.
 */
export const PG_DUMP_SECRET_TABLE_DATA_EXCLUDES = [
  "public.credentials",
  "public.api_keys",
  "public.oauth_clients",
  "public.oauth_refresh_tokens",
  "public.oauth_authorization_codes",
  "public.device_auth_requests",
] as const;

export type PgDumpSpawner = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcessWithoutNullStreams;

export const defaultPgDumpSpawner: PgDumpSpawner = (file, args, options) =>
  spawn(file, [...args], {
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
  });

export function buildPgDumpArgs(
  conn: PgConnection,
  options: { includeSecrets: boolean },
): string[] {
  const args = [
    "-Fc",
    "-h",
    conn.host,
    "-p",
    conn.port,
    "-U",
    conn.user,
    "-d",
    conn.database,
  ];
  if (!options.includeSecrets) {
    for (const table of PG_DUMP_SECRET_TABLE_DATA_EXCLUDES) {
      args.push(`--exclude-table-data=${table}`);
    }
  }
  return args;
}

export function spawnPgDump(
  spawner: PgDumpSpawner,
  conn: PgConnection,
  options: { includeSecrets: boolean; binary?: string },
): ChildProcessWithoutNullStreams {
  const binary = options.binary ?? "pg_dump";
  const spawnOptions: SpawnOptions = {
    env: { ...process.env, PGPASSWORD: conn.password },
  };
  return spawner(binary, buildPgDumpArgs(conn, options), spawnOptions);
}

export function buildPgDumpToFileArgs(
  conn: PgConnection,
  filePath: string,
  options: { includeSecrets: boolean },
): string[] {
  return [...buildPgDumpArgs(conn, options), "-f", filePath];
}

export function spawnPgDumpToFile(
  spawner: PgDumpSpawner,
  conn: PgConnection,
  filePath: string,
  options: { includeSecrets: boolean; binary?: string },
): ChildProcessWithoutNullStreams {
  const binary = options.binary ?? "pg_dump";
  const spawnOptions: SpawnOptions = {
    env: { ...process.env, PGPASSWORD: conn.password },
  };
  return spawner(binary, buildPgDumpToFileArgs(conn, filePath, options), spawnOptions);
}