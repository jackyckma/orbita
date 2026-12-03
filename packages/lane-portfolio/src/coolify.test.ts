import { describe, expect, it, vi } from "vitest";
import { collectPortfolioDeployReports } from "./collect-deploy.js";
import {
  coolifyApiUrl,
  fetchCoolifyProjectDeployments,
  mapCoolifyDeploymentStatus,
} from "./coolify.js";
import type { PortfolioProject } from "./types.js";

const period = {
  since: "2026-12-02T06:30:00.000Z",
  until: "2026-12-03T06:30:00.000Z",
};

const ORBITA_UUID = "wtbjxr5k24nsiw624qqa7vl2";

function project(
  partial: Partial<PortfolioProject> & Pick<PortfolioProject, "slug">,
): PortfolioProject {
  return {
    display_name: partial.slug,
    github: `jackyckma/${partial.slug}`,
    github_default_branch: "main",
    zeabur_project_name: partial.slug,
    runtime_report_url: null,
    expected_cadence_hours: 24,
    enabled: true,
    ...partial,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("coolifyApiUrl", () => {
  it("appends /api/v1 once", () => {
    expect(coolifyApiUrl("https://coolify.example.com/", "/applications/abc")).toBe(
      "https://coolify.example.com/api/v1/applications/abc",
    );
    expect(
      coolifyApiUrl("https://coolify.example.com/api/v1", "applications/abc"),
    ).toBe("https://coolify.example.com/api/v1/applications/abc");
  });
});

describe("mapCoolifyDeploymentStatus", () => {
  it("maps finished and failed onto the report status words", () => {
    expect(mapCoolifyDeploymentStatus("finished")).toBe("SUCCESS");
    expect(mapCoolifyDeploymentStatus("failed")).toBe("FAILED");
    expect(mapCoolifyDeploymentStatus("in_progress")).toBe("DEPLOYING");
  });
});

describe("fetchCoolifyProjectDeployments", () => {
  it("reads application status and in-period deployment sha with a bearer token", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      const auth = new Headers(init?.headers).get("authorization");
      expect(auth).toBe("Bearer test-token");
      expect(href.startsWith("https://coolify.example.com/api/v1/")).toBe(true);
      if (href.includes(`/deployments/applications/${ORBITA_UUID}`)) {
        return jsonResponse({
          count: 2,
          deployments: [
            {
              deployment_uuid: "dep-old",
              application_name: "orbita-api",
              commit: "1111111aaaaaaa",
              commit_message: "old",
              status: "finished",
              created_at: "2026-11-01T00:00:00.000Z",
              updated_at: "2026-11-01T00:10:00.000Z",
            },
            {
              deployment_uuid: "dep-new",
              application_name: "orbita-api",
              server_name: "netcup",
              commit: "abc1234def567890",
              commit_message: "ship api",
              status: "finished",
              created_at: "2026-12-02T18:00:00.000Z",
              updated_at: "2026-12-02T18:04:00.000Z",
              logs: "build ok",
            },
          ],
        });
      }
      if (href.includes(`/applications/${ORBITA_UUID}`)) {
        return jsonResponse({
          uuid: ORBITA_UUID,
          name: "orbita-api",
          status: "running:healthy",
          git_commit_sha: "abc1234def567890",
        });
      }
      return jsonResponse({ message: "missing" }, 404);
    });

    const result = await fetchCoolifyProjectDeployments(
      [{ uuid: ORBITA_UUID, name: "orbita-api" }],
      period,
      {
        baseUrl: "https://coolify.example.com",
        token: "test-token",
        fetchImpl: fetchImpl as typeof fetch,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.hostApplicationStatus).toBe("orbita-api=running:healthy");
    expect(result.deployments).toHaveLength(1);
    expect(result.deployments[0]?.commitSha).toBe("abc1234def567890");
    expect(result.deployments[0]?.status).toBe("SUCCESS");
    expect(result.deployments[0]?.environmentName).toBe("netcup");
  });

  it("returns a failed result on HTTP 401 without echoing the token", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ message: "unauthenticated" }, 401));
    const result = await fetchCoolifyProjectDeployments(
      [{ uuid: ORBITA_UUID, name: "orbita-api" }],
      period,
      {
        baseUrl: "https://coolify.example.com",
        token: "super-secret-token",
        fetchImpl: fetchImpl as typeof fetch,
      },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/HTTP 401/);
    expect(result.error).not.toContain("super-secret-token");
  });
});

