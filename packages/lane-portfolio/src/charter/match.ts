import type { PortfolioProject } from "../types.js";
import type { ProjectCharter } from "./types.js";

function norm(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Join a collector registry row to a charter. Slug wins. Otherwise a single
 * github repo match (so ai-transformation still finds ai-transformation-io).
 */
export function charterForRegistryProject(
  project: PortfolioProject,
  charters: ProjectCharter[],
): ProjectCharter | null {
  const slug = norm(project.slug);
  const bySlug = charters.find((charter) => norm(charter.slug) === slug);
  if (bySlug) return bySlug;
  const github = norm(project.github ?? "");
  if (!github.includes("/")) return null;
  const byRepo = charters.filter((charter) =>
    charter.repos.some((repo) => norm(repo) === github),
  );
  return byRepo.length === 1 ? byRepo[0]! : null;
}
