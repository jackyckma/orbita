import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

export type PortfolioDb = ReturnType<typeof createPortfolioDb>;

export function createPortfolioDb(databaseUrl: string) {
  const client = postgres(databaseUrl, { max: 5 });
  return { db: drizzle(client, { schema }), client };
}
