import { describe, expect, it } from "vitest";
import { buildPortfolioBrief, compactPortfolioBrief } from "./brief.js";
import type { PortfolioReportNote } from "./brief.js";
import { personalJackyCharterSeeds } from "./charter/seeds.js";
import type { ProjectCharter } from "./charter/types.js";
import type { PortfolioProject, PortfolioRegistry } from "./types.js";

const NO_CHARTER = {
  priority_tier: null,
  autonomy_level: null,
  temp_boost: null,
  effective_tier: null,
  charter_status: null,
};

const registry: PortfolioRegistry = {
  projects: [
    {
      slug: "healthy",
      display_name: "Healthy Project",
      github: "org/healthy",
      github_default_branch: "main",
      zeabur_project_name: "healthy",
      coolify_applications: [{ uuid: "app-healthy", name: "api" }],
      runtime_report_url: null,
      expected_cadence_hours: 24,
      enabled: true,
    },
    {
      slug: "stale-project",
      display_name: "Stale Project",
      github: "org/stale",
      github_default_branch: "main",
      zeabur_project_name: null,
      runtime_report_url: null,
      expected_cadence_hours: 24,
      enabled: true,
    },
    {
      slug: "undeployed",
      display_name: "Undeployed Merge",
      github: "org/undeployed",
      github_default_branch: "main",
      zeabur_project_name: "undeployed",
      coolify_applications: [{ uuid: "app-undeployed", name: "api" }],
      runtime_report_url: null,
      expected_cadence_hours: 24,
      enabled: true,
    },
  ],
};

function repoNote(
  project: string,
  updatedAt: string,
  report: Record<string, unknown>,
): PortfolioReportNote {
  return {
    id: `${project}-repo-${updatedAt}`,
    updated_at: updatedAt,
    frontmatter: {
      type: "report",
      project,
      edge: "repo",
      source_sha: typeof report.source_sha === "string" ? report.source_sha : null,
    },
    body: `<!-- orbita-hub-report-json\n${JSON.stringify(report)}\n-->`,
    parsed_report: report,
  };
}

function deployNote(
  project: string,
  updatedAt: string,
  report: Record<string, unknown>,
): PortfolioReportNote {
  return {
    id: `${project}-deploy-${updatedAt}`,
    updated_at: updatedAt,
    frontmatter: {
      type: "report",
      project,
      edge: "deploy",
      source_sha: typeof report.source_sha === "string" ? report.source_sha : null,
    },
    body: `<!-- orbita-hub-report-json\n${JSON.stringify(report)}\n-->`,
    parsed_report: report,
  };
}

