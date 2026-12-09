import { describe, expect, it } from "vitest";
import { collectPortfolioGitReports } from "./collect.js";
import {
  fetchProjectAutopilotFromGithub,
  PR_LISTING_FORBIDDEN_RISK,
  PR_LISTING_REQUEST_FAILED_RISK,
} from "./github.js";
import { normalizeRepoReport } from "./normalize.js";
import type { PortfolioProject } from "./types.js";

const TOKEN = "ghp_test_secret_value";
const REPO = "jackyckma/agent_system_book";

const project: PortfolioProject = {
  slug: "agent-mind-en",
  display_name: "Agent Mind (EN)",
  github: REPO,
  github_default_branch: "main",
  zeabur_project_name: null,
  runtime_report_url: null,
  expected_cadence_hours: 24,
  enabled: true,
  notes: "English book. Work is on branches.",
};

const period = {
  since: "2026-12-08T06:00:00.000Z",
  until: "2026-12-09T06:00:00.000Z",
};

type Scene = {
  files: "present" | "missing";
  commits: "list" | "empty" | "denied";
  pulls: "open" | "forbidden" | "error";
  privateRepo?: boolean;
};

function fileResponse(value: unknown): Response {
  const content = Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  return Response.json({ content, encoding: "base64", sha: "filesha" });
}

