export const HUB_START_HERE_KEY = "hub/start-here";

export const DEFAULT_START_HERE = [
  "No hub/start-here memory is stored for this client yet.",
  'Write one with memory_put (key "hub/start-here") so every later session starts from the same briefing.',
  "Until then: Orbita is this tenant's external memory and notes. Read with memory_get and note_search before answering about past work.",
  "Non-Claude apps append decisions to memory key hub/inbox (read it, then append; do not replace the whole entry). A Claude hub session reads hub/inbox and executes those decisions.",
  "portfolio_brief defaults to detail=compact (latest in-period report per edge, trimmed sections, staleness, and a sha-chain summary). Pass detail=full only when drilling into a single project; full includes every report body and can be hundreds of thousands of characters.",
  "Call project_list for each project's priority tier, autonomy, status, and any temporary boost, and project_get before acting on one project. project_update is only for the hub tenant and must say who (updated_by) and why (reason); each change is kept in the charter history.",
  "Executors find work with ticket_list for the mandates on this key (see orbita_whoami). If that list is empty, exit immediately. executor_list and executor_get show who does the work: pull executors poll on their cadence; push executors are started by how_to_push. Do not wait for work.",
  "Do not invent personal history.",
].join(" ");

export type StartHereToolBrief = {
  name: string;
  description: string;
};

export function buildStartHereResult(input: {
  memory: string | null;
  tools: StartHereToolBrief[];
}): {
  key: typeof HUB_START_HERE_KEY;
  source: "memory" | "default";
  content: string;
  tools: StartHereToolBrief[];
} {
  const stored = input.memory?.trim() ?? "";
  const found = stored.length > 0;
  return {
    key: HUB_START_HERE_KEY,
    source: found ? "memory" : "default",
    content: found ? input.memory! : DEFAULT_START_HERE,
    tools: input.tools
      .filter((tool) => tool.name !== "orbita_start_here")
      .map((tool) => ({ name: tool.name, description: tool.description }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
