import { createHash, timingSafeEqual } from "node:crypto";
import { DEFAULT_POE_MODEL_BOT } from "./model.js";

/** Exact `1`, same as the other Orbita feature flags. */
export function isPoeBotEnabled(env: { ORBITA_POE_BOT_ENABLED?: string }): boolean {
  return env.ORBITA_POE_BOT_ENABLED === "1";
}

/** Blank uses the official Poe handle Claude-Sonnet-5.5. */
export function poeModelBot(raw: string | undefined): string {
  const name = raw?.trim() ?? "";
  return name.length > 0 ? name : DEFAULT_POE_MODEL_BOT;
}

/** Blank or missing means there is no key. Callers must fail closed. */
export function poeAccessKey(raw: string | undefined): string | null {
  const key = raw?.trim() ?? "";
  return key.length > 0 ? key : null;
}

/**
 * Comma-separated Poe user ids. Missing, blank, and empty all become an
 * empty set so the bot refuses everyone instead of allowing everyone.
 */
export function parsePoeAllowedUserIds(raw: string | undefined): Set<string> {
  if (!raw?.trim()) return new Set();
  return new Set(
    raw
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
  );
}

/**
 * Hash both sides so a length mismatch still takes constant time.
 * `expected` must already be the configured key; an empty expected never matches.
 */
export function bearerMatches(authorization: string | undefined, expected: string): boolean {
  if (expected.length === 0) return false;
  const match = /^Bearer\s+(\S+)/i.exec(authorization ?? "");
  const presented = match?.[1] ?? "";
  const actual = createHash("sha256").update(presented).digest();
  const wanted = createHash("sha256").update(expected).digest();
  return timingSafeEqual(actual, wanted);
}
