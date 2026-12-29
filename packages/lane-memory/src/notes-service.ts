import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { MemoryEnv } from "./config.js";
import type { MemoryDb } from "./db/client.js";
import { noteLinks, notes } from "./db/schema.js";
import {
  describeEmbedFailure,
  embedText,
  embedFailureReason,
  formatVectorLiteral,
} from "./embed.js";
import type { EmbedFailureReason } from "./embed.js";
import { getEmbedLogger } from "./embed-log.js";
import {
  clampNoteLinkLimit,
  clampNoteNeighborLimit,
  decodeNoteLinkCursor,
  encodeNoteLinkCursor,
  type NoteLinkCursorPayload,
  type NoteLinksListDirection,
  parseNoteLinksDirection,
} from "./note-link-cursor.js";
import {
  clampNoteListLimit,
  decodeNoteListCursor,
  encodeNoteListCursor,
  NOTE_LIST_DEFAULT_LIMIT,
} from "./note-list-cursor.js";
import {
  decodeNoteSearchCursor,
  encodeNoteSearchCursor,
  resolveNoteSearchLimit,
} from "./note-search-cursor.js";
import {
  appendNoteSearchFilterClauses,
  type NoteSearchFilters,
  parseNoteSearchFilters,
} from "./note-search-filters.js";
import {
  noteListFrontmatterEqualities,
  type NoteListFilters,
  type NoteListFrontmatterFilterKey,
} from "./note-list-filters.js";

export type { NoteListFilters } from "./note-list-filters.js";
export {
  noteMatchesListFilters,
  parseNoteListFilters,
} from "./note-list-filters.js";

export type NoteRecord = {
  id: string;
  client_id: string;
  title: string | null;
  body: string;
  frontmatter: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  untrusted_author?: true;
};

export type NoteListItem = {
  id: string;
  title: string | null;
  updated_at: string;
  frontmatter?: Record<string, unknown>;
  untrusted_author?: true;
};

export type ListNotesPageOptions = {
  limit?: number;
  cursor?: string;
  filters?: NoteListFilters;
  includeFrontmatter?: boolean;
};

export type ListNotesPageResult = {
  notes: NoteListItem[];
  next_cursor?: string;
};

type NoteListRow = {
  id: string;
  title: string | null;
  updated_at: Date | string;
  frontmatter?: unknown;
  author_api_key_id?: string | null;
};

export type NoteLinkRecord = {
  from_id: string;
  to_id: string;
  rel: string;
  created_at: string;
};

export type NoteLinkEdge = NoteLinkRecord & {
  direction: "out" | "in";
};

export type ListNoteLinksPageOptions = {
  direction?: NoteLinksListDirection;
  limit?: number;
  cursor?: string;
};

export type ListNoteLinksPageResult = {
  links: NoteLinkEdge[];
  next_cursor?: string;
};

export type EmbeddingMeta = {
  indexed: boolean;
  failure?: EmbedFailureReason;
};

export type UpsertNoteResult = NoteRecord & { embedding_meta?: EmbeddingMeta };

/** Build PUT diagnostics from embedText outcome (no secrets or note text). */
export function embeddingMetaFromEmbed(
  embedding: number[] | null,
  failure: EmbedFailureReason | null,
): EmbeddingMeta {
  if (embedding) {
    return { indexed: true };
  }
  if (failure) {
    return { indexed: false, failure };
  }
  return { indexed: false };
}

function withUntrustedAuthor<T extends object>(
  record: T,
  authorKey: string | null | undefined,
  externalAgentKeyIds?: ReadonlySet<string>,
): T {
  if (
    !externalAgentKeyIds ||
    externalAgentKeyIds.size === 0 ||
    !authorKey ||
    !externalAgentKeyIds.has(authorKey)
  ) {
    return record;
  }
  return { ...record, untrusted_author: true };
}

function toNoteRecord(
  row: {
    id: string;
    clientId: string;
    title: string | null;
    body: string;
    frontmatter: unknown;
    createdAt: Date;
    updatedAt: Date;
    authorApiKeyId?: string | null;
  },
  externalAgentKeyIds?: ReadonlySet<string>,
): NoteRecord {
  return withUntrustedAuthor(
    {
      id: row.id,
      client_id: row.clientId,
      title: row.title,
      body: row.body,
      frontmatter:
        row.frontmatter && typeof row.frontmatter === "object" && !Array.isArray(row.frontmatter)
          ? (row.frontmatter as Record<string, unknown>)
          : {},
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    },
    row.authorApiKeyId,
    externalAgentKeyIds,
  );
}

