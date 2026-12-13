import {
  execFile,
  type ChildProcessWithoutNullStreams,
  type ExecFileOptions,
} from "node:child_process";
import type { PgConnection } from "./pg-connection.js";

/** Table data excluded from default exports (vault + token hashes). */
export const PG_DUMP_SECRET_TABLE_DATA_EXCLUDES = [
  "public.credentials",
  "public.api_keys",
  "public.oauth_clients",
  "public.oauth_refresh_tokens",
  "public.oauth_authorization_codes",
] as const;

export type PgDumpSpawner = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
) => ChildProcessWithoutNullStreams;

export const defaultPgDumpSpawner: PgDumpSpawner = (file, args, options) => {
  const child = (execFile as PgDumpSpawner)(file, args, options);
  return child;
};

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
  const execOptions: ExecFileOptions = {
    env: { ...process.env, PGPASSWORD: conn.password },
  };
  return spawner(binary, buildPgDumpArgs(conn, options), execOptions);
}