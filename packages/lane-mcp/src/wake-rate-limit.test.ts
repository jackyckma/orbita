import { afterEach, describe, expect, it } from "vitest";
import {
  createInMemoryWakeRateLimitStore,
  resetInMemoryWakeRateLimitStateForTests,
  utcDayId,
  wakeRateLimitKey,
} from "./wake-rate-limit.js";

describe("wake rate limit store", () => {
  afterEach(() => {
    resetInMemoryWakeRateLimitStateForTests();
  });
  it("isolates rate limits by client_id and credential_name", () => {
    const store = createInMemoryWakeRateLimitStore();
    const now = Date.now();
    const first = store.tryReserveWake({
      clientId: "client-a",
      credentialName: "cursor_webhook_orbita_maker",
      limitSeconds: 600,
      dailyCap: 10,
      nowMs: now,
    });
    expect(first.ok).toBe(true);
    const blocked = store.tryReserveWake({
      clientId: "client-b",
      credentialName: "cursor_webhook_orbita_maker",
      limitSeconds: 600,
      dailyCap: 10,
      nowMs: now + 1000,
    });
    expect(blocked.ok).toBe(true);
    const sameClient = store.tryReserveWake({
      clientId: "client-a",
      credentialName: "cursor_webhook_orbita_maker",
      limitSeconds: 600,
      dailyCap: 10,
      nowMs: now + 1000,
    });
    expect(sameClient).toMatchObject({
      ok: false,
      kind: "rate_limited",
    });
  });

  it("reserves atomically so a second call cannot pass before the first completes", () => {
    const store = createInMemoryWakeRateLimitStore();
    const t0 = 1_700_000_000_000;
    expect(
      store.tryReserveWake({
        clientId: "c",
        credentialName: "grok_webhook_x",
        limitSeconds: 600,
        dailyCap: 6,
        nowMs: t0,
      }).ok,
    ).toBe(true);
    expect(
      store.tryReserveWake({
        clientId: "c",
        credentialName: "grok_webhook_x",
        limitSeconds: 600,
        dailyCap: 6,
        nowMs: t0 + 1,
      }),
    ).toMatchObject({ ok: false, kind: "rate_limited" });
  });

  it("releases a failed reservation so retry is not blocked for the full window", () => {
    const store = createInMemoryWakeRateLimitStore();
    const t0 = 1_700_000_000_000;
    const reserved = store.tryReserveWake({
      clientId: "c",
      credentialName: "cursor_webhook_orbita_checker",
      limitSeconds: 600,
      dailyCap: 6,
      nowMs: t0,
    });
    expect(reserved.ok).toBe(true);
    if (!reserved.ok) return;
    store.releaseReservation({
      clientId: "c",
      credentialName: "cursor_webhook_orbita_checker",
      reservedAtMs: reserved.reservedAtMs,
    });
    expect(
      store.tryReserveWake({
        clientId: "c",
        credentialName: "cursor_webhook_orbita_checker",
        limitSeconds: 600,
        dailyCap: 6,
        nowMs: t0 + 5000,
      }).ok,
    ).toBe(true);
  });

  it("enforces daily cap per target", () => {
    const store = createInMemoryWakeRateLimitStore();
    const dayStart = Date.UTC(2026, 11, 10, 12, 0, 0);
    const clientId = "personal-jacky";
    const credentialName = "cursor_webhook_orbita_maker";
    for (let i = 0; i < 6; i++) {
      const result = store.tryReserveWake({
        clientId,
        credentialName,
        limitSeconds: 0,
        dailyCap: 6,
        nowMs: dayStart + i * 3_600_000,
      });
      expect(result.ok).toBe(true);
    }
    const seventh = store.tryReserveWake({
      clientId,
      credentialName,
      limitSeconds: 0,
      dailyCap: 6,
      nowMs: dayStart + 7 * 3_600_000,
    });
    expect(seventh).toMatchObject({
      ok: false,
      kind: "daily_cap_reached",
      wakes_today: 6,
    });
    expect(utcDayId(dayStart)).toBe("2026-12-10");
    expect(wakeRateLimitKey("a", "b")).toContain("b");
  });
});