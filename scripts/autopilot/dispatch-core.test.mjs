import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  classifyChangeRisk as classifyChangeRiskCore,
  decideChecker,
  interpretRiskPaths,
  prPathsFromFilePages,
  unresolvedThreadCount,
  isCiGreen,
  isLowRiskAutoMerge,
  REVIEW_UNATTEMPTED_GRACE_HOURS,
  shouldEscalateStaleReview,
  withoutSkippedPrs,
} from "./dispatch-core.mjs";

const riskDoc = JSON.parse(
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../../docs/autopilot/risk-paths.json"),
    "utf8",
  ),
);
const extraPatterns = riskDoc.patterns;

function classifyChangeRisk(change) {
  return classifyChangeRiskCore({ ...change, extraPatterns });
}

const NOW = Date.parse("2026-12-07T06:01:22.506Z");

function hoursBefore(hours) {
  return new Date(NOW - hours * 3_600_000).toISOString();
}

const greenChecks = [
  { name: "verify", status: "COMPLETED", conclusion: "SUCCESS" },
  { name: "e2e-tier-a", status: "COMPLETED", conclusion: "SUCCESS" },
];

test("7h in_review lock with no review attempt is REVIEW, not FORCE_NEEDS_HUMAN", () => {
  // Incident: Maker leased ~23:00 UTC, Checker ran ~06:00 UTC (~6.9h). The
  // lock was older than STALE_LOCK_HOURS (4) so the first look escalated
  // before REVIEW ever ran.
  const result = decideChecker({
    paused: false,
    openPRs: [
      {
        number: 85,
        branch: "cursor/t-0125-lane-agent-principals-skill-runbooks",
        title: "T-0125 lane-agent-principals SKILL: link steward runbooks",
        isDraft: false,
      },
    ],
    tasks: [{ id: "T-0125", status: "in_review" }],
    locks: {
      "T-0125": { by: "maker", since: hoursBefore(6.9), pr: 85, branch: "cursor/t-0125-lane-agent-principals-skill-runbooks" },
    },
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "REVIEW");
  assert.equal(result.pr, 85);
  assert.equal(result.autoMerge, false);
});

test("stale low-risk CI-green PR with no unresolved threads is auto-merge, even after a review attempt", () => {
  const pr = {
    number: 82,
    branch: "cursor/t-0123-grok-bot-crosslink-agent-principals",
    title: "T-0123: Cross-link agent-principals activation",
    risk: "low",
    ciGreen: true,
    unresolvedThreads: 0,
    mergeable: "CONFLICTING",
    mergeStateStatus: "DIRTY",
  };
  const result = decideChecker({
    paused: false,
    openPRs: [pr],
    tasks: [{ id: "T-0123", status: "in_review" }],
    locks: {
      "T-0123": { by: "maker", since: hoursBefore(30), pr: 82, reviewAttempts: 2 },
    },
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "REVIEW");
  assert.equal(result.autoMerge, true);
  assert.equal(result.rebase, true);
  assert.match(result.reason, /do not escalate/);
});

test("stale high-risk PR escalates on first look", () => {
  const result = decideChecker({
    paused: false,
    openPRs: [
      {
        number: 69,
        branch: "cursor/T-0105-auth-fail-hardening",
        title: "T-0105: Auth-failure hardening",
        risk: "high",
        ciGreen: true,
        unresolvedThreads: 0,
      },
    ],
    tasks: [{ id: "T-0105", status: "in_review" }],
    locks: { "T-0105": { since: hoursBefore(7), pr: 69 } },
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "FORCE_NEEDS_HUMAN");
  assert.equal(result.taskId, "T-0105");
});

test("red CI escalates only after a review attempt was recorded", () => {
  const pr = {
    number: 70,
    branch: "cursor/t-0199-example",
    title: "T-0199 example",
    risk: "low",
    ciGreen: false,
    unresolvedThreads: 0,
  };
  const base = {
    paused: false,
    openPRs: [pr],
    tasks: [{ id: "T-0199", status: "in_review" }],
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  };
  const first = decideChecker({
    ...base,
    locks: { "T-0199": { since: hoursBefore(7), pr: 70 } },
  });
  assert.equal(first.action, "REVIEW");
  const again = decideChecker({
    ...base,
    locks: { "T-0199": { since: hoursBefore(7), pr: 70, reviewAttempts: 1 } },
  });
  assert.equal(again.action, "FORCE_NEEDS_HUMAN");
});

test("unresolved threads block auto-merge and escalate after one attempt", () => {
  const pr = {
    number: 83,
    branch: "cursor/t-0124",
    title: "T-0124 docs",
    risk: "low",
    ciGreen: true,
    unresolvedThreads: 2,
  };
  assert.equal(isLowRiskAutoMerge(pr), false);
  assert.equal(
    shouldEscalateStaleReview({ ageHours: 7, reviewAttempts: 1, pr }),
    true,
  );
});

test("unreviewed lock past the grace window escalates when it is not auto-merge eligible", () => {
  assert.ok(REVIEW_UNATTEMPTED_GRACE_HOURS > 7);
  const result = decideChecker({
    paused: false,
    openPRs: [],
    tasks: [{ id: "T-0122", status: "in_review" }],
    locks: { "T-0122": { since: hoursBefore(REVIEW_UNATTEMPTED_GRACE_HOURS + 1), pr: 81 } },
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "FORCE_NEEDS_HUMAN");
  assert.equal(result.pr, 81);
});

test("gh list miss still reviews a fresh-enough in_review lease instead of watchdog", () => {
  const result = decideChecker({
    paused: false,
    openPRs: [],
    tasks: [{ id: "T-0122", status: "in_review" }],
    locks: {
      "T-0122": { since: hoursBefore(7), pr: 81, branch: "cursor/t-0122-public-docs-agent-principals" },
    },
    mainShaChanged: true,
    dailyReportDue: true,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "REVIEW");
  assert.equal(result.pr, 81);
  assert.equal(result.branch, "cursor/t-0122-public-docs-agent-principals");
});

test("a ready high-risk PR is left for Maker, not re-escalated", () => {
  const result = decideChecker({
    paused: false,
    openPRs: [
      {
        number: 69,
        branch: "cursor/T-0105-auth-fail-hardening",
        title: "T-0105: Auth-failure hardening",
        risk: "high",
        ciGreen: true,
        unresolvedThreads: 0,
      },
    ],
    tasks: [{ id: "T-0105", status: "ready", retries: 0 }],
    locks: {},
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "IDLE");
});

test("a ready low-risk CI-green PR is still merged", () => {
  const result = decideChecker({
    paused: false,
    openPRs: [
      {
        number: 86,
        branch: "cursor/t-0126",
        title: "T-0126 setup flags",
        risk: "low",
        ciGreen: true,
        unresolvedThreads: 0,
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
      },
    ],
    tasks: [{ id: "T-0126", status: "ready" }],
    locks: {},
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "REVIEW");
  assert.equal(result.autoMerge, true);
  assert.equal(result.rebase, false);
});

test("in_progress stall still escalates", () => {
  const result = decideChecker({
    paused: false,
    openPRs: [],
    tasks: [{ id: "T-0130", status: "in_progress" }],
    locks: { "T-0130": { since: hoursBefore(7) } },
    mainShaChanged: false,
    dailyReportDue: false,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "FORCE_NEEDS_HUMAN");
  assert.match(result.reason, /in_progress/);
});

test("classifyChangeRisk matches the founder deny-list", () => {
  assert.equal(classifyChangeRisk({ paths: ["docs/site/technical.md"] }), "low");
  assert.equal(classifyChangeRisk({ paths: ["packages/lane-memory/src/embed.ts"] }), "low");
  assert.equal(
    classifyChangeRisk({
      paths: ["apps/orbita-api/migrations/optional-agent-principals.sql"],
      diff: [
        "+++ b/apps/orbita-api/migrations/optional-agent-principals.sql",
        '+CREATE TABLE IF NOT EXISTS "agent_principals" (',
      ].join("\n"),
    }),
    "low",
  );
  assert.equal(classifyChangeRisk({ paths: ["packages/lane-auth/src/middleware/auth.ts"] }), "high");
  assert.equal(classifyChangeRisk({ paths: ["apps/orbita-api/src/index.ts"] }), "high");
  assert.equal(classifyChangeRisk({ paths: ["packages/lane-admin/src/routes.ts"] }), "high");
  assert.equal(classifyChangeRisk({ paths: ["packages/lane-admin/src/middleware.ts"] }), "high");
  assert.equal(
    classifyChangeRisk({ paths: ["apps/orbita-api/migrations/drop-old.sql"], diff: "" }),
    null,
  );
  assert.equal(classifyChangeRisk({ paths: [".env.example"] }), "high");
  assert.equal(classifyChangeRisk({ paths: ["packages/lane-credentials/src/service.ts"] }), "high");
  assert.equal(
    classifyChangeRisk({
      paths: ["apps/orbita-api/migrations/drop-old.sql"],
      diff: "+++ b/apps/orbita-api/migrations/drop-old.sql\n+DROP TABLE old_notes;",
    }),
    "high",
  );
  assert.equal(
    classifyChangeRisk({
      paths: ["packages/lane-agent-principals/src/agent-principals-sql-lint.test.ts"],
      diff: "+++ b/packages/lane-agent-principals/src/agent-principals-sql-lint.test.ts\n+  assert.doesNotMatch(sql, /DROP TABLE/);",
    }),
    "low",
  );
});

test("withoutSkippedPrs drops PRs the Checker cannot close", () => {
  const prs = [{ number: 72 }, { number: 81 }, { number: "66" }];
  assert.deepEqual(
    withoutSkippedPrs(prs, [72, "66"]).map((p) => p.number),
    [81],
  );
});

test("isCiGreen requires verify and e2e-tier-a success", () => {
  assert.equal(isCiGreen(greenChecks), true);
  assert.equal(isCiGreen([{ name: "verify", status: "COMPLETED", conclusion: "SUCCESS" }]), false);
  assert.equal(
    isCiGreen([
      ...greenChecks,
      { name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
    ]),
    false,
  );
  assert.equal(isCiGreen(null), false);
  assert.equal(isLowRiskAutoMerge({ risk: "low", ciGreen: true, unresolvedThreads: null }), false);
  assert.equal(isLowRiskAutoMerge({ risk: null, ciGreen: true, unresolvedThreads: 0 }), false);
});

test("destructive SQL split across added lines is high risk", () => {
  assert.equal(
    classifyChangeRisk({
      paths: ["apps/orbita-api/migrations/drop.sql"],
      diff: "+++ b/apps/orbita-api/migrations/drop.sql\n+DROP\n+TABLE customer_data;",
    }),
    "high",
  );
  assert.equal(
    classifyChangeRisk({
      paths: ["apps/orbita-api/migrations/delete.sql"],
      diff: "+++ b/apps/orbita-api/migrations/delete.sql\n+DELETE\n+FROM customer_data;",
    }),
    "high",
  );
});

test("a PR with no backlog task is still reviewed", () => {
  const result = decideChecker({
    paused: false,
    openPRs: [
      {
        number: 12,
        branch: "cursor/docs-report",
        title: "Weekly autopilot report",
        risk: "low",
        ciGreen: true,
        unresolvedThreads: 0,
      },
    ],
    tasks: [],
    locks: {},
    mainShaChanged: true,
    dailyReportDue: true,
    weeklyReportDue: false,
    nowMs: NOW,
  });
  assert.equal(result.action, "REVIEW");
  assert.equal(result.autoMerge, true);
});

test("file and thread pages stay unknown when truncated", () => {
  assert.equal(prPathsFromFilePages([{ filename: "docs/a.md" }]), null);
  assert.equal(
    unresolvedThreadCount([{ nodes: [{ isResolved: true }], hasNextPage: true }]),
    null,
  );
});

test("orbita risk-paths.json is required and a broken file is not empty", () => {
  const text = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../../docs/autopilot/risk-paths.json"),
    "utf8",
  );
  const parsed = interpretRiskPaths({ text, required: true });
  assert.equal(parsed.ok, true);
  assert.ok(parsed.patterns.some((p) => p.includes("orbita-api")));
  assert.equal(interpretRiskPaths({ missing: true, required: true }).ok, false);
  assert.equal(interpretRiskPaths({ text: "{", required: true }).ok, false);
  assert.equal(interpretRiskPaths({ text: '{"patterns":"nope"}', required: true }).ok, false);
  assert.equal(isLowRiskAutoMerge({ ciGreen: true, unresolvedThreads: 0 }), false);
  assert.equal(
    classifyChangeRiskCore({ paths: ["apps/orbita-api/src/index.ts"] }),
    "low",
  );
});

test("classifyChangeRisk: auth entry points and agent principals are high risk", () => {
  for (const p of [
    "apps/orbita-api/src/index.ts",
    "packages/lane-admin/src/routes.ts",
    "packages/lane-admin/src/session.ts",
    "packages/lane-agent-principals/src/scopes.ts",
  ]) {
    assert.equal(classifyChangeRisk({ paths: [p] }), "high", p);
    assert.equal(classifyChangeRiskCore({ paths: [p] }), "low", `${p} stays out of the framework list`);
  }
  assert.equal(classifyChangeRisk({ paths: ["docs/site/technical.md"] }), "low");
  assert.ok(extraPatterns.some((p) => p.includes("orbita-api")));
  assert.ok(extraPatterns.some((p) => p.includes("lane-admin")));
  assert.ok(extraPatterns.some((p) => p.includes("lane-agent-principals")));
});
