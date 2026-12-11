import { resolveCredentialSecret } from "@orbita/credentials";
import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { upsertNote } from "@orbita/memory";
import { OrbitaError } from "@orbita/platform";
import {
  countSuccessfulWakesTodayForCredential,
  findLastTriggeredByCredential,
} from "./wake-targets.js";
import {
  createInMemoryWakeRateLimitStore,
  normalizeWakeSlug,
  type WakeRateLimitStore,
  wakeDailyCapFromEnv,
  wakeRateLimitSecondsFromEnv,
} from "./wake-rate-limit.js";

export type AutomationLane = "maker" | "checker";
export type WakeExecutor = "cursor" | "grok";

export type ResolvedWakeTarget =
  | {
      executor: "cursor";
      repo: string;
      lane: AutomationLane;
      credentialName: string;
    }
  | {
      executor: "grok";
      target: string;
      credentialName: string;
    };

export function credentialNameForCursorAutomation(
  repo: string,
  lane: AutomationLane,
): string {
  return `cursor_webhook_${repo}_${lane}`;
}

/** @deprecated Use credentialNameForCursorAutomation — default repo remains orbita. */
export function credentialNameForLane(
  lane: AutomationLane,
  repo = "orbita",
): string {
  return credentialNameForCursorAutomation(repo, lane);
}

export function resolveWakeTarget(input: {
  executor?: WakeExecutor;
  repo?: string;
  lane?: AutomationLane;
  target?: string;
}):
  | { ok: true; target: ResolvedWakeTarget }
  | { ok: false; message: string } {
  const executor: WakeExecutor = input.executor ?? "cursor";
  if (executor === "grok") {
    if (input.lane !== undefined) {
      return {
        ok: false,
        message: "lane is only used for cursor automations; omit lane when executor is grok",
      };
    }
    if (typeof input.target !== "string" || !input.target.trim()) {
      return {
        ok: false,
        message: "target is required when executor is grok",
      };
    }
    const target = normalizeWakeSlug(input.target, "target");
    if (!target) {
      return {
        ok: false,
        message:
          "target must be a lowercase slug (letters, digits, underscores; hyphens are normalized to underscores)",
      };
    }
    return {
      ok: true,
      target: {
        executor: "grok",
        target,
        credentialName: `grok_webhook_${target}`,
      },
    };
  }

  if (input.target !== undefined) {
    return {
      ok: false,
      message: "target is only used when executor is grok",
    };
  }
  const lane = input.lane;
  if (lane !== "maker" && lane !== "checker") {
    return { ok: false, message: "lane must be maker or checker" };
  }
  const repo =
    input.repo === undefined || input.repo.trim() === ""
      ? "orbita"
      : normalizeWakeSlug(input.repo, "repo");
  if (!repo) {
    return {
      ok: false,
      message:
        "repo must be a lowercase slug (letters, digits, underscores; hyphens are normalized to underscores)",
    };
  }
  return {
    ok: true,
    target: {
      executor: "cursor",
      repo,
      lane,
      credentialName: credentialNameForCursorAutomation(repo, lane),
    },
  };
}

/**
 * The stored credential secret. Cursor's "Webhook Triggered" automation
 * trigger, once the automation is saved, hands back TWO separate pieces:
 * a webhook URL and a bearer API key sent as an `Authorization: Bearer
 * <key>` header — Cursor does NOT accept the key embedded in the URL as a
 * query param. Since Orbita's credential vault stores exactly one secret
 * string per credential name, the founder stores both combined as a JSON
 * object: {"url": "<webhook url>", "key": "<bearer key>"}.
 *
 * Kept liberal on purpose: a bare non-JSON string is still accepted and
 * treated as a URL with no Authorization header, so an older stored value
 * (or a future Cursor trigger type that turns out to need no auth at all)
 * still degrades to "send the request, just unauthenticated" rather than
 * failing outright. Malformed/partial JSON is treated the same way — never
 * throw here; a bad credential value should surface as a normal webhook
 * failure (caught downstream by the fetch call), not as an unrelated parse
 * error.
 */
export function parseWebhookCredential(secret: string): {
  url: string;
  key?: string;
} {
  try {
    const parsed: unknown = JSON.parse(secret);
    if (
      parsed &&
      typeof parsed === "object" &&
      "url" in parsed &&
      typeof (parsed as { url: unknown }).url === "string"
    ) {
      const key = (parsed as { key?: unknown }).key;
      return {
        url: (parsed as { url: string }).url,
        key: typeof key === "string" && key.length > 0 ? key : undefined,
      };
    }
  } catch {
    // Not JSON — fall through to treating the whole string as a bare URL.
  }
  return { url: secret };
}

