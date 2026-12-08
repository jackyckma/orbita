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
});
