import { describe, expect, it } from "vitest";
import {
  chatBudgetExceeded,
  conservativeTurnCostEur,
  estimateCostEur,
  monthStartUtc,
  parseChatBudgetEur,
} from "./budget.js";

describe("Orbita Chat budget", () => {
  it("defaults the monthly cap to 20 EUR", () => {
    expect(parseChatBudgetEur(undefined)).toBe(20);
    expect(parseChatBudgetEur("")).toBe(20);
    expect(parseChatBudgetEur("nope")).toBe(20);
    expect(parseChatBudgetEur("12.5")).toBe(12.5);
  });

  it("uses the UTC calendar month", () => {
    expect(monthStartUtc(new Date("2026-12-08T14:00:00.000Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("refuses a turn that would push estimated monthly spend over the cap", () => {
    expect(chatBudgetExceeded(0, conservativeTurnCostEur(10), 20)).toBe(false);
    expect(chatBudgetExceeded(19.99, conservativeTurnCostEur(100), 20)).toBe(true);
    expect(chatBudgetExceeded(20, conservativeTurnCostEur(1), 20)).toBe(true);
    expect(estimateCostEur("anthropic", 1_000_000, 0)).toBeGreaterThan(
      estimateCostEur("minimax", 1_000_000, 0),
    );
  });

  it("prices Poe usage for the monthly cap when Poe is the chat provider", () => {
    const tokens = 50_000;
    expect(estimateCostEur("poe", tokens, 1_000)).toBe(
      estimateCostEur("anthropic", tokens, 1_000),
    );
    expect(conservativeTurnCostEur(tokens, "poe")).toBe(conservativeTurnCostEur(tokens, "anthropic"));
    expect(
      estimateCostEur("poe", 1_000_000, 0, {
        ORBITA_CHAT_POE_INPUT_USD_PER_MTOK: "1",
        ORBITA_CHAT_POE_OUTPUT_USD_PER_MTOK: "2",
      }),
    ).toBeLessThan(estimateCostEur("poe", 1_000_000, 0));
  });
});