export type WriteAuditNote = (
  db: MemoryDb,
  clientId: string,
  input: {
    title: string;
    body: string;
    frontmatter: Record<string, unknown>;
  },
  env: MemoryEnv,
) => Promise<{ id: string }>;

export type TriggerAutomationDeps = {
  clientId: string;
  credentialsDb: CredentialsDb;
  secretsKey: string;
  memoryDb: MemoryDb;
  memoryEnv: MemoryEnv;
  webhookFetch?: typeof fetch;
  resolveCredential?: typeof resolveCredentialSecret;
  writeNote?: WriteAuditNote;
  rateLimitStore?: WakeRateLimitStore;
  wakeRateLimitSeconds?: number;
  wakeDailyCap?: number;
  nowMs?: number;
};

export type TriggerAutomationInput = {
  executor?: WakeExecutor;
  repo?: string;
  lane?: AutomationLane;
  target?: string;
  reason: string;
};

export type TriggerAutomationSent = {
  ok: true;
  outcome: "sent";
  note_id: string;
  credential_name: string;
};

export type TriggerAutomationDailyCapReached = {
  ok: true;
  outcome: "daily_cap_reached";
  note_id: string;
  credential_name: string;
  daily_cap: number;
  wakes_today: number;
};

export type TriggerAutomationCredentialMissing = {
  ok: false;
  kind: "credential_missing";
  credential_name: string;
  message: string;
};

export type TriggerAutomationWebhookFailed = {
  ok: false;
  kind: "webhook_failed";
  outcome: "failed";
  note_id: string;
  credential_name: string;
  message: string;
};

export type TriggerAutomationInvalidInput = {
  ok: false;
  kind: "invalid_input";
  message: string;
};

export type TriggerAutomationRateLimited = {
  ok: false;
  kind: "rate_limited";
  credential_name: string;
  retry_after_seconds: number;
  message: string;
};

export type TriggerAutomationResult =
  | TriggerAutomationSent
  | TriggerAutomationDailyCapReached
  | TriggerAutomationCredentialMissing
  | TriggerAutomationWebhookFailed
  | TriggerAutomationInvalidInput
  | TriggerAutomationRateLimited;

function auditTitle(target: ResolvedWakeTarget): string {
  if (target.executor === "grok") {
    return `Grok webhook wake (${target.target})`;
  }
  return `Automation trigger (${target.repo} ${target.lane})`;
}

