import { describe, expect, it } from "vitest";
import { retainUsageCosts, retainedUsageForMonth } from "./usage-retain.js";

describe("chat usage retained across compression", () => {
  it("keeps deleted message costs in the UTC month bucket", () => {
    const retained = retainUsageCosts(
      { "2026-11": 1 },
      [
        {
          createdAt: new Date("2026-12-02T00:00:00.000Z"),
          executionMeta: { usage: { cost_eur_estimate: 0.4 } },
        },
        {
          createdAt: new Date("2026-12-03T00:00:00.000Z"),
          executionMeta: { usage: { cost_eur_estimate: 0.6 } },
        },
        {
          createdAt: new Date("2026-12-04T00:00:00.000Z"),
          executionMeta: null,
        },
      ],
    );
    expect(retained["2026-11"]).toBe(1);
    expect(retained["2026-12"]).toBe(1);
    expect(
      retainedUsageForMonth(retained, new Date("2026-12-01T00:00:00.000Z")),
    ).toBe(1);
    expect(
      retainedUsageForMonth(retained, new Date("2026-11-01T00:00:00.000Z")),
    ).toBe(1);
  });
});
