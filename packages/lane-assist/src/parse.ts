import type { AssistLinkSuggestion, AssistSuggestions, AssistTask } from "./types.js";

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1]!.trim() : trimmed;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Model response did not contain a JSON object");
  }
  return JSON.parse(body.slice(start, end + 1)) as unknown;
}

function asStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) throw new Error("Expected string array");
  const items = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim())
    .slice(0, max);
  if (items.length === 0) throw new Error("Expected at least one string");
  return items;
}

export function parseAssistSuggestions(task: AssistTask, raw: string): AssistSuggestions {
  const parsed = extractJsonObject(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object");
  }
  const record = parsed as Record<string, unknown>;
  switch (task) {
    case "format": {
      const markdown = record.markdown;
      if (typeof markdown !== "string" || markdown.trim().length === 0) {
        throw new Error("format requires markdown string");
      }
      return { markdown: markdown.trim() };
    }
    case "tags":
      return { tags: asStringArray(record.tags, 12) };
    case "title":
      return { titles: asStringArray(record.titles, 3) };
    case "links": {
      if (!Array.isArray(record.links)) throw new Error("links requires array");
      const links: AssistLinkSuggestion[] = [];
      for (const entry of record.links.slice(0, 5)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const row = entry as Record<string, unknown>;
        if (typeof row.title !== "string" || typeof row.reason !== "string") continue;
        if (row.title.trim().length === 0) continue;
        links.push({ title: row.title.trim(), reason: row.reason.trim() });
      }
      return { links };
    }
    default: {
      const _exhaustive: never = task;
      throw new Error(`Unknown task: ${_exhaustive}`);
    }
  }
}