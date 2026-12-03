import type { CoolifyApplicationRef, ReportPeriod, ZeaburDeployment } from "./types.js";
import { isFailedDeployStatus } from "./normalize-deploy.js";

export type CoolifyDeps = {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
};

export type FetchCoolifyProjectResult =
  | {
      ok: true;
      deployments: ZeaburDeployment[];
      failedBuildLogs: Record<string, string>;
      hostApplicationName: string;
      hostApplicationStatus: string | null;
    }
  | {
      ok: false;
      error: string;
      deployments: ZeaburDeployment[];
      failedBuildLogs: Record<string, string>;
    };

type CoolifyApplication = {
  uuid?: string;
  name?: string;
  status?: string | null;
  git_commit_sha?: string | null;
};

type CoolifyDeployment = {
  deployment_uuid?: string;
  application_name?: string | null;
  server_name?: string | null;
  commit?: string | null;
  commit_message?: string | null;
  status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  logs?: string | null;
};

/** Join a Coolify origin (or an origin that already ends in `/api/v1`) with an API path. */
export function coolifyApiUrl(baseUrl: string, path: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  const root = trimmed.endsWith("/api/v1") ? trimmed : `${trimmed}/api/v1`;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${root}${suffix}`;
}

function redact(message: string): string {
  return message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
}

async function coolifyGet<T>(deps: CoolifyDeps, path: string): Promise<T> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const res = await fetchImpl(coolifyApiUrl(deps.baseUrl, path), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${deps.token}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`Coolify API HTTP ${res.status} ${path}`);
  }
  return (await res.json()) as T;
}

function inPeriod(iso: string | null | undefined, period: ReportPeriod): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  const since = Date.parse(period.since);
  const until = Date.parse(period.until);
  return t >= since && t <= until;
}

/** Coolify deployment statuses → the status words the hub report already classifies. */
export function mapCoolifyDeploymentStatus(status: string | null | undefined): string {
  const value = (status ?? "").trim().toLowerCase();
  if (value === "finished" || value === "success" || value === "succeeded") {
    return "SUCCESS";
  }
  if (value === "failed" || value === "error" || value === "crashed") return "FAILED";
  if (
    value === "queued" ||
    value === "in_progress" ||
    value === "building" ||
    value === "deploying"
  ) {
    return "DEPLOYING";
  }
  if (value === "cancelled-by-user" || value === "cancelled") return "CANCELLED";
  return (status ?? "UNKNOWN").trim().toUpperCase() || "UNKNOWN";
}

function commitSha(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  return /^[0-9a-f]{7,40}$/i.test(value) ? value : "";
}

function logTail(logs: string | null | undefined, lines = 30): string {
  if (!logs?.trim()) return "";
  const slice = logs.length > 8000 ? logs.slice(-8000) : logs;
  return slice
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-lines)
    .join(" | ")
    .slice(0, 500);
}

function toDeployment(
  app: CoolifyApplicationRef,
  row: CoolifyDeployment,
): ZeaburDeployment | null {
  const id = (row.deployment_uuid ?? "").trim();
  if (!id) return null;
  const status = mapCoolifyDeploymentStatus(row.status);
  const finished =
    status === "SUCCESS" || status === "FAILED" || status === "CANCELLED"
      ? row.updated_at ?? null
      : null;
  return {
    id,
    projectId: app.uuid,
    serviceId: app.uuid,
    serviceName: (row.application_name ?? app.name ?? app.uuid).trim(),
    environmentId: app.uuid,
    environmentName: (row.server_name ?? "production").trim() || "production",
    status,
    commitSha: commitSha(row.commit),
    commitMessage: (row.commit_message ?? "").trim(),
    repoName: "",
    ref: "",
    createdAt: row.created_at ?? null,
    startedAt: row.created_at ?? null,
    finishedAt: finished,
  };
}

function deploymentInPeriod(row: CoolifyDeployment, period: ReportPeriod): boolean {
  return inPeriod(row.created_at, period) || inPeriod(row.updated_at, period);
}

/**
 * Read each mapped Coolify application (status) and its deployments in the period.
 * Read-only. The token is never included in thrown or returned errors.
 */
export async function fetchCoolifyProjectDeployments(
  applications: CoolifyApplicationRef[],
  period: ReportPeriod,
  deps: CoolifyDeps,
): Promise<FetchCoolifyProjectResult> {
  try {
    const deployments: ZeaburDeployment[] = [];
    const failedBuildLogs: Record<string, string> = {};
    const names: string[] = [];
    const statuses: string[] = [];

    for (const app of applications) {
      const application = await coolifyGet<CoolifyApplication>(
        deps,
        `/applications/${encodeURIComponent(app.uuid)}`,
      );
      const name = (application.name ?? app.name ?? app.uuid).trim();
      names.push(name);
      const status = (application.status ?? "").trim();
      if (status) statuses.push(`${name}=${status}`);

      const listed = await coolifyGet<
        { deployments?: CoolifyDeployment[] } | CoolifyDeployment[]
      >(
        deps,
        `/deployments/applications/${encodeURIComponent(app.uuid)}?take=20`,
      );
      const rows = Array.isArray(listed) ? listed : (listed.deployments ?? []);
      for (const row of rows) {
        if (!deploymentInPeriod(row, period)) continue;
        const mapped = toDeployment({ ...app, name: app.name ?? name }, row);
        if (!mapped) continue;
        deployments.push(mapped);
        if (isFailedDeployStatus(mapped.status)) {
          const tail = logTail(row.logs);
          if (tail) failedBuildLogs[mapped.id] = tail;
        }
      }
    }

    deployments.sort((a, b) => {
      const ta = Date.parse(a.createdAt ?? a.startedAt ?? "") || 0;
      const tb = Date.parse(b.createdAt ?? b.startedAt ?? "") || 0;
      return tb - ta;
    });

    return {
      ok: true,
      deployments,
      failedBuildLogs,
      hostApplicationName: names.join(", "),
      hostApplicationStatus: statuses.length ? statuses.join("; ") : null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: redact(message),
      deployments: [],
      failedBuildLogs: {},
    };
  }
}
