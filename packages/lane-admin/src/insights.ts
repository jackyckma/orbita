import { credentialExpiryWarning } from "./credential-expiry.js";

/**
 * Founder-facing attention lines for the admin console.
 *
 * Thresholds (kept here so the SQL loader stays a dumb collector):
 * - credentials: same 14-day window as credentialExpiryWarning
 * - error spike: at least 5 events in 24h and at least twice the prior
 *   6-day daily average (tool failures and model failover are separate)
 * - budgets: per client_id, amber at 70% of that client's monthly EUR cap,
 *   red at 100% (a cap of 0 with any spend is red)
 *
 * Unused API keys are not inferred from rate_limit_counters. Those rows
 * only cover REST routes; /v1/mcp does not write them, so an MCP-only key
 * would look idle. defer: 30-day unused keys. upgrade: a last-used
 * timestamp that includes MCP.
 */

export type InsightSeverity = "red" | "amber" | "info";

export type AttentionInsight = {
  id: string;
  severity: InsightSeverity;
  sentence: string;
  hint: string;
};

export type AttentionCredential = {
  client_id: string;
  name: string;
  expires_at: string | null;
};

export type AttentionApiKey = {
  key_prefix: string;
  label: string | null;
  unlabelled: boolean;
  state: "active" | "expired" | "revoked" | "suspended";
};

export type SuspendedKeyRef = {
  key_prefix: string;
  label: string | null;
  principals: number;
  oauth_tokens: number;
};

export type FailingRun = {
  kind: "harness" | "collector" | "cron";
  name: string;
  client_id: string;
};

export type BudgetSpend = {
  name: "chat" | "assist";
  client_id: string;
  spent_eur: number;
  budget_eur: number;
};

export type InactivePrincipal = {
  name: string;
  client_id: string;
  status: string;
};

export type AttentionSignals = {
  credentials: AttentionCredential[];
  api_keys: AttentionApiKey[];
  suspended_key_refs: SuspendedKeyRef[];
  failing_runs: FailingRun[];
  tool_failures_24h: number;
  tool_failures_prior_6d: number;
  failover_turns_24h: number;
  failover_turns_prior_6d: number;
  budgets: BudgetSpend[];
  would_deny_7d: number;
  inactive_principals: InactivePrincipal[];
};

const ERROR_SPIKE_MIN = 5;
const ERROR_SPIKE_PRIOR_DAYS = 6;
const BUDGET_AMBER_RATIO = 0.7;
const NAME_LIMIT = 5;

const SEVERITY_RANK: Record<InsightSeverity, number> = {
  red: 0,
  amber: 1,
  info: 2,
};

