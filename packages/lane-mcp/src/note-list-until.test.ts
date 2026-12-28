import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { describe, expect, it, vi } from "vitest";

type ListNotesPageOptions = {
  filters?: { until?: Date };
};

const { listNotesPage } = vi.hoisted(() => ({
  listNotesPage: vi.fn(async () => ({
    notes: [{ id: "note-old", title: "old", updated_at: "2026-01-01T00:00:00.000Z" }],
  })),
}));

vi.mock("@orbita/memory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@orbita/memory")>();
  return {
    ...actual,
    listNotesPage,
  };
});

import { executeHubTool, type HubToolDeps } from "./hub-tools.js";

function lastListOptions(): ListNotesPageOptions {
  const call = listNotesPage.mock.calls.at(-1) as unknown[] | undefined;
  return (call?.[2] ?? {}) as ListNotesPageOptions;
}

function hubDeps(): HubToolDeps {
  return {
    clientId: "personal-jacky",
    memoryDb: {} as MemoryDb,
    memoryEnv: { MEMORY_TOP_K: 8 } as MemoryEnv,
    credentialsDb: {} as CredentialsDb,
    secretsKey: "test-secrets-key",
    listTools: () => [],
  };
}

describe("note_list until", () => {
  it("forwards until to listNotesPage with REST filter semantics", async () => {
    listNotesPage.mockClear();
    const until = "2026-06-15T12:00:00.000Z";
    const result = await executeHubTool("note_list", { until }, hubDeps());
    expect(result.isError).toBe(false);
    expect(listNotesPage).toHaveBeenCalledTimes(1);
    expect(lastListOptions().filters?.until?.toISOString()).toBe(until);
    const payload = JSON.parse(result.text) as { notes: unknown[]; next_cursor?: string };
    expect(payload.notes).toHaveLength(1);
    expect(payload.next_cursor).toBeUndefined();
  });

  it("ignores invalid until like REST list filters", async () => {
    listNotesPage.mockClear();
    const result = await executeHubTool("note_list", { until: "not-a-date" }, hubDeps());
    expect(result.isError).toBe(false);
    expect(lastListOptions().filters?.until).toBeUndefined();
    const payload = JSON.parse(result.text) as { notes: unknown[] };
    expect(payload.notes).toHaveLength(1);
  });

  it("keeps legacy response shape when no optional args are passed", async () => {
    listNotesPage.mockClear();
    const result = await executeHubTool("note_list", {}, hubDeps());
    expect(result.isError).toBe(false);
    expect(lastListOptions().filters?.until).toBeUndefined();
    expect(JSON.parse(result.text)).toEqual({
      notes: [{ id: "note-old", title: "old", updated_at: "2026-01-01T00:00:00.000Z" }],
    });
  });
});