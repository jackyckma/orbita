export const CHARTER_KINDS = [
  "product",
  "infra",
  "assistant",
  "experiment",
  "content",
] as const;

export const AUTONOMY_LEVELS = ["highest", "high", "normal", "align"] as const;

export const CHARTER_STATUSES = ["active", "paused"] as const;

export type CharterKind = (typeof CHARTER_KINDS)[number];
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];
export type CharterStatus = (typeof CHARTER_STATUSES)[number];

export type TempBoost = {
  tier: number;
  /** Inclusive UTC calendar date, YYYY-MM-DD. */
  until: string;
  reason: string;
};

export type ProjectCharter = {
  id: string;
  client_id: string;
  slug: string;
  name: string;
  kind: CharterKind;
  goal: string;
  constraints: string;
  autonomy_level: AutonomyLevel;
  priority_tier: number;
  budget_eur_month: number | null;
  repos: string[];
  domains: string[];
  status: CharterStatus;
  temp_boost: TempBoost | null;
  notes: string;
  updated_at: string;
  updated_by: string;
};

export type CharterSeed = Omit<
  ProjectCharter,
  "id" | "client_id" | "updated_at" | "updated_by"
>;

export type CharterFieldChange = {
  from: unknown;
  to: unknown;
};

export type CharterEvent = {
  id: string;
  client_id: string;
  slug: string;
  actor: string;
  reason: string;
  changes: Record<string, CharterFieldChange>;
  created_at: string;
};

export type CharterUpdateDraft = {
  charter: ProjectCharter;
  event: CharterEvent;
};

export type ApplyCharterUpdateResult =
  | { status: "missing" }
  | { status: "unchanged"; charter: ProjectCharter }
  | { status: "changed"; charter: ProjectCharter; event: CharterEvent };

export type ProjectCharterStore = {
  list(clientId: string): Promise<ProjectCharter[]>;
  get(clientId: string, slug: string): Promise<ProjectCharter | null>;
  listEvents(clientId: string, slug: string, limit: number): Promise<CharterEvent[]>;
  insertWithEvent(charter: ProjectCharter, event: CharterEvent): Promise<void>;
  /**
   * Lock this charter, then build the next row from that locked snapshot.
   * Return null to leave it unchanged. The patch must not be merged from a
   * read that happened outside this call.
   */
  applyUpdate(
    clientId: string,
    slug: string,
    prepare: (current: ProjectCharter) => CharterUpdateDraft | null,
  ): Promise<ApplyCharterUpdateResult>;
};

export type CharterPatch = Partial<
  Pick<
    ProjectCharter,
    | "name"
    | "kind"
    | "goal"
    | "constraints"
    | "autonomy_level"
    | "priority_tier"
    | "budget_eur_month"
    | "repos"
    | "domains"
    | "status"
    | "temp_boost"
    | "notes"
  >
>;

export const CHARTER_PATCH_KEYS = [
  "name",
  "kind",
  "goal",
  "constraints",
  "autonomy_level",
  "priority_tier",
  "budget_eur_month",
  "repos",
  "domains",
  "status",
  "temp_boost",
  "notes",
] as const;

export type CharterPatchKey = (typeof CHARTER_PATCH_KEYS)[number];

/** Fields compared for seed idempotency. Later edits are left in place. */
export const CHARTER_CONTENT_KEYS = [
  "slug",
  ...CHARTER_PATCH_KEYS,
] as const;
