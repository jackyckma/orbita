import { describe, expect, it } from "vitest";
import {
  budgetSeverity,
  buildAttentionInsights,
  isErrorSpike,
  type AttentionSignals,
} from "./insights.js";

const NOW = new Date("2026-12-10T12:00:00.000Z");

function signals(patch: Partial<AttentionSignals> = {}): AttentionSignals {
  return {
    credentials: [],
    api_keys: [],
    suspended_key_refs: [],
    failing_runs: [],
    tool_failures_24h: 0,
    tool_failures_prior_6d: 0,
    failover_turns_24h: 0,
    failover_turns_prior_6d: 0,
    budgets: [
      { name: "chat", client_id: "personal-jacky", spent_eur: 0, budget_eur: 20 },
      { name: "assist", client_id: "personal-jacky", spent_eur: 0, budget_eur: 5 },
    ],
    would_deny_7d: 0,
    inactive_principals: [],
    ...patch,
  };
}

function ids(patch: Partial<AttentionSignals>): string[] {
  return buildAttentionInsights(signals(patch), NOW).map((row) => row.id);
}

describe("buildAttentionInsights", () => {
  it("returns no insights when nothing is wrong", () => {
    expect(buildAttentionInsights(signals(), NOW)).toEqual([]);
  });

  it("flags expired credentials as red and soon ones as amber", () => {
    const insights = buildAttentionInsights(
      signals({
        credentials: [
          {
            client_id: "personal-jacky",
            name: "coolify_api",
            expires_at: "2026-12-01T00:00:00.000Z",
          },
          {
            client_id: "personal-jacky",
            name: "github_read",
            expires_at: "2026-12-20T00:00:00.000Z",
          },
          {
            client_id: "personal-jacky",
            name: "later",
            expires_at: "2027-06-01T00:00:00.000Z",
          },
        ],
      }),
      NOW,
    );
    expect(insights.map((row) => row.id)).toEqual([
      "credentials-expired",
      "credentials-expiring",
    ]);
    expect(insights[0]?.severity).toBe("red");
    expect(insights[0]?.sentence).toContain("coolify_api");
    expect(insights[0]?.sentence).toContain("已經過期");
    expect(insights[1]?.severity).toBe("amber");
    expect(insights[1]?.sentence).toContain("14 天");
    expect(insights[1]?.sentence).not.toContain("later");
    expect(insights[0]?.hint.length).toBeGreaterThan(0);
  });

  it("flags live unlabelled keys and does not infer idle keys", () => {
    const insights = buildAttentionInsights(
      signals({
        api_keys: [
          {
            key_prefix: "orb_mcp",
            label: "cursor",
            unlabelled: false,
            state: "active",
          },
          {
            key_prefix: "orb_new",
            label: null,
            unlabelled: true,
            state: "active",
          },
          {
            key_prefix: "orb_gone",
            label: null,
            unlabelled: true,
            state: "revoked",
          },
          {
            key_prefix: "orb_pause",
            label: null,
            unlabelled: true,
            state: "suspended",
          },
        ],
      }),
      NOW,
    );
    expect(insights.map((row) => row.id)).toEqual(["api-keys-unlabelled"]);
    const blank = insights[0];
    expect(blank?.sentence).toContain("unlabelled");
    expect(blank?.sentence).toContain("orb_new");
    expect(blank?.sentence).toContain("orb_pause");
    expect(blank?.sentence).not.toContain("orb_gone");
    expect(blank?.sentence).not.toContain("orb_mcp");
    expect(blank?.hint).not.toContain("超過 30 天");
  });

  it("flags error spikes, failing runs, budgets, would-deny, principals, and suspended refs", () => {
    const insights = buildAttentionInsights(
      signals({
        tool_failures_24h: 8,
        tool_failures_prior_6d: 6,
        failover_turns_24h: 2,
        failover_turns_prior_6d: 0,
        failing_runs: [
          { kind: "collector", name: "portfolio_git", client_id: "personal-jacky" },
          { kind: "harness", name: "at-supply", client_id: "at" },
          { kind: "cron", name: "digest", client_id: "personal-jacky" },
        ],
        budgets: [
          { name: "chat", client_id: "personal-jacky", spent_eur: 15, budget_eur: 20 },
          { name: "assist", client_id: "personal-jacky", spent_eur: 5, budget_eur: 5 },
        ],
        would_deny_7d: 4,
        inactive_principals: [
          { name: "grok-bot", client_id: "personal-jacky", status: "suspended" },
          { name: "old-bot", client_id: "personal-jacky", status: "revoked" },
        ],
        suspended_key_refs: [
          { key_prefix: "orb_stop", label: "paused", principals: 1, oauth_tokens: 2 },
        ],
      }),
      NOW,
    );
    expect(insights.map((row) => row.severity)).toEqual([
      "red",
      "red",
      "red",
      "red",
      "red",
      "amber",
      "amber",
      "amber",
      "amber",
      "info",
    ]);
    const byId = Object.fromEntries(insights.map((row) => [row.id, row]));
    expect(byId["error-spike"]?.sentence).toContain("工具呼叫失敗 8 次");
    expect(byId["error-spike"]?.sentence).not.toContain("failover");
    expect(byId["runs-collector"]?.sentence).toContain("portfolio_git");
    expect(byId["runs-harness"]?.sentence).toContain("at-supply");
    expect(byId["runs-cron"]?.sentence).toContain("digest");
    expect(byId["budget-chat"]?.severity).toBe("amber");
    expect(byId["budget-chat"]?.sentence).toContain("personal-jacky");
    expect(byId["budget-chat"]?.sentence).toContain("75%");
    expect(byId["budget-assist"]?.severity).toBe("red");
    expect(byId["budget-assist"]?.sentence).toContain("personal-jacky");
    expect(byId["would-deny"]?.sentence).toContain("would-deny");
    expect(byId["would-deny"]?.sentence).toContain("D-006");
    expect(byId["principals-suspended"]?.sentence).toContain("grok-bot");
    expect(byId["principals-revoked"]?.severity).toBe("info");
    expect(byId["suspended-keys-referenced"]?.sentence).toContain("orb_stop");
    expect(byId["suspended-keys-referenced"]?.sentence).toContain("principal 或 OAuth");
    const blob = JSON.stringify(insights);
    expect(blob).not.toMatch(/secret|ciphertext|key_hash|token_hash/i);
  });

  it("mentions both tool failures and failover when each spikes", () => {
    const [row] = buildAttentionInsights(
      signals({
        tool_failures_24h: 6,
        tool_failures_prior_6d: 0,
        failover_turns_24h: 9,
        failover_turns_prior_6d: 6,
      }),
      NOW,
    );
    expect(row?.id).toBe("error-spike");
    expect(row?.sentence).toContain("工具失敗 6 次");
    expect(row?.sentence).toContain("failover 9 次");
  });

  it("keeps a quiet failover under the spike threshold", () => {
    expect(ids({ failover_turns_24h: 4, failover_turns_prior_6d: 0 })).toEqual([]);
    expect(ids({ tool_failures_24h: 5, tool_failures_prior_6d: 30 })).toEqual([]);
    expect(ids({ tool_failures_24h: 10, tool_failures_prior_6d: 30 })).toEqual(["error-spike"]);
  });

  it("ignores a suspended key that nothing still references", () => {
    expect(
      ids({
        suspended_key_refs: [
          { key_prefix: "orb_stop", label: null, principals: 0, oauth_tokens: 0 },
        ],
      }),
    ).toEqual([]);
  });
});

