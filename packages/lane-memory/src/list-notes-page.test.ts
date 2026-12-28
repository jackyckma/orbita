import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMemoryDb, type MemoryDb } from "./db/client.js";
import { decodeNoteListCursor } from "./note-list-cursor.js";
import {
  buildNoteListSql,
  listNotesPage,
  upsertNote,
} from "./notes-service.js";

const databaseUrl = process.env.DATABASE_URL;

describe("buildNoteListSql", () => {
  it("includes allow-listed frontmatter filters and keyset cursor", () => {
    const { text, values } = buildNoteListSql({
      clientId: "c1",
      filters: { type: "report", project: "mynote" },
      cursor: {
        updated_at: "2026-01-02T00:00:00.000Z",
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
      limit: 50,
      includeFrontmatter: false,
    });
    expect(text).toContain("lower(frontmatter->>'type')");
    expect(text).toContain("lower(frontmatter->>'project')");
    expect(text).toContain("ORDER BY updated_at DESC, id DESC");
    expect(text).toContain("LIMIT");
    expect(values[0]).toBe("c1");
    expect(values).toContain("report");
    expect(values).toContain("mynote");
  });

  it("adds an exclusive until bound on updated_at", () => {
    const until = "2026-06-15T12:00:00.000Z";
    const { text, values } = buildNoteListSql({
      clientId: "c1",
      filters: { until: new Date(until) },
      cursor: null,
      limit: 50,
      includeFrontmatter: false,
    });
    expect(text).toContain("updated_at <");
    expect(values).toContain(until);
  });
});

describe.skipIf(!databaseUrl)("listNotesPage integration", () => {
  let db: MemoryDb;
  const clientId = `note-list-${randomUUID().slice(0, 8)}`;

  it("paginates past 200 notes with stable cursors and filters", async () => {
    db = createMemoryDb(databaseUrl!);
    const base = new Date("2026-01-01T00:00:00.000Z").getTime();
    const ids: string[] = [];

    for (let i = 0; i < 250; i++) {
      const id = randomUUID();
      ids.push(id);
      const updatedAt = new Date(base + i * 1000);
      const fm =
        i % 3 === 0
          ? { type: "chapter", project: "mynote", kind: "doc" }
          : { type: "other", project: "other" };
      await db.client.unsafe(
        `INSERT INTO notes (id, client_id, title, body, frontmatter, updated_at, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $6::timestamptz)`,
        [id, clientId, `note-${i}`, "body", JSON.stringify(fm), updatedAt.toISOString()],
      );
    }

    const filtered = await listNotesPage(db, clientId, {
      limit: 100,
      filters: { type: "chapter", project: "mynote" },
    });
    expect(filtered.notes.length).toBe(84);
    expect(filtered.next_cursor).toBeUndefined();

    const tieIdA = randomUUID();
    const tieIdB = randomUUID();
    const tieTime = new Date("2026-12-01T00:00:00.000Z");
    for (const id of [tieIdA, tieIdB]) {
      await upsertNote(db, clientId, {
        id,
        body: "tie",
        title: id === tieIdA ? "tie-a" : "tie-b",
        frontmatter: { type: "tie" },
      });
      await db.client.unsafe(
        `UPDATE notes SET updated_at = $1::timestamptz WHERE id = $2`,
        [tieTime.toISOString(), id],
      );
    }

    const tiePage1 = await listNotesPage(db, clientId, {
      limit: 1,
      filters: { type: "tie" },
    });
    expect(tiePage1.notes).toHaveLength(1);
    expect(tiePage1.next_cursor).toBeTruthy();
    expect(decodeNoteListCursor(tiePage1.next_cursor!)!.id).toBe(tiePage1.notes[0]!.id);
    const tiePage2 = await listNotesPage(db, clientId, {
      limit: 1,
      cursor: tiePage1.next_cursor,
      filters: { type: "tie" },
    });
    expect(tiePage2.notes).toHaveLength(1);
    expect(
      [tiePage1.notes[0]!.id, tiePage2.notes[0]!.id].sort(),
    ).toEqual([tieIdA, tieIdB].sort());

    const withFm = await listNotesPage(db, clientId, {
      limit: 5,
      includeFrontmatter: true,
      filters: { project: "mynote" },
    });
    expect(withFm.notes[0]?.frontmatter).toMatchObject({ project: "mynote" });

    const defaults = await listNotesPage(db, clientId, { limit: 50 });
    expect(defaults.notes.length).toBe(50);
    expect(defaults.next_cursor).toBeTruthy();

    const total = await listNotesPage(db, clientId, { limit: 200 });
    expect(total.notes.length).toBe(200);
    expect(total.next_cursor).toBeTruthy();

    const rest = await listNotesPage(db, clientId, {
      limit: 200,
      cursor: total.next_cursor,
    });
    expect(rest.notes.length).toBeGreaterThan(50);

    const olderId = randomUUID();
    const newerId = randomUUID();
    await db.client.unsafe(
      `INSERT INTO notes (id, client_id, title, body, frontmatter, updated_at, created_at)
       VALUES ($1, $2, 'older', 'body', '{}'::jsonb, $3::timestamptz, $3::timestamptz),
              ($4, $2, 'newer', 'body', '{}'::jsonb, $5::timestamptz, $5::timestamptz)`,
      [
        olderId,
        clientId,
        "2026-06-10T00:00:00.000Z",
        newerId,
        "2026-06-20T00:00:00.000Z",
      ],
    );
    const untilBound = await listNotesPage(db, clientId, {
      limit: 50,
      filters: { until: new Date("2026-06-15T12:00:00.000Z") },
    });
    const returnedIds = untilBound.notes.map((note) => note.id);
    expect(returnedIds).toContain(olderId);
    expect(returnedIds).not.toContain(newerId);

    await db.client.unsafe(`DELETE FROM notes WHERE client_id = $1`, [clientId]);
  });
});