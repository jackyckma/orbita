import { describe, expect, it } from "vitest";
import { PR_LISTING_FORBIDDEN_RISK } from "./github.js";
import { normalizeRepoReport, extractTaskIds, reportToNoteBody } from "./normalize.js";
import type { FetchedAutopilotFiles } from "./types.js";

const emptyFiles = (): FetchedAutopilotFiles => ({
  backlog: { tasks: [] },
  roadmap: {},
  locks: { locks: {} },
  pauseState: { paused: false },
  decisions: { decisions: [] },
  latestReport: null,
  missingOptional: [],
});

describe("extractTaskIds", () => {
  it("finds T-xxxx ids", () => {
    expect(extractTaskIds("Merge T-0051 and fix T-0040")).toEqual([
      "T-0051",
      "T-0040",
    ]);
  });
});

describe("normalizeRepoReport", () => {
  it("sets edge repo and schema 1.1", () => {
    const report = normalizeRepoReport({
      project: "orbita",
      period: { since: "2026-08-12T00:00:00Z", until: "2026-08-13T00:00:00Z" },
      generatedAt: "2026-08-13T01:00:00Z",
      sourceSha: "abc123",
      files: emptyFiles(),
      commits: [],
      previousAsk: null,
    });
    expect(report.edge).toBe("repo");
    expect(report.schema_version).toBe("1.1");
    expect(report.status).toBe("ok");
    expect(report.sections).toHaveLength(6);
    expect(report.sections.map((s) => s.id)).toEqual([
      "intent_vs_actual",
      "shipped",
      "needs_founder",
      "autopilot",
      "risks",
      "ask",
    ]);
    expect(report.sections.find((s) => s.id === "intent_vs_actual")?.body).toBe(
      "none",
    );
  });

  it("surfaces fetchError as failed, never empty success", () => {
    const report = normalizeRepoReport({
      project: "powerhouse",
      period: { since: "2026-08-12T00:00:00Z", until: "2026-08-13T00:00:00Z" },
      generatedAt: "2026-08-13T01:00:00Z",
      sourceSha: null,
      files: emptyFiles(),
      commits: [],
      previousAsk: null,
      fetchError: "GitHub 404 for registered private repo",
    });
    expect(report.status).toBe("failed");
    expect(report.edge).toBe("repo");
    expect(report.error).toMatch(/404/);
    expect(report.sections.find((s) => s.id === "ask")?.body).not.toBe("none");
  });

  it("derives shipped + needs_founder + risks from backlog and commits", () => {
    const files = emptyFiles();
    files.backlog = {
      tasks: [
        {
          id: "T-0001",
          title: "Done thing",
          status: "done",
          retries: 0,
          feedback: [],
        },
        {
          id: "T-0002",
          title: "Needs you",
          status: "needs_human",
          retries: 0,
          feedback: [],
        },
        {
          id: "T-0003",
          title: "Flaky",
          status: "ready",
          retries: 2,
          feedback: [],
        },
        {
          id: "T-0004",
          title: "Idle ready",
          status: "ready",
          retries: 0,
          feedback: [],
        },
      ],
    };
    files.locks = {
      locks: {
        "T-0099": { by: "maker", since: "2026-08-13T00:00:00Z", branch: null, pr: null },
      },
    };
    files.pauseState = { paused: true, by: "founder" };
    files.decisions = {
      decisions: [{ id: "D-009", status: "open", title: "Pick a color" }],
    };

    const report = normalizeRepoReport({
      project: "orbita",
      period: { since: "2026-08-12T00:00:00Z", until: "2026-08-13T00:00:00Z" },
      generatedAt: "2026-08-13T01:00:00Z",
      sourceSha: "deadbeef",
      files,
      commits: [
        {
          sha: "111aaaa",
          message: "feat: land T-0001\n\nCo-authored-by: bot",
          date: "2026-08-12T12:00:00Z",
        },
      ],
      previousAsk: "Unblock T-0001: Done thing",
    });

    const shipped = report.sections.find((s) => s.id === "shipped")!.body;
    expect(shipped).toContain("T-0001");
    expect(shipped).toContain("111aaaa");

    const needs = report.sections.find((s) => s.id === "needs_founder")!.body;
    expect(needs).toContain("T-0002");
    expect(needs).toContain("D-009");

    const auto = report.sections.find((s) => s.id === "autopilot")!.body;
    expect(auto).toContain("needs_human=1");
    expect(auto).toContain("T-0099");
    expect(auto).toMatch(/pause-state: set/);

    const risks = report.sections.find((s) => s.id === "risks")!.body;
    expect(risks).toContain("retries=2");
    expect(risks).toContain("T-0004");

    const ask = report.sections.find((s) => s.id === "ask")!.body;
    expect(ask).toContain("T-0002");

    const intent = report.sections.find((s) => s.id === "intent_vs_actual")!.body;
    expect(intent).toContain("Matched");
    expect(intent).toContain("T-0001");

    const body = reportToNoteBody(report);
    expect(body).toContain('edge":"repo"');
    expect(body).toContain("schema_version: 1.1");
  });

  it("treats open pull requests as progress when the default branch is quiet", () => {
    const report = normalizeRepoReport({
      project: "agent-mind-en",
      period: { since: "2026-12-08T06:00:00Z", until: "2026-12-09T06:00:00Z" },
      generatedAt: "2026-12-09T06:05:00Z",
      sourceSha: "deadbeef",
      files: emptyFiles(),
      commits: [],
      pullRequests: [
        {
          number: 12,
          title: "T-0099 chapter",
          branch: "chapter-memory",
          draft: true,
          updatedAt: "2026-12-08T22:00:00Z",
        },
      ],
      previousAsk: "Unblock T-0099: chapter",
    });

    expect(report.status).toBe("ok");
    const shipped = report.sections.find((s) => s.id === "shipped")!.body;
    expect(shipped).not.toBe("none");
    expect(shipped).toContain("No commits on the default branch in this period.");
    expect(shipped).toContain("#12");
    expect(shipped).toContain("draft");
    expect(shipped).toContain("chapter-memory");
    expect(shipped).toContain("T-0099");

    const intent = report.sections.find((s) => s.id === "intent_vs_actual")!.body;
    expect(intent).toContain("Matched in commits or open pull requests: T-0099");
  });

  it("degrades when pull request listing is forbidden and still reports commits", () => {
    expect(PR_LISTING_FORBIDDEN_RISK).toBe(
      "PR listing forbidden — github_read token lacks Pull requests:read",
    );
    const report = normalizeRepoReport({
      project: "jackyma-info",
      period: { since: "2026-12-08T06:00:00Z", until: "2026-12-09T06:00:00Z" },
      generatedAt: "2026-12-09T06:05:00Z",
      sourceSha: "abc1234def",
      files: emptyFiles(),
      commits: [
        {
          sha: "abc1234def",
          message: "fix invoice mail",
          date: "2026-12-08T18:00:00Z",
        },
      ],
      prListingRisk: PR_LISTING_FORBIDDEN_RISK,
      previousAsk: null,
    });

    expect(report.status).toBe("degraded");
    expect(report.error).toBeUndefined();
    expect(report.sections.find((s) => s.id === "shipped")?.body).toContain(
      "abc1234",
    );
    expect(report.sections.find((s) => s.id === "risks")?.body).toBe(
      PR_LISTING_FORBIDDEN_RISK,
    );
  });

  it("puts needs_human replies on needs_founder items without changing the body line", () => {
    const files = emptyFiles();
    files.backlog = {
      tasks: [
        {
          id: "T-0100",
          title: "Pick API shape",
          status: "needs_human",
          suggested_replies: ["REST", "GraphQL", "defer"],
          silent_default: "defer",
          feedback: [],
        },
      ],
    };
    const report = normalizeRepoReport({
      project: "orbita",
      period: { since: "2026-08-12T00:00:00Z", until: "2026-08-13T00:00:00Z" },
      generatedAt: "2026-08-13T01:00:00Z",
      sourceSha: "abc",
      files,
      commits: [],
      previousAsk: null,
    });
    const section = report.sections.find((s) => s.id === "needs_founder")!;
    expect(section.body).toBe(
      "- T-0100: Pick API shape — needs founder judgment",
    );
    expect(section.items).toHaveLength(1);
    expect(section.items![0]).toEqual({
      text: "T-0100: Pick API shape — needs founder judgment",
      suggested_replies: ["REST", "GraphQL", "defer"],
      silent_default: "defer",
    });
  });

  it("maps open decision options to suggested_replies and silent_default", () => {
    const files = emptyFiles();
    files.decisions = {
      decisions: [
        {
          id: "D-100",
          status: "open",
          title: "Launch gate",
          options: [
            { id: "A", label: "Ship now" },
            { id: "B", label: "Wait" },
            { id: "C", label: "Kill" },
          ],
          default_if_silent: "A",
        },
        {
          id: "D-101",
          status: "open",
          title: "Solo option",
          options: [{ id: "only", label: "Yes" }],
        },
      ],
    };
    const report = normalizeRepoReport({
      project: "orbita",
      period: { since: "2026-08-12T00:00:00Z", until: "2026-08-13T00:00:00Z" },
      generatedAt: "2026-08-13T01:00:00Z",
      sourceSha: "abc",
      files,
      commits: [],
      previousAsk: null,
    });
    const section = report.sections.find((s) => s.id === "needs_founder")!;
    expect(section.items).toHaveLength(1);
    expect(section.items![0]?.suggested_replies).toEqual([
      "Ship now",
      "Wait",
      "Kill",
    ]);
    expect(section.items![0]?.silent_default).toBe("Ship now");
    expect(section.body).toContain("D-101");
    expect(section.items!.every((i) => !i.text.includes("D-101"))).toBe(true);
  });

  it("routes in_review and waiting needs_human to waiting_on_external", () => {
    const files = emptyFiles();
    files.backlog = {
      tasks: [
        {
          id: "T-0200",
          title: "Checker PR",
          status: "in_review",
          feedback: [],
        },
        {
          id: "T-0201",
          title: "Vendor SLA",
          status: "needs_human",
          waiting_on: "third-party reply",
          feedback: [],
        },
      ],
    };
    const generatedAt = "2026-08-13T01:00:00Z";
    const report = normalizeRepoReport({
      project: "orbita",
      period: { since: "2026-08-12T00:00:00Z", until: "2026-08-13T00:00:00Z" },
      generatedAt,
      sourceSha: "abc",
      files,
      commits: [],
      previousAsk: null,
    });
    const needs = report.sections.find((s) => s.id === "needs_founder")!.body;
    expect(needs).toBe("none");
    expect(report.waiting_on_external).toEqual([
      {
        item: "T-0200: Checker PR",
        waiting_on: "review",
        since: generatedAt,
      },
      {
        item: "T-0201: Vendor SLA — needs founder judgment",
        waiting_on: "third-party reply",
        since: generatedAt,
      },
    ]);
  });
});
