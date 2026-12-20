/** Parsed Postgres connection fields for pg_dump (password via PGPASSWORD only). */
export type PgConnection = {
  host: string;
  port: string;
  user: string;
  database: string;
  password: string;
};

export function parsePgConnection(databaseUrl: string): PgConnection {
  const url = new URL(databaseUrl);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error("Unsupported database URL protocol");
  }
  const database = url.pathname.replace(/^\//, "").split("/")[0] ?? "";
  if (!database) {
    throw new Error("Database name missing from URL");
  }
  return {
    host: url.hostname,
    port: url.port || "5432",
    user: decodeURIComponent(url.username),
    database,
    password: decodeURIComponent(url.password),
  };
}