export function noteEmbedText(
  title: string | null | undefined,
  body: string,
): string {
  return title?.trim() ? `${title.trim()}\n${body}` : body;
}

function normalizeFrontmatterRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function toNoteListItem(
  row: NoteListRow,
  includeFrontmatter: boolean,
  externalAgentKeyIds?: ReadonlySet<string>,
): NoteListItem {
  const updatedAt =
    row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : new Date(row.updated_at).toISOString();
  const base: NoteListItem = {
    id: row.id,
    title: row.title,
    updated_at: updatedAt,
  };
  if (includeFrontmatter) {
    base.frontmatter = normalizeFrontmatterRecord(row.frontmatter);
  }
  return withUntrustedAuthor(base, row.author_api_key_id, externalAgentKeyIds);
}

/** Build parameterized list SQL (keyset on updated_at DESC, id DESC). */
export function buildNoteListSql(params: {
  clientId: string;
  filters: NoteListFilters;
  cursor: { updated_at: string; id: string } | null;
  limit: number;
  includeFrontmatter: boolean;
}): { text: string; values: Array<string | number> } {
  const values: Array<string | number> = [params.clientId];
  let n = 2;
  const clauses = ["client_id = $1"];

  if (params.filters.since) {
    clauses.push(`updated_at >= $${n++}::timestamptz`);
    values.push(params.filters.since.toISOString());
  }
  if (params.filters.until) {
    clauses.push(`updated_at < $${n++}::timestamptz`);
    values.push(params.filters.until.toISOString());
  }

  const fmFilters = noteListFrontmatterEqualities(params.filters);
  for (const key of Object.keys(fmFilters) as NoteListFrontmatterFilterKey[]) {
    const value = fmFilters[key];
    if (!value) continue;
    clauses.push(
      `(frontmatter->>'${key}') IS NOT NULL AND lower(frontmatter->>'${key}') = lower($${n++})`,
    );
    values.push(value);
  }

  if (params.cursor) {
    clauses.push(
      `(updated_at < $${n}::timestamptz OR (updated_at = $${n}::timestamptz AND id < $${n + 1}::uuid))`,
    );
    values.push(params.cursor.updated_at, params.cursor.id);
    n += 2;
  }

  values.push(params.limit + 1);
  const cols = params.includeFrontmatter
    ? "id, title, updated_at, frontmatter, author_api_key_id"
    : "id, title, updated_at, author_api_key_id";

  const text = `
    SELECT ${cols}
    FROM notes
    WHERE ${clauses.join(" AND ")}
    ORDER BY updated_at DESC, id DESC
    LIMIT $${values.length}
  `;
  return { text, values };
}

export async function listNotesPage(
  db: MemoryDb,
  clientId: string,
  options?: ListNotesPageOptions,
  externalAgentKeyIds?: ReadonlySet<string>,
): Promise<ListNotesPageResult> {
  const limit = clampNoteListLimit(options?.limit);
  const filters = options?.filters ?? {};
  const includeFrontmatter = options?.includeFrontmatter ?? false;
  const decoded = options?.cursor
    ? decodeNoteListCursor(options.cursor)
    : null;
  if (options?.cursor && !decoded) {
    throw new Error("Invalid cursor");
  }

  const { text, values } = buildNoteListSql({
    clientId,
    filters,
    cursor: decoded,
    limit,
    includeFrontmatter,
  });

  const rows = await db.client.unsafe<NoteListRow[]>(text, values);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const mapped = pageRows.map((row) =>
    toNoteListItem(row, includeFrontmatter, externalAgentKeyIds),
  );

  if (!hasMore || pageRows.length === 0) {
    return { notes: mapped };
  }

  const last = pageRows[pageRows.length - 1]!;
  const updatedAt =
    last.updated_at instanceof Date
      ? last.updated_at.toISOString()
      : new Date(last.updated_at).toISOString();
  return {
    notes: mapped,
    next_cursor: encodeNoteListCursor({ updated_at: updatedAt, id: last.id }),
  };
}

export async function listNotes(
  db: MemoryDb,
  clientId: string,
  limit = NOTE_LIST_DEFAULT_LIMIT,
  filters?: NoteListFilters,
  externalAgentKeyIds?: ReadonlySet<string>,
): Promise<NoteListItem[]> {
  const page = await listNotesPage(
    db,
    clientId,
    { limit, filters },
    externalAgentKeyIds,
  );
  return page.notes;
}

export async function getNoteById(
  db: MemoryDb,
  clientId: string,
  id: string,
  externalAgentKeyIds?: ReadonlySet<string>,
): Promise<NoteRecord | null> {
  const [row] = await db.db
    .select()
    .from(notes)
    .where(and(eq(notes.clientId, clientId), eq(notes.id, id)))
    .limit(1);
  return row ? toNoteRecord(row, externalAgentKeyIds) : null;
}