function requestHref(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function mockFetch(scene: Scene, seen: URL[]): typeof fetch {
  const impl: typeof fetch = async (input, init) => {
    const href = requestHref(input);
    const url = new URL(href);
    seen.push(url);
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (!auth.includes(TOKEN)) {
      return Response.json({ message: "no auth" }, { status: 401 });
    }
    const path = url.pathname;
    if (path.endsWith("/pulls")) {
      if (scene.pulls === "forbidden") {
        return Response.json(
          { message: "Resource not accessible by integration" },
          { status: 403 },
        );
      }
      if (scene.pulls === "error") {
        return Response.json({ message: "boom" }, { status: 502 });
      }
      return Response.json([
        {
          number: 12,
          title: "T-0099 chapter",
          draft: true,
          updated_at: "2026-12-08T22:00:00Z",
          head: { ref: "chapter-memory" },
        },
      ]);
    }
    if (path.endsWith("/commits")) {
      if (scene.commits === "denied") {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if (scene.commits === "empty") return Response.json([]);
      return Response.json([
        {
          sha: "abc1234def5678",
          commit: {
            message: "land a paragraph",
            committer: { date: "2026-12-08T12:00:00Z" },
          },
        },
      ]);
    }
    if (path.includes("/contents/")) {
      if (scene.files === "missing") {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if (path.endsWith("/backlog.json")) return fileResponse({ tasks: [] });
      if (path.endsWith("/roadmap.json")) return fileResponse({});
      if (path.endsWith("/locks.json")) return fileResponse({ locks: {} });
      if (path.endsWith("/pause-state.json")) {
        return fileResponse({ paused: false });
      }
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    if (path.includes("/git/ref/")) {
      return Response.json({ object: { sha: "deadbeefcafebabe" } });
    }
    if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) {
      return Response.json({
        private: scene.privateRepo === true,
        default_branch: "main",
      });
    }
    return Response.json({ message: `unmocked ${path}` }, { status: 500 });
  };
  return impl;
}

async function fetchScene(scene: Scene) {
  const seen: URL[] = [];
  const result = await fetchProjectAutopilotFromGithub(project, period, {
    token: TOKEN,
    fetchImpl: mockFetch(scene, seen),
  });
  return { result, seen };
}

describe("fetchProjectAutopilotFromGithub pull requests", () => {
  it("keeps commits and records the Pull requests:read risk on HTTP 403", async () => {
    const { result, seen } = await fetchScene({
      files: "present",
      commits: "list",
      pulls: "forbidden",
      privateRepo: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.commits).toHaveLength(1);
    expect(result.commits[0]?.sha).toBe("abc1234def5678");
    expect(result.pullRequests).toEqual([]);
    expect(result.prListingRisk).toBe(PR_LISTING_FORBIDDEN_RISK);
    const pulls = seen.find((url) => url.pathname.endsWith("/pulls"));
    expect(pulls?.searchParams.get("state")).toBe("open");
    expect(JSON.stringify(result)).not.toContain(TOKEN);

    const report = normalizeRepoReport({
      project: project.slug,
      period,
      generatedAt: "2026-12-09T06:05:00.000Z",
      sourceSha: result.sourceSha,
      files: result.files,
      commits: result.commits,
      pullRequests: result.pullRequests,
      prListingRisk: result.prListingRisk,
      previousAsk: null,
    });
    expect(report.status).toBe("degraded");
    expect(report.error).toBeUndefined();
  });

  it("does not treat a quiet main branch as empty when an open pull request exists", async () => {
    const { result } = await fetchScene({
      files: "missing",
      commits: "empty",
      pulls: "open",
      privateRepo: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.commits).toEqual([]);
    expect(result.files.backlog).toBeNull();
    expect(result.files.missingOptional).toContain("docs/autopilot/backlog.json");
    expect(result.pullRequests[0]).toMatchObject({
      number: 12,
      title: "T-0099 chapter",
      branch: "chapter-memory",
      draft: true,
    });
    expect(result.prListingRisk).toBeNull();

    const report = normalizeRepoReport({
      project: project.slug,
      period,
      generatedAt: "2026-12-09T06:05:00.000Z",
      sourceSha: result.sourceSha,
      files: result.files,
      commits: result.commits,
      pullRequests: result.pullRequests,
      prListingRisk: result.prListingRisk,
      previousAsk: null,
    });
    expect(report.status).not.toBe("failed");
    const shipped = report.sections.find((s) => s.id === "shipped")!.body;
    expect(shipped).not.toBe("none");
    expect(shipped).toContain("#12");
  });

  it("still fails a private repo when autopilot files and commits are both unreadable", async () => {
    const { result, seen } = await fetchScene({
      files: "missing",
      commits: "denied",
      pulls: "open",
      privateRepo: true,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("FAILURE");
    expect(result.error).toContain("docs/autopilot/backlog.json");
    expect(seen.some((url) => url.pathname.endsWith("/pulls"))).toBe(false);
    expect(result.error).not.toContain(TOKEN);
  });

  it("degrades on a non-403 pull listing error without dropping commits", async () => {
    const { result } = await fetchScene({
      files: "present",
      commits: "list",
      pulls: "error",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.commits).toHaveLength(1);
    expect(result.prListingRisk).toBe("PR listing unavailable — GitHub HTTP 502");
  });
});

describe("collectPortfolioGitReports pull listing", () => {
  it("writes a degraded note instead of a failed report when listing pull requests is forbidden", async () => {
    const seen: URL[] = [];
    const notes: Array<{ body: string; frontmatter?: Record<string, unknown> }> = [];
    const collected = await collectPortfolioGitReports({
      period,
      token: TOKEN,
      projects: [project],
      generatedAt: "2026-12-09T06:05:00.000Z",
      fetchImpl: mockFetch(
        { files: "present", commits: "list", pulls: "forbidden", privateRepo: true },
        seen,
      ),
      putNote: async (input) => {
        notes.push({ body: input.body, frontmatter: input.frontmatter });
        return { id: input.id ?? "note" };
      },
    });

    expect(collected.failures).toEqual([]);
    expect(collected.reports[0]?.status).toBe("degraded");
    expect(collected.reports[0]?.error).toBeUndefined();
    expect(notes[0]?.frontmatter).toMatchObject({
      type: "report",
      project: "agent-mind-en",
      edge: "repo",
      status: "degraded",
    });
    expect(notes[0]?.body).toContain(PR_LISTING_FORBIDDEN_RISK);
    expect(notes[0]?.body).toContain("abc1234");
    expect(JSON.stringify(notes)).not.toContain(TOKEN);
  });

  it("writes this project's commits and continues when pull listing throws", async () => {
    const seen: URL[] = [];
    const inner = mockFetch(
      { files: "present", commits: "list", pulls: "open", privateRepo: true },
      seen,
    );
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(requestHref(input));
      if (url.pathname === `/repos/${REPO}/pulls`) {
        throw new Error(`The operation was aborted due to timeout ${TOKEN}`);
      }
      return inner(input, init);
    };
    const notes: Array<{ body: string; frontmatter?: Record<string, unknown> }> = [];
    const collected = await collectPortfolioGitReports({
      period,
      token: TOKEN,
      projects: [
        project,
        {
          ...project,
          slug: "jackyma-info",
          display_name: "jackyma.info",
          github: "jackyckma/AutoOrbit",
        },
      ],
      generatedAt: "2026-12-09T06:05:00.000Z",
      fetchImpl,
      putNote: async (input) => {
        notes.push({ body: input.body, frontmatter: input.frontmatter });
        return { id: input.id ?? "note" };
      },
    });

    expect(collected.failures).toEqual([]);
    expect(collected.reports.map((report) => report.project)).toEqual([
      "agent-mind-en",
      "jackyma-info",
    ]);
    expect(collected.reports[0]?.status).toBe("degraded");
    expect(collected.reports[0]?.sections.find((section) => section.id === "risks")?.body).toBe(
      PR_LISTING_REQUEST_FAILED_RISK,
    );
    expect(collected.reports[0]?.sections.find((section) => section.id === "shipped")?.body).toContain(
      "abc1234",
    );
    expect(collected.reports[1]?.status).toBe("ok");
    expect(notes).toHaveLength(2);
    expect(JSON.stringify(collected.reports)).not.toContain(TOKEN);
    expect(JSON.stringify(notes)).not.toContain(TOKEN);
  });
});
