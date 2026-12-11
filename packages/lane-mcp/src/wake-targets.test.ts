import { describe, expect, it } from "vitest";
import { executeWakeTargets, findLastTriggeredByCredential } from "./wake-targets.js";
import type { MemoryDb } from "@orbita/memory";

function memoryDbWithNotes(
  rows: Array<{ frontmatter: Record<string, unknown>; updatedAt: Date }>,
): MemoryDb {
  return {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => rows,
            }),
          }),
        }),
      }),
    },
  } as unknown as MemoryDb;
}

describe("wake_targets", () => {
  it("lists webhook credentials without URLs and merges last triggered times", async () => {
    const memoryDb = memoryDbWithNotes([
      {
        frontmatter: {
          type: "instruction",
          credential_name: "cursor_webhook_mynote_maker",
          triggered_at: "2026-12-09T10:00:00.000Z",
        },
        updatedAt: new Date("2026-12-09T10:00:00.000Z"),
      },
    ]);

    const result = await executeWakeTargets({
      clientId: "personal-jacky",
      credentialsDb: {} as never,
      memoryDb,
      listCredentialsFn: async () => [
        {
          name: "cursor_webhook_mynote_maker",
          scopes: [],
          created_at: "2026-01-01T00:00:00.000Z",
          rotated_at: null,
          expires_at: null,
        },
        {
          name: "github_read",
          scopes: [],
          created_at: "2026-01-01T00:00:00.000Z",
          rotated_at: null,
          expires_at: null,
        },
        {
          name: "grok_webhook_pilot",
          scopes: [],
          created_at: "2026-01-01T00:00:00.000Z",
          rotated_at: null,
          expires_at: null,
        },
      ],
    });

    expect(result.targets).toEqual([
      {
        credential_name: "cursor_webhook_mynote_maker",
        last_triggered_at: "2026-12-09T10:00:00.000Z",
        wakes_today: 0,
        wakes_last_7d: 0,
      },
      {
        credential_name: "grok_webhook_pilot",
        last_triggered_at: null,
        wakes_today: 0,
        wakes_last_7d: 0,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("http");
  });

  it("infers legacy orbita audit notes without credential_name", async () => {
    const latest = await findLastTriggeredByCredential(
      memoryDbWithNotes([
        {
          frontmatter: {
            type: "instruction",
            project: "orbita",
            lane: "checker",
            triggered_at: "2026-12-08T08:00:00.000Z",
          },
          updatedAt: new Date("2026-12-08T08:00:00.000Z"),
        },
      ]),
      "personal-jacky",
    );
    expect(latest.get("cursor_webhook_orbita_checker")).toBe(
      "2026-12-08T08:00:00.000Z",
    );
  });
});