export async function executeTriggerAutomation(
  deps: TriggerAutomationDeps,
  input: TriggerAutomationInput,
): Promise<TriggerAutomationResult> {
  if (!input.reason.trim()) {
    return {
      ok: false,
      kind: "invalid_input",
      message: "reason must be a non-empty string",
    };
  }

  const resolved = resolveWakeTarget(input);
  if (!resolved.ok) {
    return { ok: false, kind: "invalid_input", message: resolved.message };
  }
  const wakeTarget = resolved.target;
  const credentialName = wakeTarget.credentialName;

  const resolveCredential = deps.resolveCredential ?? resolveCredentialSecret;
  const writeNote: WriteAuditNote =
    deps.writeNote ??
    (async (db, clientId, noteInput, env) => {
      const note = await upsertNote(db, clientId, noteInput, env);
      return { id: note.id };
    });
  const fetchFn = deps.webhookFetch ?? fetch;
  const triggeredAt = new Date().toISOString();
  const rateLimitStore = deps.rateLimitStore ?? createInMemoryWakeRateLimitStore();
  const limitSeconds =
    deps.wakeRateLimitSeconds ?? wakeRateLimitSecondsFromEnv();
  const dailyCap = deps.wakeDailyCap ?? wakeDailyCapFromEnv();
  const nowMs = deps.nowMs ?? Date.now();

  const lastTriggeredMap = await findLastTriggeredByCredential(
    deps.memoryDb,
    deps.clientId,
  );
  const wakesTodayFromAudit = await countSuccessfulWakesTodayForCredential(
    deps.memoryDb,
    deps.clientId,
    credentialName,
    nowMs,
  );
  const reserve = rateLimitStore.tryReserveWake({
    clientId: deps.clientId,
    credentialName,
    limitSeconds,
    dailyCap,
    nowMs,
    lastTriggeredAtIso: lastTriggeredMap.get(credentialName) ?? null,
    wakesTodayFromAudit,
  });
  if (!reserve.ok) {
    if (reserve.kind === "rate_limited") {
      return {
        ok: false,
        kind: "rate_limited",
        credential_name: credentialName,
        retry_after_seconds: reserve.retry_after_seconds,
        message: `Wake rate limit: wait ${reserve.retry_after_seconds}s before triggering ${credentialName} again`,
      };
    }
    const frontmatter: Record<string, unknown> = {
      type: "instruction",
      project:
        wakeTarget.executor === "cursor" ? wakeTarget.repo : wakeTarget.target,
      reason: input.reason,
      credential_name: credentialName,
      executor: wakeTarget.executor,
      triggered_at: triggeredAt,
      outcome: "daily_cap_reached",
      daily_cap: reserve.daily_cap,
      wakes_today: reserve.wakes_today,
      ...(wakeTarget.executor === "cursor" ? { lane: wakeTarget.lane } : {}),
      ...(wakeTarget.executor === "grok"
        ? { grok_target: wakeTarget.target }
        : {}),
    };
    const laneLabel =
      wakeTarget.executor === "cursor"
        ? `${wakeTarget.repo} ${wakeTarget.lane}`
        : `grok:${wakeTarget.target}`;
    const body = `Skipped wake for ${laneLabel}: daily cap reached (${reserve.wakes_today}/${reserve.daily_cap} UTC today). Reason: ${input.reason}.`;
    const note = await writeNote(
      deps.memoryDb,
      deps.clientId,
      {
        title: auditTitle(wakeTarget),
        body,
        frontmatter,
      },
      deps.memoryEnv,
    );
    return {
      ok: true,
      outcome: "daily_cap_reached",
      note_id: note.id,
      credential_name: credentialName,
      daily_cap: reserve.daily_cap,
      wakes_today: reserve.wakes_today,
    };
  }
  const reservedAtMs = reserve.reservedAtMs;

  let webhookSecret: string;
  try {
    webhookSecret = await resolveCredential(
      deps.credentialsDb,
      deps.secretsKey,
      deps.clientId,
      credentialName,
    );
  } catch (err) {
    if (err instanceof OrbitaError && err.code === "not_found") {
      rateLimitStore.releaseReservation({
        clientId: deps.clientId,
        credentialName,
        reservedAtMs,
      });
      return {
        ok: false,
        kind: "credential_missing",
        credential_name: credentialName,
        message: err.message,
      };
    }
    throw err;
  }

  const { url: webhookUrl, key: webhookKey } =
    parseWebhookCredential(webhookSecret);

  let outcome: "sent" | "failed" = "sent";
  let failureDetail: string | undefined;

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (webhookKey) {
      headers.Authorization = `Bearer ${webhookKey}`;
    }
    const response = await fetchFn(webhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ reason: input.reason }),
    });
    if (!response.ok) {
      outcome = "failed";
      failureDetail = `Webhook returned HTTP ${response.status}`;
    }
  } catch (err) {
    outcome = "failed";
    failureDetail =
      err instanceof Error ? err.message : "Webhook request failed";
  }

  if (outcome === "failed") {
    rateLimitStore.releaseReservation({
      clientId: deps.clientId,
      credentialName,
      reservedAtMs,
    });
  }

  const frontmatter: Record<string, unknown> = {
    type: "instruction",
    project:
      wakeTarget.executor === "cursor" ? wakeTarget.repo : wakeTarget.target,
    reason: input.reason,
    credential_name: credentialName,
    executor: wakeTarget.executor,
    triggered_at: triggeredAt,
    outcome,
    ...(wakeTarget.executor === "cursor" ? { lane: wakeTarget.lane } : {}),
    ...(wakeTarget.executor === "grok" ? { grok_target: wakeTarget.target } : {}),
    ...(failureDetail ? { failure: failureDetail } : {}),
  };

  const laneLabel =
    wakeTarget.executor === "cursor"
      ? `${wakeTarget.repo} ${wakeTarget.lane}`
      : `grok:${wakeTarget.target}`;
  const body = `Triggered ${laneLabel} wake: ${input.reason}. Outcome: ${outcome}${
    failureDetail ? ` (${failureDetail})` : ""
  }.`;

  const note = await writeNote(
    deps.memoryDb,
    deps.clientId,
    {
      title: auditTitle(wakeTarget),
      body,
      frontmatter,
    },
    deps.memoryEnv,
  );

  if (outcome === "failed") {
    return {
      ok: false,
      kind: "webhook_failed",
      outcome: "failed",
      note_id: note.id,
      credential_name: credentialName,
      message: failureDetail ?? "Webhook request failed",
    };
  }

  return {
    ok: true,
    outcome: "sent",
    note_id: note.id,
    credential_name: credentialName,
  };
}