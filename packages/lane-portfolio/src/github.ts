import type {
  AutopilotBacklog,
  AutopilotDecisionsFile,
  AutopilotLocks,
  AutopilotPauseState,
  FetchedAutopilotFiles,
  GithubCommit,
  GithubOpenPullRequest,
  PortfolioProject,
} from "./types.js";
import { isLikelyPrivateRepo } from "./registry.js";

/**
 * Fine-grained github_read often has Contents:read without Pull requests:read.
 * HTTP 403 on GET /pulls uses this exact risks line and does not fail the report.
 */
export const PR_LISTING_FORBIDDEN_RISK =
  "PR listing forbidden — github_read token lacks Pull requests:read";

/** Timeout, disconnect, or a thrown read on GET /pulls. The report still records commits. */
export const PR_LISTING_REQUEST_FAILED_RISK =
  "PR listing unavailable — request failed";

export type GithubFetchResult =
  | {
      ok: true;
      sourceSha: string;
      files: FetchedAutopilotFiles;
      commits: GithubCommit[];
      pullRequests: GithubOpenPullRequest[];
      /** Null when open pull requests were listed. Never fails the fetch by itself. */
      prListingRisk: string | null;
      privateRepo: boolean;
    }
  | {
      ok: false;
      error: string;
      sourceSha: string | null;
      privateRepo: boolean;
    };

export type GithubFetcherDeps = {
  token: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
};

function parseOwnerRepo(github: string): { owner: string; repo: string } {
  const [owner, repo] = github.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid github owner/repo: ${github}`);
  }
  return { owner, repo };
}

async function ghJson<T>(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  userAgent: string,
): Promise<{ status: number; body: T | null; raw: string }> {
  const res = await fetchImpl(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": userAgent,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text();
  if (!raw) return { status: res.status, body: null, raw };
  try {
    return { status: res.status, body: JSON.parse(raw) as T, raw };
  } catch {
    return { status: res.status, body: null, raw };
  }
}

type ContentResponse = {
  content?: string;
  encoding?: string;
  sha?: string;
  message?: string;
};

async function fetchFileJson(
  owner: string,
  repo: string,
  path: string,
  ref: string,
  deps: Required<GithubFetcherDeps>,
): Promise<{ status: number; json: unknown | null; missing: boolean }> {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`;
  const { status, body } = await ghJson<ContentResponse>(
    url,
    deps.token,
    deps.fetchImpl,
    deps.userAgent,
  );
  if (status === 404) return { status, json: null, missing: true };
  if (status !== 200 || !body?.content) {
    return { status, json: null, missing: false };
  }
  const decoded =
    body.encoding === "base64"
      ? Buffer.from(body.content.replace(/\n/g, ""), "base64").toString("utf8")
      : body.content;
  try {
    return { status, json: JSON.parse(decoded), missing: false };
  } catch {
    return { status, json: null, missing: false };
  }
}

/**
 * Read autopilot state + recent commits for one registry project (read-only).
 * A 404 on a registered private repo is a FAILURE, never an empty report.
 */