export type UpsertNoteInput = {
  id?: string;
  title?: string | null;
  body: string;
  frontmatter?: Record<string, unknown>;
  /** Set when the caller is an authenticated API key and principals are enabled. */
  authorApiKeyId?: string;
};

export async function upsertNote(
  db: MemoryDb,
  clientId: string,
  input: UpsertNoteInput,
  env?: MemoryEnv,
): Promise<UpsertNoteResult> {
  const id = input.id?.trim() || randomUUID();
  const title = input.title?.trim() ? input.title.trim() : null;
  const body = input.body;
  const frontmatter = input.frontmatter ?? {};
  let embedding_meta: EmbeddingMeta | undefined;
  const embedding = env
    ? await embedText(env, noteEmbedText(title, body), { purpose: "db" })
    : null;
  if (env) {
    embedding_meta = embeddingMetaFromEmbed(embedding, embedFailureReason);
  }
  const embeddingLiteral = embedding ? formatVectorLiteral(embedding) : null;

  const existing = await db.db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.clientId, clientId), eq(notes.id, id)))
    .limit(1);

  const authorApiKeyId = input.authorApiKeyId;
  if (existing.length > 0) {
    if (embeddingLiteral) {
      if (authorApiKeyId !== undefined) {
        await db.client.unsafe(
          `UPDATE notes
           SET title = $1, body = $2, frontmatter = $3::jsonb, updated_at = now(), embedding = $4::vector, author_api_key_id = $7
           WHERE id = $5 AND client_id = $6`,
          [
            title,
            body,
            JSON.stringify(frontmatter),
            embeddingLiteral,
            id,
            clientId,
            authorApiKeyId,
          ],
        );
      } else {
        await db.client.unsafe(
          `UPDATE notes
           SET title = $1, body = $2, frontmatter = $3::jsonb, updated_at = now(), embedding = $4::vector
           WHERE id = $5 AND client_id = $6`,
          [title, body, JSON.stringify(frontmatter), embeddingLiteral, id, clientId],
        );
      }
    } else {
      await db.db
        .update(notes)
        .set({
          title,
          body,
          frontmatter,
          updatedAt: new Date(),
          ...(authorApiKeyId !== undefined ? { authorApiKeyId } : {}),
        })
        .where(and(eq(notes.id, id), eq(notes.clientId, clientId)));
    }
  } else if (embeddingLiteral) {
    if (authorApiKeyId !== undefined) {
      await db.client.unsafe(
        `INSERT INTO notes (id, client_id, title, body, frontmatter, embedding, author_api_key_id)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::vector, $7)`,
        [
          id,
          clientId,
          title,
          body,
          JSON.stringify(frontmatter),
          embeddingLiteral,
          authorApiKeyId,
        ],
      );
    } else {
      await db.client.unsafe(
        `INSERT INTO notes (id, client_id, title, body, frontmatter, embedding)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::vector)`,
        [id, clientId, title, body, JSON.stringify(frontmatter), embeddingLiteral],
      );
    }
  } else {
    await db.db.insert(notes).values({
      id,
      clientId,
      title,
      body,
      frontmatter,
      ...(authorApiKeyId !== undefined ? { authorApiKeyId } : {}),
    });
  }

  const note = await getNoteById(db, clientId, id);
  if (!note) {
    throw new Error("Failed to persist note");
  }
  return embedding_meta ? { ...note, embedding_meta } : note;
}

export async function createNoteLink(
  db: MemoryDb,
  clientId: string,
  fromId: string,
  toId: string,
  rel: string,
): Promise<NoteLinkRecord> {
  if (fromId === toId) {
    throw new Error("from_id and to_id must differ");
  }

  const owned = await db.db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.clientId, clientId), eq(notes.id, fromId)))
    .limit(1);
  if (owned.length === 0) {
    throw new Error("from_id note not found");
  }

  const target = await db.db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.clientId, clientId), eq(notes.id, toId)))
    .limit(1);
  if (target.length === 0) {
    throw new Error("to_id note not found");
  }

  await db.client.unsafe(
    `INSERT INTO note_links (client_id, from_id, to_id, rel)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ON CONSTRAINT note_links_unique DO NOTHING`,
    [clientId, fromId, toId, rel],
  );

  const [row] = await db.db
    .select({
      fromId: noteLinks.fromId,
      toId: noteLinks.toId,
      rel: noteLinks.rel,
      createdAt: noteLinks.createdAt,
    })
    .from(noteLinks)
    .where(
      and(
        eq(noteLinks.clientId, clientId),
        eq(noteLinks.fromId, fromId),
        eq(noteLinks.toId, toId),
        eq(noteLinks.rel, rel),
      ),
    )
    .limit(1);

  if (!row) {
    throw new Error("Failed to create note link");
  }

  return {
    from_id: row.fromId,
    to_id: row.toId,
    rel: row.rel,
    created_at: row.createdAt.toISOString(),
  };
}

