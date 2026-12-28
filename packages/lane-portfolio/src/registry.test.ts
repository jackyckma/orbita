import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildPortfolioBrief, compactPortfolioBrief } from "./brief.js";
import { personalJackyCharterSeeds } from "./charter/seeds.js";
import type { ProjectCharter } from "./charter/types.js";
import { isLikelyPrivateRepo, loadPortfolioRegistry } from "./registry.js";
import type { PortfolioProject, PortfolioRegistry } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));
const registryPaths = [
  join(here, "../data/portfolio-registry.json"),
  join(here, "../../../docs/personal-steward/portfolio-registry.json"),
];

function readRegistry(path: string): PortfolioRegistry {
  return JSON.parse(readFileSync(path, "utf8")) as PortfolioRegistry;
}

function charters(): ProjectCharter[] {
  return personalJackyCharterSeeds.map((seed) => ({
    ...seed,
    id: seed.slug,
    client_id: "personal-jacky",
    updated_at: "2026-12-09T00:00:00.000Z",
    updated_by: "seed",
  }));
}

function expectCovered(registry: PortfolioRegistry) {
  const bySlug = Object.fromEntries(
    registry.projects.map((project) => [project.slug, project]),
  ) as Record<string, PortfolioProject>;
  expect(bySlug["jackyma-info"]).toMatchObject({
    github: "jackyckma/AutoOrbit",
    github_default_branch: "main",
    enabled: true,
    runtime_report_url: null,
    zeabur_project_name: null,
  });
  expect(bySlug["agent-mind-en"]).toMatchObject({
    github: "jackyckma/agent_system_book",
    github_default_branch: "main",
    enabled: true,
    runtime_report_url: null,
    zeabur_project_name: null,
  });
  expect(bySlug["jackyma-info"]?.coolify_applications ?? []).toEqual([
    { uuid: "j6hlq608opn5dmqrnxnol0dd", name: "consultant" },
  ]);
  expect(bySlug["agent-mind-en"]?.coolify_applications ?? []).toEqual([]);
  expect(isLikelyPrivateRepo(bySlug["jackyma-info"]!)).toBe(false);
  expect(isLikelyPrivateRepo(bySlug["agent-mind-en"]!)).toBe(false);
  expect(bySlug["jackyma-info"]?.slug).toBe(
    personalJackyCharterSeeds.find((seed) => seed.repos.includes("jackyckma/AutoOrbit"))
      ?.slug,
  );
  expect(bySlug["agent-mind-en"]?.slug).toBe(
    personalJackyCharterSeeds.find((seed) =>
      seed.repos.includes("jackyckma/agent_system_book"),
    )?.slug,
  );
}

describe("portfolio registry charter coverage", () => {
  it("keeps the docs registry and the package fallback in sync for the new rows", () => {
    const docs = readRegistry(registryPaths[1]!).projects;
    const bundled = readRegistry(registryPaths[0]!).projects;
    expect(bundled).toEqual(docs);
    expectCovered({ projects: docs });
  });

  it("shows jackyma-info on the compact brief, joined to its tier-2 charter", () => {
    const registry = loadPortfolioRegistry();
    expectCovered(registry);
    const period = {
      since: "2026-12-08T08:00:00.000Z",
      until: "2026-12-09T08:00:00.000Z",
    };
    const brief = compactPortfolioBrief(
      buildPortfolioBrief({
        registry,
        notes: [
          {
            id: "jackyma-morning",
            updated_at: "2026-12-09T06:05:00.000Z",
            frontmatter: {
              type: "report",
              project: "jackyma-info",
              edge: "repo",
              source_sha: "abc1234def",
            },
            body: "",
            parsed_report: {
              status: "degraded",
              source_sha: "abc1234def",
              sections: [
                {
                  id: "shipped",
                  title: "Shipped",
                  body: "No commits on the default branch in this period.\nOpen pull requests:\n- #4 `invoice`: extra login mail",
                },
                { id: "needs_founder", title: "Needs", body: "none" },
                {
                  id: "risks",
                  title: "Risks",
                  body: "PR listing forbidden — github_read token lacks Pull requests:read",
                },
                { id: "ask", title: "Ask", body: "none" },
              ],
            },
          },
        ],
        period,
        referenceTime: "2026-12-09T08:00:00.000Z",
        charters: charters(),
      }),
    );

    const jacky = brief.projects.find((item) => item.slug === "jackyma-info");
    expect(jacky).toMatchObject({
      slug: "jackyma-info",
      priority_tier: 2,
      autonomy_level: "high",
      charter_status: "active",
      effective_tier: 2,
    });
    expect(jacky?.edges).toEqual([
      expect.objectContaining({
        edge: "repo",
        status: "degraded",
        source_sha: "abc1234",
      }),
      expect.objectContaining({
        edge: "deploy",
        status: null,
        source_sha: null,
        updated_at: null,
      }),
    ]);
    expect(jacky?.edges[0]?.sections.shipped).toContain("#4");
    expect(jacky?.edges[0]?.sections.risks).toContain("Pull requests:read");
    expect(jacky?.staleness).toEqual([
      expect.objectContaining({
        edge: "deploy",
        status: "stale",
        message: "deploy line: no report ever collected for jackyma-info",
      }),
    ]);

    const book = brief.projects.find((item) => item.slug === "agent-mind-en");
    expect(book).toMatchObject({
      slug: "agent-mind-en",
      priority_tier: 4,
      charter_status: "active",
    });
    expect(book?.staleness[0]?.message).toContain(
      "no report ever collected for agent-mind-en",
    );
    expect(brief.projects.some((item) => item.slug === "kongstory")).toBe(false);
  });
});
