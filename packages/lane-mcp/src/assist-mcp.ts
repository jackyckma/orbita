import { assistComplete, AssistBudgetError, type AssistCompleteDeps } from "@orbita/assist";
import type { HubToolResult } from "./hub-tools.js";

function ok(payload: unknown): HubToolResult {
  return { text: JSON.stringify(payload, null, 2), isError: false };
}

function fail(text: string): HubToolResult {
  return { text, isError: true };
}

export async function executeAssistComplete(
  deps: AssistCompleteDeps | undefined,
  args: unknown,
): Promise<HubToolResult> {
  if (!deps) {
    return fail("assist_complete is not configured on this server");
  }
  try {
    const result = await assistComplete(deps, args);
    return ok(result);
  } catch (err) {
    if (err instanceof AssistBudgetError) {
      return fail(err.message);
    }
    const message = err instanceof Error ? err.message : String(err);
    return fail(message);
  }
}