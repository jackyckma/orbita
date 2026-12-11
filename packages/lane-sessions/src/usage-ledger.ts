import { and, eq, like } from "drizzle-orm";
import type { SessionsDb } from "./db/client.js";
import { usageLedger } from "./db/schema.js";

/** Chat turns use this source. Other callers pick their own. */
export const CHAT_USAGE_SOURCE = "chat";

/** MyNote assist rows use `assist:<caller>`. */
export const ASSIST_USAGE_PREFIX = "assist:";

export type UsageLedgerInput = {
  clientId: string;
  at: Date;
  eur: number;
  tokens: number;
  model: string;
  source: string;
};

export type UsageLedgerRow = {
  clientId: string;
  month: string;
  eur: number;
  tokens: number;
  model: string;
  source: string;
};

export function usageMonthKey(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}

export function usageLedgerValues(input: UsageLedgerInput): UsageLedgerRow {
  const eur = Number.isFinite(input.eur) && input.eur > 0 ? input.eur : 0;
  const tokens =
    Number.isFinite(input.tokens) && input.tokens > 0 ? Math.round(input.tokens) : 0;
  return {
    clientId: input.clientId,
    month: usageMonthKey(input.at),
    eur,
    tokens,
    model: input.model,
    source: input.source,
  };
}

export async function recordUsage(db: SessionsDb, input: UsageLedgerInput): Promise<void> {
  await db.db.insert(usageLedger).values(usageLedgerValues(input));
}

export async function sumAssistUsageEur(
  db: SessionsDb,
  clientId: string,
  month: string,
): Promise<number> {
  return sumUsageEur(db, clientId, month, ASSIST_USAGE_PREFIX, { prefix: true });
}

export async function sumUsageEur(
  db: SessionsDb,
  clientId: string,
  month: string,
  source?: string,
  options?: { prefix?: boolean },
): Promise<number> {
  const conditions = [eq(usageLedger.clientId, clientId), eq(usageLedger.month, month)];
  if (source) {
    conditions.push(
      options?.prefix ? like(usageLedger.source, `${source}%`) : eq(usageLedger.source, source),
    );
  }
  const rows = await db.db
    .select({ eur: usageLedger.eur })
    .from(usageLedger)
    .where(and(...conditions));
  let total = 0;
  for (const row of rows) {
    if (typeof row.eur === "number" && Number.isFinite(row.eur) && row.eur > 0) {
      total += row.eur;
    }
  }
  return total;
}