export async function listNoteLinksFrom(
  db: MemoryDb,
  clientId: string,
  fromId: string,
): Promise<NoteLinkRecord[]> {
  const rows = await db.db
    .select({
      fromId: noteLinks.fromId,
      toId: noteLinks.toId,
      rel: noteLinks.rel,
      createdAt: noteLinks.createdAt,
    })
    .from(noteLinks)
    .where(and(eq(noteLinks.clientId, clientId), eq(noteLinks.fromId, fromId)))
    .orderBy(desc(noteLinks.createdAt));
  return rows.map((row) => ({
    from_id: row.fromId,
    to_id: row.toId,
    rel: row.rel,
    created_at: row.createdAt.toISOString(),
  }));
}

export async function listNoteLinksTo(
  db: MemoryDb,
  clientId: string,
  toId: string,
): Promise<NoteLinkRecord[]> {
  const rows = await db.db
    .select({
      fromId: noteLinks.fromId,
      toId: noteLinks.toId,
      rel: noteLinks.rel,
      createdAt: noteLinks.createdAt,
    })
    .from(noteLinks)
    .where(and(eq(noteLinks.clientId, clientId), eq(noteLinks.toId, toId)))
    .orderBy(desc(noteLinks.createdAt));
  return rows.map((row) => ({
    from_id: row.fromId,
    to_id: row.toId,
    rel: row.rel,
    created_at: row.createdAt.toISOString(),
  }));
}

type NoteLinkRow = {
  from_id: string;
  to_id: string;
  rel: string;
  created_at: Date | string;
  direction: "out" | "in";
};

function buildNoteLinkKeysetSql(
  values: Array<string | number>,
  cursor: NoteLinkCursorPayload,
  startParam: number,
): string {
  const at = startParam;
  const from = startParam + 1;
  const to = startParam + 2;
  const rel = startParam + 3;
  values.push(cursor.created_at, cursor.from_id, cursor.to_id, cursor.rel);
  return `AND (
    created_at < $${at}::timestamptz
    OR (created_at = $${at}::timestamptz AND from_id < $${from}::uuid)
    OR (created_at = $${at}::timestamptz AND from_id = $${from}::uuid AND to_id < $${to}::uuid)
    OR (created_at = $${at}::timestamptz AND from_id = $${from}::uuid AND to_id = $${to}::uuid AND rel < $${rel})
  )`;
}

export function buildNoteLinksSql(opts: {
  clientId: string;
  noteId: string;
  direction: NoteLinksListDirection;
  cursor: NoteLinkCursorPayload | null;
  limit: number;
}): { text: string; values: Array<string | number> } {
  const values: Array<string | number> = [opts.clientId, opts.noteId];
  const fetchLimit = opts.limit + 1;
  const keyset = opts.cursor ? buildNoteLinkKeysetSql(values, opts.cursor, 3) : "";

  const outSelect = `SELECT from_id, to_id, rel, created_at, 'out'::text AS direction
    FROM note_links
    WHERE client_id = $1 AND from_id = $2::uuid ${keyset}`;

  const inSelect = `SELECT from_id, to_id, rel, created_at, 'in'::text AS direction
    FROM note_links
    WHERE client_id = $1 AND to_id = $2::uuid ${keyset}`;

  if (opts.direction === "out") {
    return {
      text: `${outSelect}
        ORDER BY created_at DESC, from_id DESC, to_id DESC, rel DESC
        LIMIT ${fetchLimit}`,
      values,
    };
  }
  if (opts.direction === "in") {
    return {
      text: `${inSelect}
        ORDER BY created_at DESC, from_id DESC, to_id DESC, rel DESC
        LIMIT ${fetchLimit}`,
      values,
    };
  }

  return {
    text: `SELECT * FROM (
      ${outSelect}
      UNION ALL
      ${inSelect}
    ) links
    ORDER BY created_at DESC, from_id DESC, to_id DESC, rel DESC
    LIMIT ${fetchLimit}`,
    values,
  };
}

function toNoteLinkEdge(row: NoteLinkRow): NoteLinkEdge {
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString();
  return {
    from_id: row.from_id,
    to_id: row.to_id,
    rel: row.rel,
    created_at: createdAt,
    direction: row.direction,
  };
}