describe("collectPortfolioDeployReports", () => {
  const orbita = project({
    slug: "orbita",
    coolify_applications: [{ uuid: ORBITA_UUID, name: "orbita-api" }],
  });
  const unmapped = project({
    slug: "ai-transformation",
    coolify_applications: [],
  });

  it("writes a deploy report whose source_sha joins the Coolify commit and skips unmapped projects", async () => {
    const notes: Array<{ id?: string; body: string; frontmatter?: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.includes("/deployments/applications/")) {
        return jsonResponse({
        count: 1,
        deployments: [
          {
            deployment_uuid: "dep-1",
            application_name: "orbita-api",
            commit: "abc1234def567890",
            status: "finished",
            created_at: "2026-12-03T01:00:00.000Z",
            updated_at: "2026-12-03T01:05:00.000Z",
          },
        ],
      });
      }
      return jsonResponse({
        uuid: ORBITA_UUID,
        name: "orbita-api",
        status: "running:healthy",
      });
    });

    const result = await collectPortfolioDeployReports({
      clientId: "hub-tenant",
      period,
      token: "test-token",
      baseUrl: "https://coolify.example.com",
      projects: [orbita, unmapped],
      fetchImpl: fetchImpl as typeof fetch,
      generatedAt: "2026-12-03T06:30:00.000Z",
      putNote: async (input) => {
        notes.push(input);
        return { id: input.id ?? "note" };
      },
    });

    expect(result.skipped).toEqual([
      { project: "ai-transformation", reason: "not_configured" },
    ]);
    expect(result.failures).toEqual([]);
    expect(result.reports).toHaveLength(1);
    const report = result.reports[0]!;
    expect(report.edge).toBe("deploy");
    expect(report.schema_version).toBe("1.1");
    expect(report.status).toBe("ok");
    expect(report.source_sha).toBe("abc1234def567890");
    expect(report.sha_confidence).toBe("commit");
    expect(report.sections.find((s) => s.id === "autopilot")?.body).toMatch(
      /running:healthy/,
    );
    expect(report.sections.find((s) => s.id === "ask")?.body).not.toMatch(/Zeabur/i);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.frontmatter?.source_sha).toBe("abc1234def567890");
    expect(notes[0]?.body).toContain("orbita-hub-report-json");
  });

  it("does not call Coolify for a project with no application uuid", async () => {
    const fetchImpl = vi.fn();
    const result = await collectPortfolioDeployReports({
      period,
      token: "test-token",
      baseUrl: "https://coolify.example.com",
      projects: [unmapped],
      fetchImpl: fetchImpl as typeof fetch,
      putNote: async () => {
        throw new Error("should not write a note");
      },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.noteIds).toEqual([]);
    expect(result.reports).toEqual([]);
    expect(result.skipped[0]?.reason).toBe("not_configured");
  });

  it("records a failed report when the token is missing, without calling the network", async () => {
    const fetchImpl = vi.fn();
    const result = await collectPortfolioDeployReports({
      clientId: "hub-tenant",
      period,
      token: "",
      baseUrl: "https://coolify.example.com",
      projects: [orbita],
      fetchImpl: fetchImpl as typeof fetch,
      putNote: async (input) => ({ id: input.id ?? "n" }),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.reports[0]?.status).toBe("failed");
    expect(result.reports[0]?.error).toMatch(/coolify_api/);
    expect(result.reports[0]?.sections.find((s) => s.id === "ask")?.body).toMatch(
      /COOLIFY_BASE_URL/,
    );
    expect(result.failures[0]?.project).toBe("orbita");
  });
});
