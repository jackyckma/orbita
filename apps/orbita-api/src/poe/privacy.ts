/**
 * defer: notes and memories have no sensitivity tag.
 * upgrade: also hide a note or memory when it is tagged health, finance, or children.
 * Until then, Poe drops notes whose frontmatter project is life/family or whose type is health or finance.
 * Memories are still returned.
 */
export function noteFrontmatterIsPrivate(
  frontmatter: Record<string, unknown> | null | undefined,
): boolean {
  if (!frontmatter) return false;
  const project = frontmatterString(frontmatter, "project")?.toLowerCase();
  const type = frontmatterString(frontmatter, "type")?.toLowerCase();
  return project === "life/family" || type === "health" || type === "finance";
}

function frontmatterString(
  frontmatter: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = frontmatter[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export const POE_PRIVATE_NOTE = "這筆筆記不經 Poe 提供。";

type PrivateId = (id: string) => Promise<boolean>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

async function dropPrivate(value: unknown, isPrivateId: PrivateId): Promise<unknown> {
  if (Array.isArray(value)) {
    const kept = [];
    for (const item of value) {
      const record = asRecord(item);
      if (record && typeof record.id === "string" && (await isPrivateId(record.id))) continue;
      const fromId = record && typeof record.from_id === "string" ? record.from_id : null;
      const toId = record && typeof record.to_id === "string" ? record.to_id : null;
      if ((fromId && (await isPrivateId(fromId))) || (toId && (await isPrivateId(toId)))) continue;
      kept.push(await dropPrivate(item, isPrivateId));
    }
    return kept;
  }
  const record = asRecord(value);
  if (!record) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    copy[key] = await dropPrivate(child, isPrivateId);
  }
  return copy;
}

/** Remove private notes from a hub tool JSON payload. The body never stays in the result. */
export async function redactPoeToolPayload(
  text: string,
  isPrivateId: PrivateId,
): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  return JSON.stringify(await dropPrivate(parsed, isPrivateId), null, 2);
}