export async function listNoteLinksPage(
  db: MemoryDb,
  clientId: string,
  noteId: string,
  options?: ListNoteLinksPageOptions,
): Promise<ListNoteLinksPageResult> {
  const direction = parseNoteLinksDirection(options?.direction);
  const limit = clampNoteLinkLimit(options?.limit);
  const decoded = options?.cursor ? decodeNoteLinkCursor(options.cursor) : null;
  if (options?.cursor && !decoded) {
    throw new Error("Invalid cursor");
  }

  const note = await getNoteById(db, clientId, noteId);
  if (!note) {
    throw new Error("Note not found");
  }

  const { text, values } = buildNoteLinksSql({
    clientId,
    noteId,
    direction,
    cursor: decoded,
    limit,
  });

  const rows = await db.client.unsafe<NoteLinkRow[]>(text, values);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const links = pageRows.map(toNoteLinkEdge);

  if (!hasMore || pageRows.length === 0) {
    return { links };
  }

  const last = pageRows[pageRows.length - 1]!;
  return {
    links,
    next_cursor: encodeNoteLinkCursor({
      created_at: toNoteLinkEdge(last).created_at,
      from_id: last.from_id,
      to_id: last.to_id,
      rel: last.rel,
      direction: last.direction,
    }),
  };
}

export type NoteNeighbor = {
  id: string;
  title: string | null;
  body?: string;
  depth: number;
  rel: string;
  direction: "out" | "in";
};

export type GetNoteNeighborsOptions = {
  depth?: number;
  includeIncoming?: boolean;
  limit?: number;
  includeBody?: boolean;
};

export async function getNoteNeighbors(
  db: MemoryDb,
  clientId: string,
  startId: string,
  options?: GetNoteNeighborsOptions,
): Promise<NoteNeighbor[]> {
  const maxDepth = Math.min(Math.max(options?.depth ?? 1, 1), 4);
  const includeIncoming = options?.includeIncoming ?? true;
  const neighborLimit = clampNoteNeighborLimit(options?.limit);
  const includeBody = options?.includeBody ?? false;

  const root = await getNoteById(db, clientId, startId);
  if (!root) {
    throw new Error("Note not found");
  }

  const seen = new Set<string>([startId]);
  const out: NoteNeighbor[] = [];
  let frontier: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];

  while (frontier.length > 0) {
    const nextFrontier: Array<{ id: string; depth: number }> = [];
    for (const node of frontier) {
      if (node.depth >= maxDepth) continue;

      const outgoing = await listNoteLinksFrom(db, clientId, node.id);
      for (const link of outgoing) {
        if (seen.has(link.to_id)) continue;
        seen.add(link.to_id);
        const note = await getNoteById(db, clientId, link.to_id);
        if (!note) continue;
        const neighbor: NoteNeighbor = {
          id: note.id,
          title: note.title,
          depth: node.depth + 1,
          rel: link.rel,
          direction: "out",
        };
        if (includeBody) neighbor.body = note.body;
        out.push(neighbor);
        if (out.length >= neighborLimit) return out;
        nextFrontier.push({ id: link.to_id, depth: node.depth + 1 });
      }

      if (includeIncoming) {
        const incoming = await listNoteLinksTo(db, clientId, node.id);
        for (const link of incoming) {
          if (seen.has(link.from_id)) continue;
          seen.add(link.from_id);
          const note = await getNoteById(db, clientId, link.from_id);
          if (!note) continue;
          const neighbor: NoteNeighbor = {
            id: note.id,
            title: note.title,
            depth: node.depth + 1,
            rel: link.rel,
            direction: "in",
          };
          if (includeBody) neighbor.body = note.body;
          out.push(neighbor);
          if (out.length >= neighborLimit) return out;
          nextFrontier.push({ id: link.from_id, depth: node.depth + 1 });
        }
      }
    }
    frontier = nextFrontier;
  }

  return out;
}

export type NoteSearchHit = {
  id: string;
  title: string | null;
  body: string;
  updated_at: string;
  untrusted_author?: true;
};

export type NoteSearchRetrieval = "vector" | "keyword";

export type SearchNotesParams = {
  limit?: number;
  top_k?: number;
  cursor?: string;
  filters?: NoteSearchFilters;
};

export type NoteSearchResult = {
  notes: NoteSearchHit[];
  retrieval: NoteSearchRetrieval;
  embedding: { status: "ok" | "unavailable"; reason?: string; detail?: string };
  next_cursor?: string;
};

export type { NoteSearchFilters };
export { parseNoteSearchFilters };

