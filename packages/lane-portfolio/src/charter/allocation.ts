/**
 * Founder allocation rules (2026-12-08). Returned with project_list and
 * portfolio_brief so a caller that never opens the repo still sees them.
 */
export const CHARTER_ALLOCATION = {
  shares_percent_by_tier: { "1": 35, "2": 25, "3": 20, "4": 15, "5": 5 },
  unused_share: "flows to other tiers",
  rerank: "monthly",
  temporary_boost:
    "A time-sensitive item may set temp_boost (tier, until date inclusive UTC, reason). effective_tier is that tier while until is today or later.",
  needs_you:
    "At most 3 needs-you items per brief, lowest effective_tier first. Tier 4 and 5 decisions batch weekly.",
  stop_for_founder: [
    "money over the project budget_eur_month, or over €50/month total",
    "external or legal action in the founder's name",
    "irreversible",
    "security or credentials",
    "sensitive personal data leaving Orbita",
  ],
} as const;

export type CharterAllocation = typeof CHARTER_ALLOCATION;
