import { describe, expect, it } from "vitest";
import { CHAT_USAGE_SOURCE, usageLedgerValues, usageMonthKey } from "./usage-ledger.js";

describe("usage ledger", () => {
  it("builds an append-only chat row for the UTC month", () => {
    expect(usageMonthKey(new Date("2026-12-08T14:00:00.000Z"))).toBe("2026-12");
    expect(
      usageLedgerValues({
        clientId: "personal-jacky",
        at: new Date("2026-12-08T14:00:00.000Z"),
        eur: 0.42,
        tokens: 1500.2,
        model: "claude-sonnet-4-6",
        source: CHAT_USAGE_SOURCE,
      }),
    ).toEqual({
      clientId: "personal-jacky",
      month: "2026-12",
      eur: 0.42,
      tokens: 1500,
      model: "claude-sonnet-4-6",
      source: "chat",
    });
  });
});