describe("isErrorSpike", () => {
  it("needs at least 5 events and twice the prior daily average", () => {
    expect(isErrorSpike(4, 0)).toBe(false);
    expect(isErrorSpike(5, 0)).toBe(true);
    expect(isErrorSpike(9, 30)).toBe(false);
    expect(isErrorSpike(10, 30)).toBe(true);
    expect(isErrorSpike(Number.NaN, 0)).toBe(false);
  });
});

describe("per-client budgets", () => {
  it("does not add spend across clients", () => {
    const insights = buildAttentionInsights(
      signals({
        budgets: [
          { name: "assist", client_id: "personal-jacky", spent_eur: 3, budget_eur: 5 },
          { name: "assist", client_id: "other", spent_eur: 3, budget_eur: 5 },
        ],
      }),
      NOW,
    );
    expect(insights).toEqual([]);
  });

  it("names only the clients that crossed their own cap", () => {
    const insights = buildAttentionInsights(
      signals({
        budgets: [
          { name: "assist", client_id: "quiet", spent_eur: 1, budget_eur: 5 },
          { name: "assist", client_id: "personal-jacky", spent_eur: 4, budget_eur: 5 },
          { name: "assist", client_id: "other", spent_eur: 5, budget_eur: 5 },
        ],
      }),
      NOW,
    );
    expect(insights).toHaveLength(1);
    expect(insights[0]?.id).toBe("budget-assist");
    expect(insights[0]?.severity).toBe("red");
    expect(insights[0]?.sentence).toContain("personal-jacky");
    expect(insights[0]?.sentence).toContain("other");
    expect(insights[0]?.sentence).not.toContain("quiet");
    expect(insights[0]?.hint).toContain("每個 client");
  });
});

describe("budgetSeverity", () => {
  it("is amber from 70% and red at the cap", () => {
    expect(budgetSeverity(13.99, 20)).toBeNull();
    expect(budgetSeverity(14, 20)).toBe("amber");
    expect(budgetSeverity(19.99, 20)).toBe("amber");
    expect(budgetSeverity(20, 20)).toBe("red");
    expect(budgetSeverity(0, 0)).toBeNull();
    expect(budgetSeverity(0.01, 0)).toBe("red");
  });
});