describe("buildPortfolioBrief", () => {
  const period = {
    since: "2026-08-17T00:00:00.000Z",
    until: "2026-08-18T12:00:00.000Z",
  };
  const referenceTime = "2026-08-18T12:00:00.000Z";

  it("includes healthy project with fresh repo+deploy lines and no staleness", () => {
    const notes = [
      repoNote("healthy", "2026-08-18T06:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "healthy",
        generated_at: "2026-08-18T06:00:00.000Z",
        status: "ok",
        source_sha: "abc123def456",
        period,
        sections: [
          { id: "shipped", title: "Shipped", body: "- abc123d [T-0001]: feat" },
        ],
      }),
      deployNote("healthy", "2026-08-18T06:30:00.000Z", {
        schema_version: "1.1",
        edge: "deploy",
        project: "healthy",
        generated_at: "2026-08-18T06:30:00.000Z",
        status: "ok",
        source_sha: "abc123def456",
        period,
        sections: [],
      }),
    ];

    const brief = buildPortfolioBrief({
      registry,
      notes,
      period,
      referenceTime,
      projectFilter: "healthy",
    });

    expect(brief.projects).toHaveLength(1);
    const project = brief.projects[0]!;
    expect(project.staleness).toHaveLength(0);
    expect(project.lines.find((l) => l.edge === "repo")?.status).toBe("present");
    expect(project.lines.find((l) => l.edge === "deploy")?.status).toBe("present");
    expect(project.sha_chains.some((c) => c.flags.value.length === 0)).toBe(true);
  });

  it("flags stale project when repo line is overdue", () => {
    const notes = [
      repoNote("stale-project", "2026-08-15T06:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "stale-project",
        generated_at: "2026-08-15T06:00:00.000Z",
        status: "ok",
        source_sha: "oldsha1",
        period: {
          since: "2026-08-14T00:00:00.000Z",
          until: "2026-08-15T12:00:00.000Z",
        },
        sections: [],
      }),
    ];

    const brief = buildPortfolioBrief({
      registry,
      notes,
      period,
      referenceTime,
      projectFilter: "stale-project",
    });

    const project = brief.projects[0]!;
    expect(project.staleness).toHaveLength(1);
    expect(project.staleness[0]?.edge).toBe("repo");
    expect(project.staleness[0]?.status).toBe("stale");
    expect(project.staleness[0]?.message.value).toMatch(/silent/i);
    expect(project.lines.find((l) => l.edge === "repo")?.status).toBe("stale");
  });

  it("flags sha merged without successful deploy", () => {
    const notes = [
      repoNote("undeployed", "2026-08-18T08:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "undeployed",
        generated_at: "2026-08-18T08:00:00.000Z",
        status: "ok",
        source_sha: "deadbeef9999",
        period,
        sections: [
          {
            id: "shipped",
            title: "Shipped",
            body: "- deadbee [T-0002]: merge task",
          },
        ],
      }),
      deployNote("undeployed", "2026-08-18T08:30:00.000Z", {
        schema_version: "1.1",
        edge: "deploy",
        project: "undeployed",
        generated_at: "2026-08-18T08:30:00.000Z",
        status: "failed",
        source_sha: "deadbeef9999",
        period,
        sections: [{ id: "risks", title: "Risks", body: "build failed" }],
      }),
    ];

    const brief = buildPortfolioBrief({
      registry,
      notes,
      period,
      referenceTime,
      projectFilter: "undeployed",
    });

    const project = brief.projects[0]!;
    const chain = project.sha_chains.find((c) =>
      c.task_ids.value.includes("T-0002"),
    );
    expect(chain).toBeDefined();
    expect(chain?.flags.value).toContain("merged_without_successful_deploy");
    expect(chain?.repo_report?.status.value).toBe("ok");
    expect(chain?.deploy_report?.status.value).toBe("failed");
  });

  it("does not attach an open pull request's task id to the default-branch sha", () => {
    const notes = [
      repoNote("undeployed", "2026-08-18T08:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "undeployed",
        generated_at: "2026-08-18T08:00:00.000Z",
        status: "ok",
        source_sha: "deadbeef9999",
        period,
        sections: [
          {
            id: "shipped",
            title: "Shipped",
            body: [
              "- deadbee [T-0002]: merge task",
              "Open pull requests:",
              "- #12 draft `chapter`: T-0099 still open",
            ].join("\n"),
          },
        ],
      }),
      deployNote("undeployed", "2026-08-18T08:30:00.000Z", {
        schema_version: "1.1",
        edge: "deploy",
        project: "undeployed",
        generated_at: "2026-08-18T08:30:00.000Z",
        status: "ok",
        source_sha: "deadbeef9999",
        period,
        sections: [],
      }),
    ];

    const brief = buildPortfolioBrief({
      registry,
      notes,
      period,
      referenceTime,
      projectFilter: "undeployed",
    });

    const taskIds = brief.projects[0]!.sha_chains.flatMap((chain) => chain.task_ids.value);
    expect(taskIds).toContain("T-0002");
    expect(taskIds).not.toContain("T-0099");
    expect(brief.projects[0]!.lines.find((line) => line.edge === "repo")?.reports_in_period[0]?.sections.value.shipped).toContain(
      "T-0099",
    );
  });

  it("never omits enabled projects even with zero notes", () => {
    const brief = buildPortfolioBrief({
      registry,
      notes: [],
      period,
      referenceTime,
    });

    expect(brief.projects.map((p) => p.slug.value).sort()).toEqual([
      "healthy",
      "stale-project",
      "undeployed",
    ]);
    for (const project of brief.projects) {
      expect(project.staleness.length).toBeGreaterThan(0);
      expect(project.lines.some((l) => l.status === "absent" || l.status === "stale")).toBe(
        true,
      );
    }
  });
});

