import { describe, expect, it } from "vitest";
import { resolvePortfolioWindow } from "./portfolio-brief.js";

describe("resolvePortfolioWindow", () => {
  const now = new Date("2026-12-11T12:00:00.000Z");

  it("defaults a missing since to the 7 days before until", () => {
    expect(resolvePortfolioWindow({ now })).toEqual({
      since: "2026-12-04T12:00:00.000Z",
      until: "2026-12-11T12:00:00.000Z",
    });
  });

  it("rejects a relative since and names an example timestamp", () => {
    expect(() => resolvePortfolioWindow({ since: "today", now })).toThrow(/2026-12-04T00:00:00.000Z/);
  });
});
