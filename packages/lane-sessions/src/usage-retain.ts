export type UsageByMonth = Record<string, number>;

export function usageMonthKey(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}

export function costEurOf(
  meta: { usage?: { cost_eur_estimate?: number } | null } | null | undefined,
): number {
  const cost = meta?.usage?.cost_eur_estimate;
  return typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : 0;
}

/** Move costs off messages that are about to be deleted. Does not touch rows that stay. */
export function retainUsageCosts(
  retained: UsageByMonth | null | undefined,
  rows: Array<{
    createdAt: Date;
    executionMeta: { usage?: { cost_eur_estimate?: number } | null } | null;
  }>,
): UsageByMonth {
  const next: UsageByMonth = { ...(retained ?? {}) };
  for (const row of rows) {
    const cost = costEurOf(row.executionMeta);
    if (cost <= 0) continue;
    const key = usageMonthKey(row.createdAt);
    const previous = next[key] ?? 0;
    next[key] = Math.round((previous + cost) * 1_000_000) / 1_000_000;
  }
  return next;
}

export function retainedUsageForMonth(
  retained: UsageByMonth | null | undefined,
  since: Date,
): number {
  if (!retained) return 0;
  const value = retained[usageMonthKey(since)];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
