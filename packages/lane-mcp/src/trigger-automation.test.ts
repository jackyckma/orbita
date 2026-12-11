import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitaError } from "@orbita/platform";
import {
  credentialNameForCursorAutomation,
  credentialNameForLane,
  executeTriggerAutomation,
  parseWebhookCredential,
  resolveWakeTarget,
  type TriggerAutomationDeps,
} from "./trigger-automation.js";
import {
  createInMemoryWakeRateLimitStore,
  resetInMemoryWakeRateLimitStateForTests,
} from "./wake-rate-limit.js";

afterEach(() => {
  resetInMemoryWakeRateLimitStateForTests();
});

const baseDeps = (): TriggerAutomationDeps => ({
  clientId: "personal-jacky",
  credentialsDb: {} as TriggerAutomationDeps["credentialsDb"],
  secretsKey: "test-secrets-key",
  rateLimitStore: createInMemoryWakeRateLimitStore(),
  wakeDailyCap: 100,
  memoryDb: {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => [],
            }),
          }),
        }),
      }),
    },
  } as unknown as TriggerAutomationDeps["memoryDb"],
  memoryEnv: {} as TriggerAutomationDeps["memoryEnv"],
  wakeRateLimitSeconds: 0,
});

const BARE_URL_SECRET = "https://example.test/webhook?must-not-leak=secret";
const JSON_SECRET = JSON.stringify({
  url: "https://api2.cursor.sh/automations/webhook/must-not-leak-id",
  key: "must-not-leak-bearer-key",
});

