import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMemoryDb, type MemoryDb } from "./db/client.js";
import { buildNoteLinksSql } from "./notes-service.js";
import {
  createNoteLink,
  getNoteNeighbors,
  listNoteLinksPage,
  upsertNote,
} from "./notes-service.js";

const databaseUrl = process.env.DATABASE_URL;

describe("buildNoteLinksSql", () => {
  it("filters outgoing edges and applies keyset cursor", () => {
    const { text, values } = buildNoteLinksSql({
      clientId: "c1",
      noteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      direction: "out",
      cursor: {
        created_at: "2026-01-02T00:00:00.000Z",
        from_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        to_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        rel: "refs",
        direction: "out",
      },
      limit: 50,
    });
    expect(text).toContain("from_id = $2::uuid");
    expect(text).toContain("created_at <");
    expect(values[0]).toBe("c1");
    expect(values).toContain("refs");
  });
});

describe.skipIf(!databaseUrl)("listNoteLinksPage integration", () => {
  let db: MemoryDb;
  const clientId = `note-links-${randomUUID().slice(0, 8)}`;

  it("respects direction, limit, and neighbor body default", async () => {
    db = createMemoryDb(databaseUrl!);
    const root = await upsertNote(db, clientId, { body: "root" });
    const outTarget = await upsertNote(db, clientId, { body: "out" });
    const inSource = await upsertNote(db, clientId, { body: "in" });
    const extra = await upsertNote(db, clientId, { body: "extra" });

    await createNoteLink(db, clientId, root.id, outTarget.id, "out_rel");
    await createNoteLink(db, clientId, inSource.id, root.id, "in_rel");
    await createNoteLink(db, clientId, root.id, extra.id, "out2");

    const outOnly = await listNoteLinksPage(db, clientId, root.id, {
      direction: "out",
      limit: 50,
    });
    expect(outOnly.links.every((l) => l.direction === "out")).toBe(true);
    expect(outOnly.links.map((l) => l.to_id).sort()).toEqual(
      [outTarget.id, extra.id].sort(),
    );
    for (const link of outOnly.links) {
      expect(link).not.toHaveProperty("body");
    }

    const inOnly = await listNoteLinksPage(db, clientId, root.id, {
      direction: "in",
    });
    expect(inOnly.links).toHaveLength(1);
    expect(inOnly.links[0]?.from_id).toBe(inSource.id);
    expect(inOnly.links[0]?.direction).toBe("in");

    const both = await listNoteLinksPage(db, clientId, root.id, {
      direction: "both",
      limit: 50,
    });
    expect(both.links.length).toBe(3);

    const page1 = await listNoteLinksPage(db, clientId, root.id, {
      direction: "both",
      limit: 2,
    });
    expect(page1.links).toHaveLength(2);
    expect(page1.next_cursor).toBeTruthy();

    const page2 = await listNoteLinksPage(db, clientId, root.id, {
      direction: "both",
      limit: 2,
      cursor: page1.next_cursor,
    });
    expect(page2.links).toHaveLength(1);
    expect(page2.next_cursor).toBeUndefined();

    const neighbors = await getNoteNeighbors(db, clientId, root.id, {
      depth: 1,
      includeIncoming: true,
      limit: 50,
    });
    expect(neighbors.length).toBeGreaterThan(0);
    for (const row of neighbors) {
      expect(row).not.toHaveProperty("body");
    }

    const withBodies = await getNoteNeighbors(db, clientId, root.id, {
      depth: 1,
      includeIncoming: true,
      includeBody: true,
      limit: 2,
    });
    expect(withBodies).toHaveLength(2);
    expect(withBodies.every((row) => typeof row.body === "string")).toBe(true);
  });
});