describe("compactPortfolioBrief", () => {
  const period = {
    since: "2026-08-17T00:00:00.000Z",
    until: "2026-08-18T12:00:00.000Z",
  };
  const referenceTime = "2026-08-18T12:00:00.000Z";
  const generatedAt = "2026-08-18T12:00:00.000Z";

  it("keeps only the latest in-period report, trimmed sections, staleness, and sha chains", () => {
    const longRisks = "R".repeat(1500);
    const notes = [
      repoNote("healthy", "2026-08-18T05:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "healthy",
        generated_at: "2026-08-18T05:00:00.000Z",
        status: "ok",
        source_sha: "oldsha1aaaa",
        period,
        sections: [
          { id: "shipped", title: "Shipped", body: "OLDER-REPORT-BODY" },
          { id: "risks", title: "Risks", body: "OLDER-REPORT-BODY" },
        ],
        debug_blob: `EMBEDDED-JSON-${"z".repeat(2000)}`,
      }),
      repoNote("healthy", "2026-08-18T06:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "healthy",
        generated_at: "2026-08-18T06:00:00.000Z",
        status: "ok",
        source_sha: "abc123def456",
        period,
        sections: [
          { id: "shipped", title: "Shipped", body: "- abc123d [T-0001]: feat" },
          { id: "needs_founder", title: "Needs founder", body: "need a decision" },
          { id: "risks", title: "Risks", body: longRisks },
          { id: "ask", title: "Ask", body: "ship the brief" },
          { id: "autopilot", title: "Autopilot", body: "AUTOPILOT-SECRET" },
          { id: "intent_vs_actual", title: "Intent", body: "INTENT-SECRET" },
        ],
        debug_blob: "EMBEDDED-JSON-LATEST",
      }),
      deployNote("healthy", "2026-08-18T04:00:00.000Z", {
        schema_version: "1.1",
        edge: "deploy",
        project: "healthy",
        generated_at: "2026-08-18T04:00:00.000Z",
        status: "failed",
        source_sha: "olddeploy999",
        period,
        sections: [{ id: "ask", title: "Ask", body: "OLDER-DEPLOY-BODY" }],
      }),
      deployNote("healthy", "2026-08-18T06:30:00.000Z", {
        schema_version: "1.1",
        edge: "deploy",
        project: "healthy",
        generated_at: "2026-08-18T06:30:00.000Z",
        status: "ok",
        source_sha: "abc123def456",
        period,
        sections: [{ id: "ask", title: "Ask", body: "deploy fine" }],
      }),
    ];

    const full = buildPortfolioBrief({
      registry,
      notes,
      period,
      referenceTime,
      generatedAt,
      projectFilter: "healthy",
    });
    expect(
      full.projects[0]?.lines.find((line) => line.edge === "repo")?.reports_in_period,
    ).toHaveLength(2);

    const compact = compactPortfolioBrief(full);
    const risks = compact.projects[0]?.edges.find((edge) => edge.edge === "repo")?.sections
      .risks;
    expect(risks).toHaveLength(600);
    expect(risks?.endsWith("…")).toBe(true);
    expect(risks?.startsWith("R")).toBe(true);

    expect(compact).toEqual({
      detail: "compact",
      schema_version: "1.0",
      generated_at: generatedAt,
      period,
      needs_you: [
        {
          kind: "needs_you",
          project: "healthy",
          item: "need a decision",
          effective_tier: null,
        },
      ],
      waiting_on_external: [],
      platforms: [],
      platforms_unattributed: {
        value: 0,
        kind: "measured",
        source: "unattributed",
      },
      projects: [
        {
          slug: "healthy",
          ...NO_CHARTER,
          edges: [
            {
              edge: "repo",
              status: "ok",
              updated_at: "2026-08-18T06:00:00.000Z",
              source_sha: "abc123d",
              sections: {
                shipped: "- abc123d [T-0001]: feat",
                needs_founder: "need a decision",
                risks,
                ask: "ship the brief",
              },
            },
            {
              edge: "deploy",
              status: "ok",
              updated_at: "2026-08-18T06:30:00.000Z",
              source_sha: "abc123d",
              sections: { ask: "deploy fine" },
            },
          ],
          staleness: [],
          sha_chains: [
            {
              sha: "oldsha1",
              task_ids: [],
              repo_status: "ok",
              deploy_status: null,
              flags: ["merged_without_deploy_report"],
            },
            {
              sha: "abc123d",
              task_ids: ["T-0001"],
              repo_status: "ok",
              deploy_status: "ok",
              flags: [],
            },
          ],
        },
      ],
    });

    const serialized = JSON.stringify(compact);
    expect(serialized).not.toContain("OLDER-REPORT-BODY");
    expect(serialized).not.toContain("OLDER-DEPLOY-BODY");
    expect(serialized).not.toContain("EMBEDDED-JSON-");
    expect(serialized).not.toContain("AUTOPILOT-SECRET");
    expect(serialized).not.toContain("INTENT-SECRET");
    expect(serialized).not.toContain("provenance");
    expect(serialized).not.toContain('"report"');
    expect(JSON.stringify(full)).toContain("EMBEDDED-JSON-LATEST");
    expect(JSON.stringify(full)).toContain("OLDER-REPORT-BODY");
  });

  it("shows a null edge plus staleness when nothing arrived in the period", () => {
    const notes = [
      repoNote("stale-project", "2026-08-15T06:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "stale-project",
        generated_at: "2026-08-15T06:00:00.000Z",
        status: "ok",
        source_sha: "oldsha1",
        period: {
          since: "2026-08-14T00:00:00.000Z",
          until: "2026-08-15T12:00:00.000Z",
        },
        sections: [{ id: "shipped", title: "Shipped", body: "OUTSIDE-PERIOD-BODY" }],
      }),
    ];
    const compact = compactPortfolioBrief(
      buildPortfolioBrief({
        registry,
        notes,
        period,
        referenceTime,
        generatedAt,
        projectFilter: "stale-project",
      }),
    );
    expect(compact.projects).toEqual([
      {
        slug: "stale-project",
        ...NO_CHARTER,
        edges: [
          {
            edge: "repo",
            status: null,
            updated_at: null,
            source_sha: null,
            sections: {},
          },
        ],
        staleness: [
          {
            edge: "repo",
            status: "stale",
            last_report_at: "2026-08-15T06:00:00.000Z",
            silent_hours: 78,
            expected_cadence_hours: 24,
            message:
              "repo line silent for 78h (expected every 24h) — last report 2026-08-15T06:00:00.000Z",
          },
        ],
        sha_chains: [],
      },
    ]);
    expect(JSON.stringify(compact)).not.toContain("OUTSIDE-PERIOD-BODY");
  });

  it("keeps the project filter in compact mode", () => {
    const compact = compactPortfolioBrief(
      buildPortfolioBrief({
        registry,
        notes: [],
        period,
        referenceTime,
        generatedAt,
        projectFilter: "undeployed",
      }),
    );
    expect(compact.projects.map((project) => project.slug)).toEqual(["undeployed"]);
  });

  it("stays under 15k characters when many fat reports exist for 7 projects", () => {
    const slugs = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    const projects: PortfolioProject[] = slugs.map((slug) => ({
      slug,
      display_name: slug,
      github: `org/${slug}`,
      github_default_branch: "main",
      zeabur_project_name: slug,
      coolify_applications: [{ uuid: `app-${slug}`, name: "api" }],
      runtime_report_url: null,
      expected_cadence_hours: 24,
      enabled: true,
    }));
    projects.push({
      ...projects[0]!,
      slug: "hidden",
      display_name: "Hidden",
      github: "org/hidden",
      enabled: false,
    });

    const fat = "OLDER-REPORT-BODY-" + "q".repeat(4000);
    const embedded = "EMBEDDED-JSON-" + "z".repeat(8000);
    const notes: PortfolioReportNote[] = [];
    for (const slug of slugs) {
      for (let i = 0; i < 6; i += 1) {
        const at = `2026-08-17T0${i}:00:00.000Z`;
        const sha = `${slug}repo${i}`.padEnd(12, "a");
        notes.push(
          repoNote(slug, at, {
            schema_version: "1.1",
            edge: "repo",
            project: slug,
            generated_at: at,
            status: "ok",
            source_sha: sha,
            period,
            sections: [
              { id: "shipped", title: "Shipped", body: fat },
              { id: "needs_founder", title: "Needs", body: fat },
              { id: "risks", title: "Risks", body: fat },
              { id: "ask", title: "Ask", body: fat },
              { id: "autopilot", title: "Autopilot", body: fat },
            ],
            debug_blob: embedded,
          }),
          deployNote(slug, at, {
            schema_version: "1.1",
            edge: "deploy",
            project: slug,
            generated_at: at,
            status: "ok",
            source_sha: sha,
            period,
            sections: [
              { id: "risks", title: "Risks", body: fat },
              { id: "ask", title: "Ask", body: fat },
            ],
            debug_blob: embedded,
          }),
        );
      }
      const latestAt = "2026-08-18T06:00:00.000Z";
      const latestSha = `${slug}latestsha`;
      notes.push(
        repoNote(slug, latestAt, {
          schema_version: "1.1",
          edge: "repo",
          project: slug,
          generated_at: latestAt,
          status: "ok",
          source_sha: latestSha,
          period,
          sections: [
            { id: "shipped", title: "Shipped", body: `- ${latestSha.slice(0, 7)} [T-0001]: latest` },
            { id: "needs_founder", title: "Needs", body: "none" },
            { id: "risks", title: "Risks", body: slug === "p1" ? "R".repeat(900) : "none" },
            { id: "ask", title: "Ask", body: "continue" },
          ],
          debug_blob: embedded,
        }),
        deployNote(slug, "2026-08-18T06:30:00.000Z", {
          schema_version: "1.1",
          edge: "deploy",
          project: slug,
          generated_at: "2026-08-18T06:30:00.000Z",
          status: "ok",
          source_sha: latestSha,
          period,
          sections: [{ id: "ask", title: "Ask", body: "deployed" }],
          debug_blob: embedded,
        }),
      );
    }

    const full = buildPortfolioBrief({
      registry: { projects },
      notes,
      period,
      referenceTime,
      generatedAt,
    });
    const compact = compactPortfolioBrief(full);
    const compactText = JSON.stringify(compact, null, 2);
    const fullText = JSON.stringify(full);
    const repoLine = full.projects[0]?.lines.find((line) => line.edge === "repo");

    expect(full.projects).toHaveLength(7);
    expect(full.projects.some((project) => project.slug.value === "hidden")).toBe(false);
    expect(repoLine?.reports_in_period).toHaveLength(7);
    expect(compact.projects).toHaveLength(7);
    expect(compact.projects[0]?.edges.find((edge) => edge.edge === "repo")?.sections.risks).toHaveLength(
      600,
    );
    expect(compactText.length).toBeLessThan(15_000);
    expect(fullText.length).toBeGreaterThan(compactText.length * 10);
    expect(compactText.includes("OLDER-REPORT-BODY-")).toBe(false);
    expect(compactText.includes("EMBEDDED-JSON-")).toBe(false);
    expect(fullText.includes("EMBEDDED-JSON-")).toBe(true);
    expect(fullText.includes("OLDER-REPORT-BODY-")).toBe(true);
  });

  it("joins charter tier, autonomy, and boost onto compact and full briefs", () => {
    const charter = (seed: (typeof personalJackyCharterSeeds)[number]): ProjectCharter => ({
      ...seed,
      id: seed.slug,
      client_id: "personal-jacky",
      updated_at: generatedAt,
      updated_by: "seed",
    });
    const projects: PortfolioProject[] = [
      {
        slug: "orbita",
        display_name: "Orbita",
        github: "jackyckma/orbita",
        github_default_branch: "main",
        zeabur_project_name: null,
        runtime_report_url: null,
        expected_cadence_hours: 24,
        enabled: true,
      },
      {
        slug: "ai-transformation",
        display_name: "ai-transformation",
        github: "jackyckma/ai-transformation-io",
        github_default_branch: "main",
        zeabur_project_name: null,
        runtime_report_url: null,
        expected_cadence_hours: 24,
        enabled: true,
      },
      {
        slug: "life-assistant",
        display_name: "Life assistant",
        github: "jackyckma/life-assistant",
        github_default_branch: "main",
        zeabur_project_name: null,
        runtime_report_url: null,
        expected_cadence_hours: 24,
        enabled: true,
      },
    ];
    const full = buildPortfolioBrief({
      registry: { projects },
      notes: [],
      period,
      referenceTime,
      generatedAt,
      charters: personalJackyCharterSeeds.map(charter),
    });
    const bySlug = Object.fromEntries(full.projects.map((project) => [project.slug.value, project]));
    expect(bySlug.orbita?.priority_tier.value).toBe(1);
    expect(bySlug.orbita?.autonomy_level.value).toBe("high");
    expect(bySlug.orbita?.effective_tier.value).toBe(1);
    expect(bySlug["ai-transformation"]?.priority_tier.value).toBe(4);
    expect(bySlug["ai-transformation"]?.autonomy_level.value).toBe("high");
    expect(bySlug["life-assistant"]?.temp_boost.value).toEqual({
      tier: 2,
      until: "2026-12-31",
      reason: "Hong Kong trip",
    });
    expect(bySlug["life-assistant"]?.effective_tier.value).toBe(2);
    expect(bySlug["life-assistant"]?.effective_tier.provenance).toBe("derived");

    const compact = compactPortfolioBrief(full);
    const life = compact.projects.find((project) => project.slug === "life-assistant");
    expect(life?.priority_tier).toBe(3);
    expect(life?.effective_tier).toBe(2);
    expect(life?.autonomy_level).toBe("normal");
    expect(life?.charter_status).toBe("active");
  });
});

