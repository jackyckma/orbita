import type { LlmChatMessage } from "@orbita/sessions";
import type { AssistContext, AssistTask } from "../types.js";

export const ASSIST_PROMPT_VERSION = "v1";

function languageHint(text: string): string {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (cjk > latin * 0.3) {
    return "Match the input language (Traditional Chinese when the note is Chinese).";
  }
  return "Match the input language (English when the note is English).";
}

function contextBlock(context: AssistContext | undefined): string {
  if (!context) return "";
  const parts: string[] = [];
  if (context.note_titles?.length) {
    parts.push(`Existing note titles (suggest links only from this list):\n${context.note_titles.map((t) => `- ${t}`).join("\n")}`);
  }
  if (context.tags?.length) {
    parts.push(`Existing tags (prefer reusing when relevant):\n${context.tags.map((t) => `- ${t}`).join("\n")}`);
  }
  return parts.length > 0 ? `\n\nContext:\n${parts.join("\n\n")}` : "";
}

const TASK_JSON_SHAPE: Record<AssistTask, string> = {
  format:
    '{"markdown": string} — improved Markdown for the note body; do not invent facts.',
  tags: '{"tags": string[]} — 3–8 concise tags; reuse context tags when they fit.',
  links:
    '{"links": [{"title": string, "reason": string}]} — up to 5 links to existing notes by title only.',
  title:
    '{"titles": string[]} — 1–3 title options, shortest first; no quotes in strings.',
};

export function buildAssistMessages(
  task: AssistTask,
  text: string,
  context: AssistContext | undefined,
): LlmChatMessage[] {
  const lang = languageHint(text);
  const system = [
    "You are a note assistant for MyNote. Suggestions only — never claim you saved anything.",
    ASSIST_PROMPT_VERSION,
    lang,
    "Reply with a single JSON object and no markdown fences.",
    `Required shape: ${TASK_JSON_SHAPE[task]}`,
  ].join("\n");

  const user = `Task: ${task}\n\nNote text:\n${text}${contextBlock(context)}`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}