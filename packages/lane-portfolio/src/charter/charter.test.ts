import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildPortfolioBrief, compactPortfolioBrief } from "../brief.js";
import { loadPortfolioRegistry } from "../registry.js";
import { CHARTER_ALLOCATION } from "./allocation.js";
import { charterForRegistryProject } from "./match.js";
import { PERSONAL_JACKY_CLIENT_ID, personalJackyCharterSeeds } from "./seeds.js";
import {
  createInMemoryCharterStore,
  getProjectCharter,
  listProjectCharters,
  seedProjectCharters,
  updateProjectCharter,
  updateProjectCharterFromRecord,
} from "./store.js";
import type { ProjectCharter } from "./types.js";
import { effectiveTier } from "./validate.js";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const LATER = new Date("2027-01-02T00:00:00.000Z");

function asCharter(slug: string): ProjectCharter {
  const seed = personalJackyCharterSeeds.find((item) => item.slug === slug);
  if (!seed) throw new Error(slug);
  return {
    ...seed,
    id: slug,
    client_id: PERSONAL_JACKY_CLIENT_ID,
    updated_at: NOW.toISOString(),
    updated_by: "seed",
  };
}

describe("personal-jacky charter seed", () => {
  it("encodes the agreed projects and leaves prismstudio.cc as a note", () => {
    const bySlug = Object.fromEntries(
      personalJackyCharterSeeds.map((seed) => [seed.slug, seed]),
    );
    expect(bySlug.orbita).toMatchObject({
      kind: "infra",
      autonomy_level: "high",
      priority_tier: 1,
      status: "active",
      repos: ["jackyckma/orbita"],
    });
    expect(bySlug.orbita?.notes).toContain(
      "agent infrastructure: agent email, agent password/credential manager, separate brand accounts",
    );
    expect(bySlug.mynote).toMatchObject({
      name: "MyNote",
      kind: "product",
      autonomy_level: "high",
      priority_tier: 1,
      status: "active",
      repos: ["jackyckma/mynote"],
      domains: ["mynote.prismstudio.cc"],
      goal: "Markdown knowledge base and viewer for Orbita: saved articles, notes, visualisation.",
    });
    expect(bySlug.mynote?.constraints).toMatch(/credentials/);
    expect(bySlug.mynote?.constraints).toMatch(/€50/);
    expect(bySlug.mynote?.notes).toContain("Direction B");
    expect(bySlug.mynote?.notes).toContain("articles and knowledge live in Orbita");
    expect(bySlug.mynote?.notes).toContain("viewer and editor");
    expect(bySlug.mynote?.notes).toContain("2ef63b07-c4f0-4a4c-8c60-3780b357d609");
    expect(bySlug["jackyma-info"]).toMatchObject({
      kind: "product",
      autonomy_level: "high",
      priority_tier: 2,
      repos: ["jackyckma/AutoOrbit"],
    });
    expect(bySlug["jackyma-info"]?.notes).toContain("login-link");
    expect(bySlug["jackyma-info"]?.notes).toContain("rc4");
    expect(bySlug["jackyma-info"]?.notes).toContain("chat with the book");
    expect(bySlug["jackyma-info"]?.notes).toContain("you are talking to an AI");
    expect(bySlug["jackyma-info"]?.notes).toContain("save or delete");
    expect(bySlug["life-assistant"]).toMatchObject({
      kind: "assistant",
      autonomy_level: "normal",
      priority_tier: 3,
      temp_boost: { tier: 2, until: "2026-12-31", reason: "Hong Kong trip" },
    });
    expect(bySlug["ai-business"]).toMatchObject({
      kind: "product",
      autonomy_level: "normal",
      priority_tier: 4,
      repos: ["jackyckma/ai-business"],
      domains: ["ai-business.live"],
    });
    expect(bySlug["ai-transformation-io"]).toMatchObject({
      kind: "content",
      autonomy_level: "high",
      priority_tier: 4,
      repos: ["jackyckma/ai-transformation-io"],
    });
    expect(bySlug["agent-mind-en"]).toMatchObject({
      kind: "product",
      autonomy_level: "normal",
      priority_tier: 4,
      repos: ["jackyckma/agent_system_book"],
    });
    expect(bySlug["ai-money-experiments"]).toMatchObject({
      kind: "experiment",
      autonomy_level: "highest",
      priority_tier: 4,
      domains: [],
    });
    expect(bySlug["ai-money-experiments"]?.constraints).toMatch(/separate brand/i);
    expect(bySlug["ai-money-experiments"]?.constraints).toContain("€50");
    expect(bySlug["ai-money-experiments"]?.constraints).toContain("template");
    expect(bySlug["ai-money-experiments"]?.notes).toContain("prismstudio.cc");
    expect(bySlug["ai-money-experiments"]?.notes).toContain("not a project");
    expect(bySlug["ai-transformation-org"]).toMatchObject({
      kind: "content",
      autonomy_level: "high",
      priority_tier: 5,
      domains: ["ai-transformation.org"],
    });
    expect(bySlug["teaching-videos"]).toMatchObject({
      kind: "content",
      autonomy_level: "align",
      priority_tier: 5,
    });
    expect(bySlug.heterodox).toMatchObject({
      kind: "content",
      autonomy_level: "align",
      priority_tier: 5,
    });
    expect(bySlug.heterodox?.goal).toContain("After the Last Theorem");
    expect(bySlug.vios?.status).toBe("active");
    expect(bySlug.powerhouse?.status).toBe("paused");
    expect(bySlug.kongstory?.status).toBe("paused");
    expect(bySlug["tango-atelier"]?.status).toBe("paused");
    expect(personalJackyCharterSeeds.some((seed) => seed.slug.includes("prism"))).toBe(false);

    const shares = Object.values(CHARTER_ALLOCATION.shares_percent_by_tier);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBe(100);
    expect(CHARTER_ALLOCATION.needs_you).toMatch(/3/);
    expect(CHARTER_ALLOCATION.stop_for_founder.join(" ")).toMatch(/credentials/);
  });

  it("is idempotent and does not overwrite a later edit", async () => {
    const store = createInMemoryCharterStore();
    const first = await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: NOW,
    });
    expect(first.inserted).toHaveLength(personalJackyCharterSeeds.length);
    expect(first.unchanged).toEqual([]);
    const seeded = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "orbita", NOW);
    expect(seeded.ok).toBe(true);
    if (!seeded.ok) return;
    expect(seeded.history).toHaveLength(1);
    expect(seeded.history[0]?.actor).toBe("seed");
    expect(seeded.history[0]?.reason).toBe("initial charter seed");
    expect(seeded.history[0]?.changes.priority_tier).toEqual({ from: null, to: 1 });

    const second = await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: LATER,
    });
    expect(second.inserted).toEqual([]);
    expect(second.unchanged).toHaveLength(personalJackyCharterSeeds.length);
    const stillSeed = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "orbita", NOW);
    expect(stillSeed.ok && stillSeed.history).toHaveLength(1);
    expect(stillSeed.ok && stillSeed.charter.updated_at).toBe(NOW.toISOString());

    const edited = await updateProjectCharterFromRecord(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      now: LATER,
      raw: {
        slug: "orbita",
        updated_by: "claude",
        reason: "tier review after the Hong Kong trip",
        priority_tier: 2,
      },
    });
    expect(edited.ok && edited.changed).toBe(true);
    if (!edited.ok) return;
    expect(edited.event?.actor).toBe("claude");
    expect(edited.event?.reason).toBe("tier review after the Hong Kong trip");
    expect(edited.event?.changes.priority_tier).toEqual({ from: 1, to: 2 });
    expect(edited.event?.changes.name).toBeUndefined();

    const third = await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: LATER,
    });
    expect(third.left_edited).toEqual(["orbita"]);
    expect(third.inserted).toEqual([]);
    const kept = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "orbita", LATER);
    expect(kept.ok && kept.charter.priority_tier).toBe(2);
    expect(kept.ok && kept.charter.updated_by).toBe("claude");
    expect(kept.ok && kept.history).toHaveLength(2);
    expect(kept.ok && kept.history[0]?.actor).toBe("claude");
  });

  it("inserts a missing slug into a tenant that already has charters", async () => {
    const store = createInMemoryCharterStore();
    const prior = personalJackyCharterSeeds.filter((seed) => seed.slug !== "mynote");
    const first = await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: prior,
      now: NOW,
    });
    expect(first.inserted).toEqual(prior.map((seed) => seed.slug));
    expect(await store.get(PERSONAL_JACKY_CLIENT_ID, "mynote")).toBeNull();

    const edited = await updateProjectCharter(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      slug: "orbita",
      patch: { notes: "founder edited" },
      updatedBy: "founder",
      reason: "keep this note",
      now: NOW,
    });
    expect(edited.ok && edited.changed).toBe(true);

    const second = await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: LATER,
    });
    expect(second.inserted).toEqual(["mynote"]);
    expect(second.left_edited).toEqual(["orbita"]);
    expect(second.unchanged).toHaveLength(prior.length - 1);

    const added = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "mynote", LATER);
    expect(added.ok && added.charter.updated_by).toBe("seed");
    expect(added.ok && added.charter.priority_tier).toBe(1);
    expect(added.ok && added.history).toHaveLength(1);
    const kept = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "orbita", LATER);
    expect(kept.ok && kept.charter.notes).toBe("founder edited");
    expect(kept.ok && kept.charter.updated_by).toBe("founder");

    const listed = await listProjectCharters(store, PERSONAL_JACKY_CLIENT_ID, LATER);
    expect(listed.projects.find((project) => project.slug === "mynote")).toMatchObject({
      name: "MyNote",
      priority_tier: 1,
      autonomy_level: "high",
      status: "active",
      effective_tier: 1,
    });
  });

  it("records who and why, and ignores a no-op update", async () => {
    const store = createInMemoryCharterStore();
    await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: NOW,
    });
    const noop = await updateProjectCharterFromRecord(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      now: LATER,
      raw: {
        slug: "heterodox",
        updated_by: "gemini",
        reason: "same goal",
        goal: personalJackyCharterSeeds.find((seed) => seed.slug === "heterodox")?.goal,
      },
    });
    expect(noop.ok && noop.changed).toBe(false);
    expect(noop.ok && noop.event).toBeNull();
    const row = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "heterodox", NOW);
    expect(row.ok && row.history).toHaveLength(1);

    const missing = await updateProjectCharterFromRecord(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      raw: { slug: "missing", updated_by: "claude", reason: "add", name: "Missing" },
    });
    expect(missing.ok).toBe(false);
  });

  it("keeps both patches when two updates run together", async () => {
    const store = createInMemoryCharterStore();
    await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: NOW,
    });
    const [paused, budget] = await Promise.all([
      updateProjectCharter(store, {
        clientId: PERSONAL_JACKY_CLIENT_ID,
        slug: "orbita",
        patch: { status: "paused" },
        updatedBy: "claude",
        reason: "pause",
        now: NOW,
      }),
      updateProjectCharter(store, {
        clientId: PERSONAL_JACKY_CLIENT_ID,
        slug: "orbita",
        patch: { budget_eur_month: 12 },
        updatedBy: "gemini",
        reason: "budget",
        now: new Date(NOW.getTime() + 1),
      }),
    ]);
    expect(paused.ok && paused.changed).toBe(true);
    expect(budget.ok && budget.changed).toBe(true);
    const got = await getProjectCharter(store, PERSONAL_JACKY_CLIENT_ID, "orbita", LATER);
    expect(got.ok && got.charter.status).toBe("paused");
    expect(got.ok && got.charter.budget_eur_month).toBe(12);
    expect(got.ok && got.history.map((event) => event.reason)).toEqual([
      "budget",
      "pause",
      "initial charter seed",
    ]);
  });

  it("loads the seed cli from inside the portfolio package", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const cli = readFileSync(join(here, "../seed-cli.ts"), "utf8");
    const shell = readFileSync(
      join(here, "../../../../scripts/seed-project-charters.sh"),
      "utf8",
    );
    expect(cli).not.toMatch(/from ["']@orbita\/portfolio["']/);
    expect(shell).toContain("packages/lane-portfolio/src/seed-cli.ts");
    expect(shell).not.toContain("scripts/seed-project-charters.ts");
  });

  it("lists compact rows with an active boost ahead of the base tier", async () => {
    const store = createInMemoryCharterStore();
    await seedProjectCharters(store, {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      seeds: personalJackyCharterSeeds,
      now: NOW,
    });
    const listed = await listProjectCharters(store, PERSONAL_JACKY_CLIENT_ID, NOW);
    const life = listed.projects.find((project) => project.slug === "life-assistant");
    expect(life).toMatchObject({
      priority_tier: 3,
      effective_tier: 2,
      autonomy_level: "normal",
      status: "active",
    });
    expect(listed.projects.map((project) => project.effective_tier)).toEqual(
      [...listed.projects.map((project) => project.effective_tier)].sort((a, b) => a - b),
    );
    const other = await listProjectCharters(store, "someone-else", NOW);
    expect(other.projects).toEqual([]);

    const expired = effectiveTier(asCharter("life-assistant"), LATER);
    expect(expired).toBe(3);
  });

  it("matches registry rows by slug or a single github repo", () => {
    const charters = personalJackyCharterSeeds.map((seed) => asCharter(seed.slug));
    const registry = loadPortfolioRegistry();
    const ai = registry.projects.find((project) => project.slug === "ai-transformation");
    expect(ai).toBeDefined();
    expect(charterForRegistryProject(ai!, charters)?.slug).toBe("ai-transformation-io");
    const orbita = registry.projects.find((project) => project.slug === "orbita");
    expect(charterForRegistryProject(orbita!, charters)?.slug).toBe("orbita");
    const ambiguous = charterForRegistryProject(
      { ...orbita!, slug: "other", github: "jackyckma/orbita" },
      [asCharter("orbita"), { ...asCharter("vios"), repos: ["jackyckma/orbita"] }],
    );
    expect(ambiguous).toBeNull();
  });

  it("covers mynote in both registry copies and on the compact brief", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const docs = JSON.parse(
      readFileSync(join(here, "../../../../docs/personal-steward/portfolio-registry.json"), "utf8"),
    ) as { projects: Array<{ slug: string }> };
    const bundled = JSON.parse(
      readFileSync(join(here, "../../data/portfolio-registry.json"), "utf8"),
    ) as { projects: Array<{ slug: string }> };
    expect(bundled.projects).toEqual(docs.projects);

    const registry = loadPortfolioRegistry();
    const project = registry.projects.find((item) => item.slug === "mynote");
    expect(project).toMatchObject({
      display_name: "MyNote",
      github: "jackyckma/mynote",
      github_default_branch: "main",
      enabled: true,
      runtime_report_url: null,
      zeabur_project_name: null,
    });
    expect(project?.coolify_applications ?? []).toEqual([
      { uuid: "ynbbymdzu0lm85i6zcwf1d0w", name: "mynote" },
    ]);
    const charters = personalJackyCharterSeeds.map((seed) => asCharter(seed.slug));
    expect(charterForRegistryProject(project!, charters)?.slug).toBe("mynote");

    const period = {
      since: "2026-12-08T06:00:00.000Z",
      until: "2026-12-09T08:00:00.000Z",
    };
    const brief = compactPortfolioBrief(
      buildPortfolioBrief({
        registry,
        notes: [
          {
            id: "mynote-morning",
            updated_at: "2026-12-09T06:05:00.000Z",
            frontmatter: {
              type: "report",
              project: "mynote",
              edge: "repo",
              source_sha: "abc1234def",
            },
            body: "",
            parsed_report: {
              status: "ok",
              source_sha: "abc1234def",
              sections: [
                { id: "shipped", title: "Shipped", body: "- abc1234 viewer" },
                { id: "needs_founder", title: "Needs", body: "none" },
                { id: "risks", title: "Risks", body: "none" },
                { id: "ask", title: "Ask", body: "none" },
              ],
            },
          },
        ],
        period,
        referenceTime: "2026-12-09T08:00:00.000Z",
        charters,
      }),
    );
    const mynote = brief.projects.find((item) => item.slug === "mynote");
    expect(mynote).toMatchObject({
      slug: "mynote",
      priority_tier: 1,
      autonomy_level: "high",
      charter_status: "active",
      effective_tier: 1,
    });
    expect(mynote?.edges).toEqual([
      expect.objectContaining({
        edge: "repo",
        status: "ok",
        source_sha: "abc1234",
      }),
      expect.objectContaining({
        edge: "deploy",
        status: null,
        source_sha: null,
        updated_at: null,
      }),
    ]);
    expect(mynote?.edges[0]?.sections.shipped).toContain("viewer");
    expect(mynote?.staleness).toEqual([
      expect.objectContaining({
        edge: "deploy",
        status: "stale",
        message: "deploy line: no report ever collected for mynote",
      }),
    ]);
  });
});