describe("trigger_automation tool", () => {
  describe("credential resolution", () => {
    it("defaults repo to orbita for backward compatibility", () => {
      expect(credentialNameForLane("maker")).toBe("cursor_webhook_orbita_maker");
      expect(resolveWakeTarget({ lane: "maker" })).toMatchObject({
        ok: true,
        target: { credentialName: "cursor_webhook_orbita_maker" },
      });
    });

    it("maps repo and lane to cursor webhook credential names", () => {
      expect(credentialNameForCursorAutomation("mynote", "checker")).toBe(
        "cursor_webhook_mynote_checker",
      );
      expect(
        resolveWakeTarget({ lane: "maker", repo: "ai-business" }),
      ).toMatchObject({
        ok: true,
        target: { credentialName: "cursor_webhook_ai_business_maker" },
      });
    });

    it("maps grok executor target to grok_webhook credential names", () => {
      expect(
        resolveWakeTarget({ executor: "grok", target: "research-bot" }),
      ).toMatchObject({
        ok: true,
        target: { credentialName: "grok_webhook_research_bot" },
      });
    });
  });

  describe("parseWebhookCredential", () => {
    it("parses a {url,key} JSON secret into url + key", () => {
      expect(
        parseWebhookCredential(
          JSON.stringify({ url: "https://example.test/hook", key: "abc123" }),
        ),
      ).toEqual({ url: "https://example.test/hook", key: "abc123" });
    });

    it("treats a bare non-JSON string as a URL with no key", () => {
      expect(parseWebhookCredential("https://example.test/hook")).toEqual({
        url: "https://example.test/hook",
      });
    });

    it("treats {url} JSON with no key field as a URL with no key", () => {
      expect(
        parseWebhookCredential(JSON.stringify({ url: "https://example.test/hook" })),
      ).toEqual({ url: "https://example.test/hook" });
    });

    it("falls back to treating malformed JSON as a bare URL", () => {
      expect(parseWebhookCredential("{not valid json")).toEqual({
        url: "{not valid json",
      });
    });

    it("falls back to a bare URL when JSON has no url field", () => {
      expect(parseWebhookCredential(JSON.stringify({ key: "abc" }))).toEqual({
        url: JSON.stringify({ key: "abc" }),
      });
    });
  });

  describe("executeTriggerAutomation", () => {
    it("rejects empty reason before credential lookup", async () => {
      const resolveCredential = vi.fn();
      const writeNote = vi.fn();
      const webhookFetch = vi.fn();

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          resolveCredential,
          writeNote,
          webhookFetch,
        },
        { lane: "maker", reason: "" },
      );

      expect(result).toMatchObject({
        ok: false,
        kind: "invalid_input",
        message: "reason must be a non-empty string",
      });
      expect(resolveCredential).not.toHaveBeenCalled();
      expect(writeNote).not.toHaveBeenCalled();
      expect(webhookFetch).not.toHaveBeenCalled();
    });

    it("returns credential_missing without writing a note when secret is absent", async () => {
      const writeNote = vi.fn();
      const webhookFetch = vi.fn();

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          resolveCredential: async () => {
            throw new OrbitaError(
              "not_found",
              "Credential not found: cursor_webhook_mynote_maker",
              404,
            );
          },
          writeNote,
          webhookFetch,
        },
        { lane: "maker", repo: "mynote", reason: "verify deploy" },
      );

      expect(result).toMatchObject({
        ok: false,
        kind: "credential_missing",
        credential_name: "cursor_webhook_mynote_maker",
      });
      expect(writeNote).not.toHaveBeenCalled();
      expect(webhookFetch).not.toHaveBeenCalled();
    });

    it("isolates per-target rate limit by client_id", async () => {
      const store = createInMemoryWakeRateLimitStore();
      const now = Date.now();
      store.tryReserveWake({
        clientId: "other-client",
        credentialName: "cursor_webhook_orbita_maker",
        limitSeconds: 600,
        dailyCap: 6,
        nowMs: now,
      });
      const webhookFetch = vi.fn(async () => new Response(null, { status: 200 }));
      const writeNote = vi.fn(async () => ({ id: "note-other" }));

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          clientId: "personal-jacky",
          rateLimitStore: store,
          wakeRateLimitSeconds: 600,
          nowMs: now + 1000,
          resolveCredential: async () => JSON_SECRET,
          writeNote,
          webhookFetch,
        },
        { lane: "maker", reason: "still ok for other client" },
      );

      expect(result).toMatchObject({ ok: true, outcome: "sent" });
      expect(webhookFetch).toHaveBeenCalledTimes(1);
    });

    it("enforces per-target rate limit without writing a note", async () => {
      const store = createInMemoryWakeRateLimitStore();
      const now = Date.now();
      store.tryReserveWake({
        clientId: "personal-jacky",
        credentialName: "cursor_webhook_orbita_maker",
        limitSeconds: 600,
        dailyCap: 6,
        nowMs: now,
      });
      const writeNote = vi.fn();
      const webhookFetch = vi.fn();

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          rateLimitStore: store,
          wakeRateLimitSeconds: 600,
          nowMs: now + 1000,
          resolveCredential: async () => JSON_SECRET,
          writeNote,
          webhookFetch,
        },
        { lane: "maker", reason: "too soon" },
      );

      expect(result).toMatchObject({ ok: false, kind: "rate_limited" });
      expect(writeNote).not.toHaveBeenCalled();
      expect(webhookFetch).not.toHaveBeenCalled();
    });

    it("allows only one overlapping webhook when two calls race", async () => {
      const store = createInMemoryWakeRateLimitStore();
      const now = 1_700_000_000_000;
      let inFlight = 0;
      let maxInFlight = 0;
      const webhookFetch = vi.fn(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 30));
        inFlight -= 1;
        return new Response(null, { status: 200 });
      });
      const writeNote = vi.fn(async () => ({ id: "note-race" }));
      const deps = {
        ...baseDeps(),
        rateLimitStore: store,
        wakeRateLimitSeconds: 600,
        wakeDailyCap: 100,
        nowMs: now,
        resolveCredential: async () => JSON_SECRET,
        webhookFetch,
        writeNote,
      };

      const [a, b] = await Promise.all([
        executeTriggerAutomation(deps, { lane: "maker", reason: "race-a" }),
        executeTriggerAutomation(deps, { lane: "maker", reason: "race-b" }),
      ]);

      const outcomes = [a, b];
      expect(outcomes.filter((r) => r.ok && r.outcome === "sent")).toHaveLength(
        1,
      );
      expect(outcomes.filter((r) => !r.ok && r.kind === "rate_limited")).toHaveLength(
        1,
      );
      expect(webhookFetch).toHaveBeenCalledTimes(1);
      expect(maxInFlight).toBe(1);
    });

    it("returns daily_cap_reached with an audit note and no webhook", async () => {
      const store = createInMemoryWakeRateLimitStore();
      const dayStart = Date.UTC(2026, 11, 11, 8, 0, 0);
      for (let i = 0; i < 6; i++) {
        store.tryReserveWake({
          clientId: "personal-jacky",
          credentialName: "cursor_webhook_orbita_maker",
          limitSeconds: 0,
          dailyCap: 6,
          nowMs: dayStart + i * 1000,
        });
      }
      const webhookFetch = vi.fn();
      let captured: Record<string, unknown> | undefined;
      const writeNote = vi.fn(async (_db, _clientId, input) => {
        captured = input.frontmatter;
        return { id: "note-cap" };
      });

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          rateLimitStore: store,
          wakeRateLimitSeconds: 0,
          wakeDailyCap: 6,
          nowMs: dayStart + 10_000,
          resolveCredential: async () => JSON_SECRET,
          webhookFetch,
          writeNote,
        },
        { lane: "maker", reason: "over cap" },
      );

      expect(result).toMatchObject({
        ok: true,
        outcome: "daily_cap_reached",
        credential_name: "cursor_webhook_orbita_maker",
      });
      expect(webhookFetch).not.toHaveBeenCalled();
      expect(captured).toMatchObject({ outcome: "daily_cap_reached" });
    });

    it("posts JSON reason payload with Bearer auth for {url,key} credentials", async () => {
      const webhookFetch = vi.fn(async () => new Response(null, { status: 200 }));
      let capturedFrontmatter: Record<string, unknown> | undefined;
      const writeNote = vi.fn(async (_db, _clientId, input) => {
        capturedFrontmatter = input.frontmatter;
        return { id: "note-json" };
      });

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          resolveCredential: async () => JSON_SECRET,
          webhookFetch,
          writeNote,
        },
        { lane: "maker", repo: "autoorbit", reason: "verify deploy" },
      );

      expect(result).toMatchObject({
        ok: true,
        outcome: "sent",
        credential_name: "cursor_webhook_autoorbit_maker",
      });
      expect(webhookFetch).toHaveBeenCalledTimes(1);
      expect(webhookFetch).toHaveBeenCalledWith(
        "https://api2.cursor.sh/automations/webhook/must-not-leak-id",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer must-not-leak-bearer-key",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ reason: "verify deploy" }),
        },
      );
      expect(capturedFrontmatter).toMatchObject({
        type: "instruction",
        project: "autoorbit",
        lane: "maker",
        credential_name: "cursor_webhook_autoorbit_maker",
        reason: "verify deploy",
        outcome: "sent",
      });
    });

    it("posts with no Authorization header when the credential is a bare URL", async () => {
      const webhookFetch = vi.fn(async () => new Response(null, { status: 200 }));
      const writeNote = vi.fn(async () => ({ id: "note-bare" }));

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          resolveCredential: async () => BARE_URL_SECRET,
          webhookFetch,
          writeNote,
        },
        { lane: "maker", reason: "verify deploy" },
      );

      expect(result).toMatchObject({ ok: true, outcome: "sent" });
      expect(webhookFetch).toHaveBeenCalledTimes(1);
      expect(webhookFetch).toHaveBeenCalledWith(BARE_URL_SECRET, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "verify deploy" }),
      });
    });

    it("writes a failed audit note and reports failure on non-2xx webhook", async () => {
      const webhookFetch = vi.fn(
        async () => new Response("nope", { status: 500 }),
      );
      let capturedFrontmatter: Record<string, unknown> | undefined;
      const writeNote = vi.fn(async (_db, _clientId, input) => {
        capturedFrontmatter = input.frontmatter;
        return { id: "note-2" };
      });

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          resolveCredential: async () => "https://example.test/hook",
          webhookFetch,
          writeNote,
        },
        { lane: "checker", reason: "review queue" },
      );

      expect(result).toMatchObject({
        ok: false,
        kind: "webhook_failed",
        outcome: "failed",
        credential_name: "cursor_webhook_orbita_checker",
      });
      expect(capturedFrontmatter).toMatchObject({ outcome: "failed" });
    });

    it("never surfaces the resolved secret in result or audit note payloads", async () => {
      const webhookFetch = vi.fn(async () => new Response(null, { status: 200 }));
      let capturedFrontmatter: Record<string, unknown> | undefined;
      let capturedBody: string | undefined;
      const writeNote = vi.fn(async (_db, _clientId, input) => {
        capturedFrontmatter = input.frontmatter;
        capturedBody = input.body;
        return { id: "note-3" };
      });

      const result = await executeTriggerAutomation(
        {
          ...baseDeps(),
          resolveCredential: async () => JSON_SECRET,
          webhookFetch,
          writeNote,
        },
        { lane: "maker", reason: "smoke" },
      );

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("must-not-leak");
      expect(JSON.stringify(capturedFrontmatter)).not.toContain("must-not-leak");
      expect(capturedBody).not.toContain("must-not-leak");
    });
  });
});