/** ILIKE patterns for title+body keyword search. Tokens shorter than 2 characters are dropped. */
export function keywordSearchPatterns(query: string): string[] {
  const escape = (token: string) => token.replace(/[%_\\]/g, "\\$&");
  const tokens = query
    .trim()
    .split(/\s+/)
    .map(escape)
    .filter((token) => token.replace(/\\/g, "").length >= 2)
    .slice(0, 8);
  if (tokens.length > 0) return tokens.map((token) => `%${token}%`);
  const raw = escape(query.trim());
  return raw ? [`%${raw}%`] : [];
}

/** True when every keyword pattern occurs in the title or the body. Used by tests and the SQL fallback. */
export function noteMatchesKeywordQuery(
  title: string | null,
  body: string,
  query: string,
): boolean {
  const patterns = keywordSearchPatterns(query);
  if (patterns.length === 0) return false;
  const hayTitle = (title ?? "").toLowerCase();
  const hayBody = body.toLowerCase();
  return patterns.every((pattern) => {
    const needle = pattern
      .slice(1, -1)
      .replace(/\\([%_\\])/g, "$1")
      .toLowerCase();
    return hayTitle.includes(needle) || hayBody.includes(needle);
  });
}

type NoteSearchRow = {
  id: string;
  title: string | null;
  body: string;
  updated_at: Date | string;
  author_api_key_id?: string | null;
};

function toSearchHit(
  row: NoteSearchRow,
  externalAgentKeyIds?: ReadonlySet<string>,
): NoteSearchHit {
  return withUntrustedAuthor(
    {
      id: row.id,
      title: row.title,
      body: row.body,
      updated_at:
        row.updated_at instanceof Date
          ? row.updated_at.toISOString()
          : new Date(row.updated_at).toISOString(),
    },
    row.author_api_key_id,
    externalAgentKeyIds,
  );
}

async function countEmbeddedNotes(
  db: MemoryDb,
  clientId: string,
  filters: NoteSearchFilters = {},
): Promise<number> {
  const clauses = ["client_id = $1", "embedding IS NOT NULL"];
  const values: Array<string | number> = [clientId];
  appendNoteSearchFilterClauses(clauses, values, 2, filters);
  const rows = await db.client.unsafe<Array<{ count: number }>>(
    `SELECT count(*)::int AS count FROM notes WHERE ${clauses.join(" AND ")}`,
    values,
  );
  return rows[0]?.count ?? 0;
}

async function keywordSearchNotes(
  db: MemoryDb,
  clientId: string,
  queryText: string,
  limit: number,
  offset: number,
  filters: NoteSearchFilters,
  externalAgentKeyIds?: ReadonlySet<string>,
): Promise<{ hits: NoteSearchHit[]; hasMore: boolean }> {
  const patterns = keywordSearchPatterns(queryText);
  if (patterns.length === 0) return { hits: [], hasMore: false };
  const params: Array<string | number> = [clientId];
  const clauses: string[] = ["client_id = $1"];
  appendNoteSearchFilterClauses(clauses, params, 2, filters);
  for (const pattern of patterns) {
    params.push(pattern);
    const index = params.length;
    clauses.push(
      `(COALESCE(title, '') ILIKE $${index} OR body ILIKE $${index})`,
    );
  }
  params.push(offset);
  const offsetIndex = params.length;
  params.push(limit + 1);
  const limitIndex = params.length;
  const rows = await db.client.unsafe<NoteSearchRow[]>(
    `SELECT id, title, body, updated_at, author_api_key_id
     FROM notes
     WHERE ${clauses.join(" AND ")}
     ORDER BY updated_at DESC, id DESC
     OFFSET $${offsetIndex}
     LIMIT $${limitIndex}`,
    params,
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    hits: pageRows.map((row) => toSearchHit(row, externalAgentKeyIds)),
    hasMore,
  };
}

async function vectorSearchNotes(
  db: MemoryDb,
  clientId: string,
  vector: string,
  limit: number,
  offset: number,
  filters: NoteSearchFilters,
  externalAgentKeyIds?: ReadonlySet<string>,
): Promise<{ hits: NoteSearchHit[]; hasMore: boolean }> {
  const params: Array<string | number> = [clientId];
  const clauses = ["client_id = $1", "embedding IS NOT NULL"];
  const nextIndex = appendNoteSearchFilterClauses(clauses, params, 2, filters);
  params.push(vector);
  const vectorIndex = nextIndex;
  params.push(offset);
  const offsetIndex = params.length;
  params.push(limit + 1);
  const limitIndex = params.length;
  const rows = await db.client.unsafe<NoteSearchRow[]>(
    `SELECT id, title, body, updated_at, author_api_key_id
     FROM notes
     WHERE ${clauses.join(" AND ")}
     ORDER BY embedding <=> $${vectorIndex}::vector
     OFFSET $${offsetIndex}
     LIMIT $${limitIndex}`,
    params,
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    hits: pageRows.map((row) => toSearchHit(row, externalAgentKeyIds)),
    hasMore,
  };
}

