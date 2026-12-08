import {
  AUTONOMY_LEVELS,
  CHARTER_KINDS,
  CHARTER_PATCH_KEYS,
  CHARTER_STATUSES,
  type AutonomyLevel,
  type CharterKind,
  type CharterPatch,
  type CharterPatchKey,
  type CharterSeed,
  type CharterStatus,
  type TempBoost,
} from "./types.js";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPO_RE = /^[^/\s]+\/[^/\s]+$/;
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export function utcDateString(now: Date): string {
  if (Number.isNaN(now.getTime())) return "1970-01-01";
  return now.toISOString().slice(0, 10);
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [yearRaw, monthRaw, dayRaw] = value.split("-");
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isBoostActive(boost: TempBoost, now: Date): boolean {
  return boost.until >= utcDateString(now);
}

export function effectiveTier(
  charter: { priority_tier: number; temp_boost: TempBoost | null },
  now: Date,
): number {
  if (charter.temp_boost && isBoostActive(charter.temp_boost, now)) {
    return charter.temp_boost.tier;
  }
  return charter.priority_tier;
}

function isEnum<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export function parseTempBoost(value: unknown): TempBoost | null | string {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "temp_boost must be an object or null";
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.tier !== "number" ||
    !Number.isInteger(row.tier) ||
    row.tier < 1 ||
    row.tier > 5
  ) {
    return "temp_boost.tier must be an integer from 1 to 5";
  }
  if (typeof row.until !== "string" || !isIsoDate(row.until)) {
    return "temp_boost.until must be a YYYY-MM-DD date";
  }
  if (typeof row.reason !== "string" || row.reason.trim().length === 0) {
    return "temp_boost.reason is required";
  }
  if (row.reason.trim().length > 500) {
    return "temp_boost.reason must be at most 500 characters";
  }
  return { tier: row.tier, until: row.until, reason: row.reason.trim() };
}

function parseStringList(
  value: unknown,
  key: "repos" | "domains",
  pattern: RegExp,
  label: string,
): { ok: true; value: string[] } | { ok: false; message: string } {
  if (!Array.isArray(value)) {
    return { ok: false, message: `${key} must be an array of strings` };
  }
  if (value.length > 20) {
    return { ok: false, message: `${key} must have at most 20 entries` };
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, message: `${key} must be an array of strings` };
    }
    const trimmed = item.trim();
    if (!pattern.test(trimmed)) {
      return { ok: false, message: `${key} entries must be ${label}` };
    }
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return { ok: true, value: out };
}

type ParsedField =
  | { ok: true; value: CharterPatch[CharterPatchKey] }
  | { ok: false; message: string };

export function parseCharterPatch(
  input: Record<string, unknown>,
): { ok: true; patch: CharterPatch } | { ok: false; message: string } {
  const patch: CharterPatch = {};
  let present = 0;
  for (const key of CHARTER_PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    present += 1;
    const parsed = parsePatchField(key, input[key]);
    if (!parsed.ok) return parsed;
    Object.assign(patch, { [key]: parsed.value });
  }
  if (present === 0) return { ok: false, message: "no charter fields to update" };
  return { ok: true, patch };
}

function parsePatchField(key: CharterPatchKey, value: unknown): ParsedField {
  switch (key) {
    case "name":
      return requiredText(value, "name", 200);
    case "goal":
      return requiredText(value, "goal", 4000);
    case "constraints":
      return optionalText(value, "constraints", 4000);
    case "notes":
      return optionalText(value, "notes", 8000);
    case "kind":
      if (!isEnum(value, CHARTER_KINDS)) {
        return {
          ok: false,
          message: "kind must be product, infra, assistant, experiment, or content",
        };
      }
      return { ok: true, value };
    case "autonomy_level":
      if (!isEnum(value, AUTONOMY_LEVELS)) {
        return { ok: false, message: "autonomy_level must be highest, high, normal, or align" };
      }
      return { ok: true, value };
    case "status":
      if (!isEnum(value, CHARTER_STATUSES)) {
        return { ok: false, message: "status must be active or paused" };
      }
      return { ok: true, value };
    case "priority_tier":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
        return { ok: false, message: "priority_tier must be an integer from 1 to 5" };
      }
      return { ok: true, value };
    case "budget_eur_month":
      if (value === null) return { ok: true, value: null };
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
        return { ok: false, message: "budget_eur_month must be a non-negative number or null" };
      }
      return { ok: true, value: money(value) };
    case "repos":
      return parseStringList(value, "repos", REPO_RE, "owner/name");
    case "domains":
      return parseStringList(value, "domains", DOMAIN_RE, "hostnames");
    case "temp_boost": {
      const boost = parseTempBoost(value);
      if (typeof boost === "string") return { ok: false, message: boost };
      return { ok: true, value: boost };
    }
    default:
      return { ok: false, message: `unknown field ${key}` };
  }
}

function requiredText(
  value: unknown,
  key: string,
  max: number,
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== "string" || value.trim().length === 0) {
    return { ok: false, message: `${key} is required` };
  }
  if (value.trim().length > max) {
    return { ok: false, message: `${key} must be at most ${max} characters` };
  }
  return { ok: true, value: value.trim() };
}

function optionalText(
  value: unknown,
  key: string,
  max: number,
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: `${key} must be a string` };
  if (value.trim().length > max) {
    return { ok: false, message: `${key} must be at most ${max} characters` };
  }
  return { ok: true, value: value.trim() };
}

export function assertCharterSeed(seed: CharterSeed): void {
  if (!SLUG_RE.test(seed.slug)) {
    throw new Error(`charter slug is invalid: ${seed.slug}`);
  }
  const patch = parseCharterPatch({ ...seed });
  if (!patch.ok) throw new Error(`${seed.slug}: ${patch.message}`);
}

export function assertCharterSeeds(seeds: CharterSeed[]): void {
  const seen = new Set<string>();
  for (const seed of seeds) {
    if (seen.has(seed.slug)) throw new Error(`duplicate charter slug: ${seed.slug}`);
    seen.add(seed.slug);
    assertCharterSeed(seed);
  }
}

export function sameCharterContent(left: CharterSeed, right: CharterSeed): boolean {
  return JSON.stringify(normalizeContent(left)) === JSON.stringify(normalizeContent(right));
}

function normalizeContent(seed: CharterSeed): CharterSeed {
  return {
    ...seed,
    budget_eur_month:
      seed.budget_eur_month === null ? null : money(seed.budget_eur_month),
    repos: [...seed.repos],
    domains: [...seed.domains],
    temp_boost: seed.temp_boost
      ? {
          tier: seed.temp_boost.tier,
          until: seed.temp_boost.until,
          reason: seed.temp_boost.reason,
        }
      : null,
  };
}

export function contentOf(charter: {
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
}): CharterSeed {
  return {
    slug: charter.slug,
    name: charter.name,
    kind: charter.kind,
    goal: charter.goal,
    constraints: charter.constraints,
    autonomy_level: charter.autonomy_level,
    priority_tier: charter.priority_tier,
    budget_eur_month: charter.budget_eur_month,
    repos: charter.repos,
    domains: charter.domains,
    status: charter.status,
    temp_boost: charter.temp_boost,
    notes: charter.notes,
  };
}
