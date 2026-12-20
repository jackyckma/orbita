import { describe, expect, it } from "vitest";
import { splitNeedsYou, type NeedsYouCandidateRow } from "./needs-you.js";

function needsYou(
  project: string,
  item: string,
  tier: number | null,
  extra: Partial<NeedsYouCandidateRow> = {},
): NeedsYouCandidateRow {
  return {
    project,
    item,
    effective_tier: tier,
    kind: "needs_you",
    ...extra,
  };
}

function waiting(
  project: string,
  item: string,
  waiting_on: string,
  since: string,
): NeedsYouCandidateRow {
  return {
    project,
    item,
    effective_tier: null,
    kind: "waiting",
    waiting_on,
    since,
  };
}

describe("splitNeedsYou", () => {
  it("keeps three tier-1 needs_you rows and drops the fourth by project/item tie-break", () => {
    const rows = [
      needsYou("orbita", "z-last", 1),
      needsYou("at", "a-first", 1),
      needsYou("orbita", "a-first", 1),
      needsYou("orbita", "m-mid", 1),
    ];
    const { needs_you, waiting_on_external } = splitNeedsYou(rows);
    expect(needs_you).toHaveLength(3);
    expect(waiting_on_external).toHaveLength(0);
    expect(needs_you.map((r) => `${r.project}:${r.item}`)).toEqual([
      "at:a-first",
      "orbita:a-first",
      "orbita:m-mid",
    ]);
  });

  it("returns three needs_you and one waiting without mixing slots", () => {
    const rows = [
      needsYou("p1", "one", 1),
      needsYou("p2", "two", 1),
      needsYou("p3", "three", 1),
      waiting("p4", "ci wait", "CI pending", "2026-12-01T00:00:00Z"),
    ];
    const { needs_you, waiting_on_external } = splitNeedsYou(rows);
    expect(needs_you).toHaveLength(3);
    expect(waiting_on_external).toHaveLength(1);
    expect(waiting_on_external[0]).toEqual({
      project: "p4",
      item: "ci wait",
      waiting_on: "CI pending",
      since: "2026-12-01T00:00:00Z",
    });
  });

  it("excludes tier-5 needs_you even when fewer than three slots are filled", () => {
    const rows = [needsYou("p", "tier5", 5), needsYou("p", "tier1", 1)];
    const { needs_you } = splitNeedsYou(rows);
    expect(needs_you).toHaveLength(1);
    expect(needs_you[0]?.item).toBe("tier1");
  });

  it("orders needs_you by tier 1, then 2, then null", () => {
    const rows = [
      needsYou("p", "null-tier", null),
      needsYou("p", "tier-2", 2),
      needsYou("p", "tier-1", 1),
    ];
    const { needs_you } = splitNeedsYou(rows);
    expect(needs_you.map((r) => r.item)).toEqual(["tier-1", "tier-2", "null-tier"]);
  });

  it("omits invalid suggested_replies lengths and copies length 3 when valid", () => {
    const one = splitNeedsYou([
      needsYou("p", "a", 1, { suggested_replies: ["only-one"] }),
    ]);
    expect(one.needs_you[0]?.suggested_replies).toBeUndefined();

    const four = splitNeedsYou([
      needsYou("p", "b", 1, {
        suggested_replies: ["a", "b", "c", "d"],
      }),
    ]);
    expect(four.needs_you[0]?.suggested_replies).toBeUndefined();

    const three = splitNeedsYou([
      needsYou("p", "c", 1, {
        suggested_replies: ["yes", "no", "maybe"],
      }),
    ]);
    expect(three.needs_you[0]?.suggested_replies).toEqual(["yes", "no", "maybe"]);
  });

  it("copies silent_default when valid", () => {
    const { needs_you } = splitNeedsYou([
      needsYou("p", "x", 1, { silent_default: "defer to weekly" }),
    ]);
    expect(needs_you[0]?.silent_default).toBe("defer to weekly");
  });

  it("drops invalid waiting rows and preserves input order for valid ones", () => {
    const rows = [
      waiting("p", "bad-on", "unknown", "2026-12-01T00:00:00Z"),
      waiting("p", "no-since", "review", ""),
      waiting("a", "first", "review", "2026-12-01T00:00:00Z"),
      waiting("b", "second", "deploy in progress", "2026-12-02T00:00:00Z"),
    ];
    const { waiting_on_external } = splitNeedsYou(rows);
    expect(waiting_on_external).toEqual([
      {
        project: "a",
        item: "first",
        waiting_on: "review",
        since: "2026-12-01T00:00:00Z",
      },
      {
        project: "b",
        item: "second",
        waiting_on: "deploy in progress",
        since: "2026-12-02T00:00:00Z",
      },
    ]);
  });
});