function searchNextCursor(
  offset: number,
  pageSize: number,
  hasMore: boolean,
): string | undefined {
  if (!hasMore) return undefined;
  return encodeNoteSearchCursor({ offset: offset + pageSize });
}

function logKeywordFallback(env: MemoryEnv, reason: string): void {
  getEmbedLogger().warn(
    {
      event: "note_search_keyword_fallback",
      reason,
      provider: env.EMBEDDING_PROVIDER,
    },
    "note_search fell back to keyword search over title and body",
  );
}

/**
 * Vector search when embeddings work. Otherwise keyword match on title and body.
 * A configured provider that returns no neighbours, while some notes are embedded,
 * stays an empty vector result (a real miss, not a silent outage).
 */
function normalizeSearchRequest(
  legacyOrParams?: number | SearchNotesParams,
): { limit: number; offset: number; filters: NoteSearchFilters } {
  const params: SearchNotesParams =
    typeof legacyOrParams === "number" ? { top_k: legacyOrParams } : (legacyOrParams ?? {});
  const limit = resolveNoteSearchLimit({ limit: params.limit, top_k: params.top_k });
  const filters = params.filters ?? {};
  if (!params.cursor) {
    return { limit, offset: 0, filters };
  }
  const decoded = decodeNoteSearchCursor(params.cursor);
  if (!decoded) {
    throw new Error("Invalid cursor");
  }
  return { limit, offset: decoded.offset, filters };
}

export async function searchNotesDetailed(
  db: MemoryDb,
  clientId: string,
  queryText: string,
  env: MemoryEnv,
  legacyOrParams?: number | SearchNotesParams,
  externalAgentKeyIds?: ReadonlySet<string>,
): Promise<NoteSearchResult> {
  const { limit, offset, filters } = normalizeSearchRequest(legacyOrParams);
  const embedding = await embedText(env, queryText.trim(), { purpose: "query" });
  if (embedding) {
    const vector = formatVectorLiteral(embedding);
    const page = await vectorSearchNotes(
      db,
      clientId,
      vector,
      limit,
      offset,
      filters,
      externalAgentKeyIds,
    );
    if (page.hits.length > 0 || (await countEmbeddedNotes(db, clientId, filters)) > 0) {
      return {
        notes: page.hits,
        retrieval: "vector",
        embedding: { status: "ok" },
        next_cursor: searchNextCursor(offset, page.hits.length, page.hasMore),
      };
    }
    logKeywordFallback(env, "no_stored_embeddings");
    const keywordPage = await keywordSearchNotes(
      db,
      clientId,
      queryText,
      limit,
      offset,
      filters,
      externalAgentKeyIds,
    );
    return {
      notes: keywordPage.hits,
      retrieval: "keyword",
      embedding: { status: "unavailable", reason: "no_stored_embeddings" },
      next_cursor: searchNextCursor(offset, keywordPage.hits.length, keywordPage.hasMore),
    };
  }

  const reason = embedFailureReason?.reason ?? "embed_unavailable";
  const detail = embedFailureReason ? describeEmbedFailure(embedFailureReason) : undefined;
  logKeywordFallback(env, reason);
  const keywordPage = await keywordSearchNotes(
    db,
    clientId,
    queryText,
    limit,
    offset,
    filters,
    externalAgentKeyIds,
  );
  return {
    notes: keywordPage.hits,
    retrieval: "keyword",
    embedding: {
      status: "unavailable",
      reason,
      ...(detail && detail !== reason ? { detail } : {}),
    },
    next_cursor: searchNextCursor(offset, keywordPage.hits.length, keywordPage.hasMore),
  };
}

export async function searchNotes(
  db: MemoryDb,
  clientId: string,
  queryText: string,
  env: MemoryEnv,
  legacyOrParams?: number | SearchNotesParams,
): Promise<NoteSearchHit[]> {
  const result = await searchNotesDetailed(db, clientId, queryText, env, legacyOrParams);
  return result.notes;
}

export function formatNoteContextLines(
  notes: Array<{ id: string; title: string | null; body: string }>,
): string {
  if (notes.length === 0) return "";
  return notes
    .map((note) => {
      const heading = note.title?.trim() ? note.title.trim() : note.id;
      const bodyPreview =
        note.body.length > 1200 ? `${note.body.slice(0, 1200)}…` : note.body;
      return `### ${heading} (${note.id})\n${bodyPreview}`;
    })
    .join("\n\n");
}