function countOf(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function eur(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return n.toFixed(2);
}

function joinNames(names: string[]): string {
  const clean = names.map((name) => name.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length <= NAME_LIMIT) return clean.join("、");
  return `${clean.slice(0, NAME_LIMIT).join("、")} 等`;
}

function credentialLabel(row: AttentionCredential): string {
  const name = row.name.trim() || "未命名";
  const client = row.client_id.trim();
  return client ? `${name}（${client}）` : name;
}

function keyLabel(key: { key_prefix: string; label: string | null }): string {
  const prefix = key.key_prefix.trim();
  const label = key.label?.trim();
  if (label && prefix) return `${label}（${prefix}）`;
  return label || prefix || "未命名";
}

function runLabel(run: FailingRun): string {
  const name = run.name.trim() || run.kind;
  const client = run.client_id.trim();
  return client ? `${name}（${client}）` : name;
}

/** True when the 24h count is a spike against the previous 6 days. */
export function isErrorSpike(recent: number, priorTotal: number): boolean {
  const nowCount = countOf(recent);
  if (nowCount < ERROR_SPIKE_MIN) return false;
  const daily = countOf(priorTotal) / ERROR_SPIKE_PRIOR_DAYS;
  if (daily === 0) return true;
  return nowCount >= daily * 2;
}

export function budgetSeverity(
  spentEur: number,
  budgetEur: number,
): "red" | "amber" | null {
  const spent = Number.isFinite(spentEur) && spentEur > 0 ? spentEur : 0;
  const budget = Number.isFinite(budgetEur) && budgetEur > 0 ? budgetEur : 0;
  if (budget === 0) return spent > 0 ? "red" : null;
  const ratio = spent / budget;
  if (ratio >= 1) return "red";
  if (ratio >= BUDGET_AMBER_RATIO) return "amber";
  return null;
}

function isLiveUnlabelled(key: AttentionApiKey): boolean {
  return key.unlabelled && (key.state === "active" || key.state === "suspended");
}

function pushRunInsight(
  out: AttentionInsight[],
  runs: FailingRun[],
  kind: FailingRun["kind"],
  id: string,
  sentence: (count: number, names: string) => string,
  hint: string,
): void {
  const matched = runs.filter((run) => run.kind === kind);
  if (matched.length === 0) return;
  const names = joinNames(matched.map(runLabel));
  out.push({
    id,
    severity: "red",
    sentence: sentence(matched.length, names),
    hint,
  });
}

function budgetPercent(spentEur: number, budgetEur: number): number {
  const spent = Number.isFinite(spentEur) && spentEur > 0 ? spentEur : 0;
  const budget = Number.isFinite(budgetEur) && budgetEur > 0 ? budgetEur : 0;
  if (budget === 0) return spent > 0 ? 100 : 0;
  return Math.round((spent / budget) * 100);
}

function budgetMoney(spentEur: number, budgetEur: number): string {
  const spent = Number.isFinite(spentEur) && spentEur > 0 ? spentEur : 0;
  const budget = Number.isFinite(budgetEur) && budgetEur > 0 ? budgetEur : 0;
  return `€${eur(spent)} / €${eur(budget)}`;
}

function budgetClientLabel(row: BudgetSpend): string {
  const client = row.client_id.trim() || "未知 client";
  return `${client} ${budgetPercent(row.spent_eur, row.budget_eur)}%（${budgetMoney(row.spent_eur, row.budget_eur)}）`;
}

/** One line per product. The cap is per client, so other clients are not included. */
function budgetInsight(name: "chat" | "assist", rows: BudgetSpend[]): AttentionInsight | null {
  const hits = rows
    .filter((row) => row.name === name && budgetSeverity(row.spent_eur, row.budget_eur))
    .sort((a, b) => {
      const rankA = budgetSeverity(a.spent_eur, a.budget_eur) === "red" ? 0 : 1;
      const rankB = budgetSeverity(b.spent_eur, b.budget_eur) === "red" ? 0 : 1;
      if (rankA !== rankB) return rankA - rankB;
      return a.client_id.localeCompare(b.client_id);
    });
  if (hits.length === 0) return null;
  const severity = hits.some((row) => budgetSeverity(row.spent_eur, row.budget_eur) === "red")
    ? "red"
    : "amber";
  const env =
    name === "chat" ? "ORBITA_CHAT_MONTHLY_BUDGET_EUR" : "ORBITA_ASSIST_MONTHLY_BUDGET_EUR";
  const what = name === "chat" ? "chat 回合" : "assist 建議";
  const names = joinNames(hits.map(budgetClientLabel));
  const sentence =
    hits.length === 1
      ? severity === "red"
        ? `client ${hits[0]!.client_id.trim() || "未知 client"} 本月 ${name} 已經用完月預算（${budgetMoney(hits[0]!.spent_eur, hits[0]!.budget_eur)}，${budgetPercent(hits[0]!.spent_eur, hits[0]!.budget_eur)}%）。`
        : `client ${hits[0]!.client_id.trim() || "未知 client"} 本月 ${name} 已用掉月預算的 ${budgetPercent(hits[0]!.spent_eur, hits[0]!.budget_eur)}%（${budgetMoney(hits[0]!.spent_eur, hits[0]!.budget_eur)}）。`
      : `有 ${hits.length} 個 client 的 ${name} 已達月預算（${names}）。`;
  return {
    id: name === "chat" ? "budget-chat" : "budget-assist",
    severity,
    sentence,
    hint:
      severity === "red"
        ? `上限是每個 client 各自計算。已用完的 client 新的 ${what} 會被拒絕。可等到下個月，或調高 ${env}。`
        : `上限是每個 client 各自計算。超過 70% 的 client 要留意用量，或調整 ${env}。`,
  };
}

export function buildAttentionInsights(
  signals: AttentionSignals,
  now: Date = new Date(),
): AttentionInsight[] {
  const out: AttentionInsight[] = [];

  const expired = signals.credentials.filter(
    (row) => credentialExpiryWarning(row.expires_at, now) === "expired",
  );
  const soon = signals.credentials.filter(
    (row) => credentialExpiryWarning(row.expires_at, now) === "soon",
  );
  if (expired.length > 0) {
    out.push({
      id: "credentials-expired",
      severity: "red",
      sentence: `有 ${expired.length} 個憑證已經過期（${joinNames(expired.map(credentialLabel))}）。`,
      hint: "用到這些憑證的工具會失敗。到下方 Credentials 輪替或更新到期日。",
    });
  }
  if (soon.length > 0) {
    out.push({
      id: "credentials-expiring",
      severity: "amber",
      sentence: `有 ${soon.length} 個憑證會在 14 天內到期（${joinNames(soon.map(credentialLabel))}）。`,
      hint: "在到期前輪替，避免排程或工具突然中斷。到下方 Credentials 設定新的到期日。",
    });
  }

  // defer: 30-day unused keys. upgrade: last-used timestamp that includes /v1/mcp.
  const unlabelled = signals.api_keys.filter(isLiveUnlabelled);
  if (unlabelled.length > 0) {
    out.push({
      id: "api-keys-unlabelled",
      severity: "amber",
      sentence: `有 ${unlabelled.length} 把仍有效的 API key 沒有名稱（unlabelled：${joinNames(unlabelled.map(keyLabel))}）。`,
      hint: "沒有名稱就看不出是誰在用。到 API keys 補上 label，或撤銷不用的金鑰。",
    });
  }

  const toolSpike = isErrorSpike(signals.tool_failures_24h, signals.tool_failures_prior_6d);
  const failoverSpike = isErrorSpike(
    signals.failover_turns_24h,
    signals.failover_turns_prior_6d,
  );
  if (toolSpike || failoverSpike) {
    const toolN = countOf(signals.tool_failures_24h);
    const failN = countOf(signals.failover_turns_24h);
    let sentence: string;
    if (toolSpike && failoverSpike) {
      sentence = `最近 24 小時錯誤明顯變多：工具失敗 ${toolN} 次、模型 failover ${failN} 次。`;
    } else if (toolSpike) {
      sentence = `最近 24 小時工具呼叫失敗 ${toolN} 次，比前 6 天明顯變多。`;
    } else {
      sentence = `最近 24 小時模型 failover ${failN} 次，比前 6 天明顯變多。`;
    }
    out.push({
      id: "error-spike",
      severity: "red",
      sentence,
      hint: "呼叫或模型供應商可能不穩。展開 Recent sessions 看失敗紀錄，並檢查供應商狀態。",
    });
  }

  pushRunInsight(
    out,
    signals.failing_runs,
    "collector",
    "runs-collector",
    (count, names) => `最近 7 天有 ${count} 個 collector 執行失敗（${names}）。`,
    "收集報告的工作失敗了，相關資料可能過期。展開 Harnesses 查看 Last run。",
  );
  pushRunInsight(
    out,
    signals.failing_runs,
    "harness",
    "runs-harness",
    (count, names) => `最近 7 天有 ${count} 個 harness 執行失敗（${names}）。`,
    "排程代理沒有跑完。展開 Harnesses 看 Last run，必要時暫停或修正。",
  );
  pushRunInsight(
    out,
    signals.failing_runs,
    "cron",
    "runs-cron",
    (count, names) => `有 ${count} 個 cron 工作已超過預定時間還沒跑（${names}）。`,
    "排程可能卡住。展開 Scheduler jobs 確認這些工作是否仍應啟用。",
  );

  for (const name of ["chat", "assist"] as const) {
    const insight = budgetInsight(name, signals.budgets);
    if (insight) out.push(insight);
  }

  const wouldDeny = countOf(signals.would_deny_7d);
  if (wouldDeny > 0) {
    out.push({
      id: "would-deny",
      severity: "amber",
      sentence: `過去 7 天 agent_audit 有 ${wouldDeny} 筆 shadow 的 would-deny（D-006）。`,
      hint: "目前是 shadow，呼叫仍會放行；這些是將來 enforce 會擋下的動作。先確認是不是不該出現的呼叫，再決定要不要改成 enforce。",
    });
  }

  const suspendedPrincipals = signals.inactive_principals.filter(
    (row) => row.status === "suspended",
  );
  const revokedPrincipals = signals.inactive_principals.filter(
    (row) => row.status === "revoked",
  );
  if (suspendedPrincipals.length > 0) {
    const names = joinNames(
      suspendedPrincipals.map((row) => row.name.trim() || row.client_id),
    );
    out.push({
      id: "principals-suspended",
      severity: "amber",
      sentence: `有 ${suspendedPrincipals.length} 個 principal 狀態是 suspended（${names}）。`,
      hint: "不是 active 的身份會被拒絕（whoami 除外）。到 agent principals 確認要恢復還是維持暫停。",
    });
  }
  if (revokedPrincipals.length > 0) {
    const names = joinNames(
      revokedPrincipals.map((row) => row.name.trim() || row.client_id),
    );
    out.push({
      id: "principals-revoked",
      severity: "info",
      sentence: `有 ${revokedPrincipals.length} 個 principal 狀態是 revoked（${names}）。`,
      // defer: always list revoked principals. upgrade: hide revoked older than N days if this line gets noisy.
      hint: "已撤銷的身份不應再使用。若還需要，請另外建立 principal。",
    });
  }

  const refs = signals.suspended_key_refs.filter(
    (row) => countOf(row.principals) > 0 || countOf(row.oauth_tokens) > 0,
  );
  if (refs.length > 0) {
    const principals = refs.some((row) => countOf(row.principals) > 0);
    const oauth = refs.some((row) => countOf(row.oauth_tokens) > 0);
    const where =
      principals && oauth
        ? "principal 或 OAuth"
        : principals
          ? "principal"
          : "OAuth";
    out.push({
      id: "suspended-keys-referenced",
      severity: "amber",
      sentence: `有 ${refs.length} 把已暫停（suspended）的 API key 仍被 ${where} 引用（${joinNames(refs.map(keyLabel))}）。`,
      hint: "暫停的金鑰會拒絕這些連線。到 API keys 恢復使用，或改綁到仍有效的金鑰。",
    });
  }

  out.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  return out;
}