export async function fetchProjectAutopilotFromGithub(
  project: PortfolioProject,
  period: { since: string; until: string },
  deps: GithubFetcherDeps,
): Promise<GithubFetchResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const userAgent = deps.userAgent ?? "orbita-portfolio-git-collector";
  const fullDeps = { token: deps.token, fetchImpl, userAgent };
  const { owner, repo } = parseOwnerRepo(project.github);
  const branch = project.github_default_branch || "main";
  const likelyPrivate = isLikelyPrivateRepo(project);

  const repoMeta = await ghJson<{ private?: boolean; default_branch?: string }>(
    `https://api.github.com/repos/${owner}/${repo}`,
    deps.token,
    fetchImpl,
    userAgent,
  );

  if (repoMeta.status === 404) {
    return {
      ok: false,
      error: `GitHub 404 for registered repo ${project.github} — treat as collector FAILURE (lost access or missing repo), not an empty report`,
      sourceSha: null,
      privateRepo: likelyPrivate,
    };
  }
  if (repoMeta.status === 401 || repoMeta.status === 403) {
    return {
      ok: false,
      error: `GitHub ${repoMeta.status} for ${project.github} — credential cannot read this repo`,
      sourceSha: null,
      privateRepo: likelyPrivate,
    };
  }

  const privateRepo = repoMeta.body?.private === true || likelyPrivate;

  const refMeta = await ghJson<{ object?: { sha?: string } }>(
    `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
    deps.token,
    fetchImpl,
    userAgent,
  );
  const sourceSha = refMeta.body?.object?.sha ?? null;
  if (!sourceSha) {
    return {
      ok: false,
      error: `Could not resolve head sha for ${project.github}@${branch}`,
      sourceSha: null,
      privateRepo,
    };
  }

  const requiredPaths = [
    "docs/autopilot/backlog.json",
    "docs/autopilot/roadmap.json",
    "docs/autopilot/locks.json",
    "docs/autopilot/pause-state.json",
  ] as const;
  const optionalPaths = [
    "docs/autopilot/reports/latest.json",
    "docs/autopilot/decisions.json",
  ] as const;

  const missingOptional: string[] = [];
  const requiredMissing: string[] = [];
  const files: FetchedAutopilotFiles = {
    backlog: null,
    roadmap: null,
    locks: null,
    pauseState: null,
    decisions: null,
    latestReport: null,
    missingOptional,
  };

  for (const path of requiredPaths) {
    const got = await fetchFileJson(owner, repo, path, branch, fullDeps);
    if (got.missing) {
      // A private repo with no autopilot JSON is common (book, site).
      // Decide failure only after commit listing proves whether contents are readable.
      requiredMissing.push(path);
      continue;
    }
    if (got.status !== 200) {
      return {
        ok: false,
        error: `GitHub ${got.status} reading ${path} on ${project.github}`,
        sourceSha,
        privateRepo,
      };
    }
    if (path.endsWith("backlog.json")) files.backlog = got.json as AutopilotBacklog;
    else if (path.endsWith("roadmap.json")) files.roadmap = got.json;
    else if (path.endsWith("locks.json")) files.locks = got.json as AutopilotLocks;
    else if (path.endsWith("pause-state.json")) {
      files.pauseState = got.json as AutopilotPauseState;
    }
  }

  for (const path of optionalPaths) {
    const got = await fetchFileJson(owner, repo, path, branch, fullDeps);
    if (got.missing || got.status !== 200) {
      missingOptional.push(path);
      continue;
    }
    if (path.endsWith("latest.json")) files.latestReport = got.json;
    else if (path.endsWith("decisions.json")) {
      files.decisions = got.json as AutopilotDecisionsFile;
    }
  }

  const since = new Date(period.since).toISOString();
  const until = new Date(period.until).toISOString();
  const commitsUrl =
    `https://api.github.com/repos/${owner}/${repo}/commits` +
    `?sha=${encodeURIComponent(branch)}` +
    `&since=${encodeURIComponent(since)}` +
    `&until=${encodeURIComponent(until)}` +
    `&per_page=100`;
  const commitsRes = await ghJson<
    Array<{
      sha?: string;
      commit?: { message?: string; committer?: { date?: string }; author?: { date?: string } };
    }>
  >(commitsUrl, deps.token, fetchImpl, userAgent);

  const commits: GithubCommit[] = [];
  if (commitsRes.status === 200 && Array.isArray(commitsRes.body)) {
    for (const c of commitsRes.body) {
      if (!c.sha) continue;
      commits.push({
        sha: c.sha,
        message: c.commit?.message ?? "",
        date:
          c.commit?.committer?.date ?? c.commit?.author?.date ?? null,
      });
    }
  }

  // Repo 404 is lost access. A 404 on autopilot files is lost access only when
  // we also cannot list commits. Readable commits mean the files are absent.
  if (
    requiredMissing.length > 0 &&
    commitsRes.status !== 200 &&
    privateRepo
  ) {
    return {
      ok: false,
      error: `GitHub 404 for ${requiredMissing[0]} on private repo ${project.github} — FAILURE (do not emit empty report)`,
      sourceSha,
      privateRepo,
    };
  }
  missingOptional.push(...requiredMissing);

  const pulls = await fetchOpenPullRequests(owner, repo, deps.token, fetchImpl, userAgent);

  return {
    ok: true,
    sourceSha,
    files,
    commits,
    pullRequests: pulls.pullRequests,
    prListingRisk: pulls.prListingRisk,
    privateRepo,
  };
}

async function fetchOpenPullRequests(
  owner: string,
  repo: string,
  token: string,
  fetchImpl: typeof fetch,
  userAgent: string,
): Promise<{ pullRequests: GithubOpenPullRequest[]; prListingRisk: string | null }> {
  const url =
    `https://api.github.com/repos/${owner}/${repo}/pulls` +
    `?state=open&per_page=50&sort=updated&direction=desc`;
  try {
    const res = await ghJson<
      Array<{
        number?: number;
        title?: string;
        draft?: boolean;
        updated_at?: string;
        head?: { ref?: string };
      }>
    >(url, token, fetchImpl, userAgent);

    if (res.status === 403) {
      return { pullRequests: [], prListingRisk: PR_LISTING_FORBIDDEN_RISK };
    }
    if (res.status !== 200 || !Array.isArray(res.body)) {
      return {
        pullRequests: [],
        prListingRisk: `PR listing unavailable — GitHub HTTP ${res.status}`,
      };
    }

    const pullRequests: GithubOpenPullRequest[] = [];
    for (const pr of res.body) {
      if (typeof pr.number !== "number" || !pr.title) continue;
      pullRequests.push({
        number: pr.number,
        title: pr.title,
        branch: pr.head?.ref ?? "",
        draft: pr.draft === true,
        updatedAt: pr.updated_at ?? null,
      });
    }
    return { pullRequests, prListingRisk: null };
  } catch {
    // Pull listing is optional. A timeout or dropped connection must not
    // discard commits already read, or skip every later project.
    return { pullRequests: [], prListingRisk: PR_LISTING_REQUEST_FAILED_RISK };
  }
}