describe("portfolio brief needs_you and waiting_on_external", () => {
  const period = {
    since: "2026-08-17T00:00:00.000Z",
    until: "2026-08-18T12:00:00.000Z",
  };
  const referenceTime = "2026-08-18T12:00:00.000Z";
  const generatedAt = "2026-08-18T12:00:00.000Z";

  function tierCharter(slug: string, priority_tier: number): ProjectCharter {
    return {
      id: slug,
      slug,
      client_id: "personal-jacky",
      name: slug,
      kind: "product",
      goal: "test",
      constraints: "",
      priority_tier,
      budget_eur_month: null,
      repos: [`org/${slug}`],
      domains: [],
      autonomy_level: "normal",
      temp_boost: null,
      status: "active",
      notes: "",
      updated_at: generatedAt,
      updated_by: "test",
    };
  }

  const hubRegistry: PortfolioRegistry = {
    projects: ["a", "b", "c", "d"].map((slug) => ({
      slug,
      display_name: slug,
      github: `org/${slug}`,
      github_default_branch: "main",
      zeabur_project_name: null,
      runtime_report_url: null,
      expected_cadence_hours: 24,
      enabled: true,
    })),
  };

  const hubCharters = [
    tierCharter("a", 1),
    tierCharter("b", 1),
    tierCharter("c", 1),
    tierCharter("d", 2),
  ];

  it("caps needs_you at three by tier and classifies deploy waiting from risks", () => {
    const notes: PortfolioReportNote[] = ["a", "b", "c", "d"].map((slug) =>
      repoNote(slug, "2026-08-18T06:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: slug,
        generated_at: "2026-08-18T06:00:00.000Z",
        status: "ok",
        source_sha: `${slug}sha12345`,
        period,
        sections: [
          {
            id: "needs_founder",
            title: "Needs founder",
            body: `- ${slug}: decide shipping`,
          },
          ...(slug === "a"
            ? [
                {
                  id: "risks",
                  title: "Risks",
                  body: "- in-flight: api/prod DEPLOYING",
                },
              ]
            : []),
        ],
      }),
    );

    const full = buildPortfolioBrief({
      registry: hubRegistry,
      notes,
      period,
      referenceTime,
      generatedAt,
      charters: hubCharters,
    });
    expect(full.needs_you.map((row) => row.project)).toEqual(["a", "b", "c"]);
    expect(full.needs_you).toHaveLength(3);
    expect(
      full.waiting_on_external.some(
        (row) =>
          row.project === "a" &&
          row.waiting_on === "deploy in progress" &&
          row.item.includes("in-flight"),
      ),
    ).toBe(true);
    expect(full.needs_you.some((row) => row.item.includes("in-flight"))).toBe(false);

    const compact = compactPortfolioBrief(full);
    expect(compact.needs_you).toEqual(full.needs_you);
    expect(compact.waiting_on_external).toEqual(full.waiting_on_external);
    expect(
      compact.projects.find((project) => project.slug === "a")?.edges[0]?.sections.needs_founder,
    ).toBeDefined();
  });

  it("copies suggested_replies and merges items[] with extra body lines", () => {
    const replies = ["yes", "no", "defer"];
    const notes = [
      repoNote("a", "2026-08-18T06:00:00.000Z", {
        schema_version: "1.1",
        edge: "repo",
        project: "a",
        generated_at: "2026-08-18T06:00:00.000Z",
        status: "ok",
        source_sha: "asha1234567",
        period,
        sections: [
          {
            id: "needs_founder",
            title: "Needs founder",
            body: "- T-0001: title — needs founder judgment\n- T-0002: title — needs founder judgment",
            items: [
              {
                text: "T-0001: title — needs founder judgment",
                suggested_replies: replies,
                silent_default: "defer",
              },
            ],
          },
        ],
      }),
    ];

    const full = buildPortfolioBrief({
      registry: { projects: [hubRegistry.projects[0]!] },
      notes,
      period,
      referenceTime,
      generatedAt,
      charters: [hubCharters[0]!],
    });
    expect(full.needs_you).toHaveLength(2);
    const decision = full.needs_you.find((row) => row.item.startsWith("T-0001"));
    const task = full.needs_you.find((row) => row.item.startsWith("T-0002"));
    expect(decision?.suggested_replies).toEqual(replies);
    expect(decision?.silent_default).toBe("defer");
    expect(task?.suggested_replies).toBeUndefined();
  });
});