export type NoteExportFile = {
  path: string;
  body: string;
};

export type NotesExport = {
  files: NoteExportFile[];
};

/** Safe Obsidian-ish filename from title (fallback id). */
export function noteExportPath(note: { id: string; title: string | null }): string {
  const raw = note.title?.trim();
  if (!raw) return `${note.id}.md`;
  const safe = raw
    .replace(/[/\\?%*:|"<>]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${safe || note.id}.md`;
}

/** Markdown body with H1 + outgoing [[wikilinks]] (title, else id). */
export function formatNoteExportBody(
  note: { id: string; title: string | null; body: string },
  linkedNotes: Array<{ id: string; title: string | null }>,
): string {
  const heading = note.title?.trim() ? note.title.trim() : note.id;
  const parts = [`# ${heading}`, "", note.body];
  if (linkedNotes.length > 0) {
    parts.push("", "## Links", "");
    for (const target of linkedNotes) {
      const label = target.title?.trim() ? target.title.trim() : target.id;
      parts.push(`- [[${label}]]`);
    }
  }
  return `${parts.join("\n")}\n`;
}

export async function exportNotes(db: MemoryDb, clientId: string): Promise<NotesExport> {
  const rows = await db.db
    .select()
    .from(notes)
    .where(eq(notes.clientId, clientId))
    .orderBy(desc(notes.updatedAt));

  const titleById = new Map(rows.map((row) => [row.id, row.title]));

  const linkRows = await db.db
    .select({
      fromId: noteLinks.fromId,
      toId: noteLinks.toId,
    })
    .from(noteLinks)
    .where(eq(noteLinks.clientId, clientId));

  const toIdsByFrom = new Map<string, string[]>();
  for (const link of linkRows) {
    const list = toIdsByFrom.get(link.fromId) ?? [];
    list.push(link.toId);
    toIdsByFrom.set(link.fromId, list);
  }

  const usedPaths = new Map<string, number>();
  const files: NoteExportFile[] = [];

  for (const row of rows) {
    const note = toNoteRecord(row);
    const linked = (toIdsByFrom.get(note.id) ?? []).map((id) => ({
      id,
      title: titleById.has(id) ? (titleById.get(id) ?? null) : null,
    }));

    let path = noteExportPath(note);
    const count = usedPaths.get(path) ?? 0;
    usedPaths.set(path, count + 1);
    if (count > 0) {
      path = `${path.replace(/\.md$/, "")}-${note.id.slice(0, 8)}.md`;
    }

    files.push({
      path,
      body: formatNoteExportBody(note, linked),
    });
  }

  return { files };
}

export type NoteContextOptions = {
  graphFrom?: string;
  depth?: number;
  includeIncoming?: boolean;
  queryText?: string;
  env?: MemoryEnv;
  topK?: number;
};

export async function getNoteContext(
  db: MemoryDb,
  clientId: string,
  options?: NoteContextOptions,
): Promise<string> {
  const topK = options?.topK ?? options?.env?.MEMORY_TOP_K ?? 8;
  const byId = new Map<string, { id: string; title: string | null; body: string }>();

  if (options?.graphFrom) {
    try {
      const neighbors = await getNoteNeighbors(db, clientId, options.graphFrom, {
        depth: options.depth,
        includeIncoming: options.includeIncoming,
        includeBody: true,
      });
      for (const neighbor of neighbors) {
        if (!neighbor.body) continue;
        byId.set(neighbor.id, {
          id: neighbor.id,
          title: neighbor.title,
          body: neighbor.body,
        });
      }
      const root = await getNoteById(db, clientId, options.graphFrom);
      if (root) {
        byId.set(root.id, { id: root.id, title: root.title, body: root.body });
      }
    } catch {
      // graph root missing — fall through to vector search only
    }
  }

  const queryText = options?.queryText?.trim();
  if (queryText && options?.env) {
    const hits = await searchNotes(db, clientId, queryText, options.env, topK);
    for (const hit of hits) {
      if (!byId.has(hit.id)) {
        byId.set(hit.id, { id: hit.id, title: hit.title, body: hit.body });
      }
    }
  }

  if (byId.size === 0 && options?.env) {
    const rows = await db.db
      .select({ id: notes.id, title: notes.title, body: notes.body })
      .from(notes)
      .where(eq(notes.clientId, clientId))
      .orderBy(desc(notes.updatedAt))
      .limit(topK);
    for (const row of rows) {
      byId.set(row.id, { id: row.id, title: row.title, body: row.body });
    }
  }

  return formatNoteContextLines([...byId.values()]);
}
