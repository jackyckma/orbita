import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { ApiErrorBodySchema } from "@orbita/platform";
import { getAuth } from "@orbita/auth";
import { badRequest, notFound } from "@orbita/platform";
import type { MemoryDb } from "../db/client.js";
import type { MemoryEnv } from "../config.js";
import {
  createNoteLink,
  exportNotes,
  getNoteById,
  getNoteNeighbors,
  listNoteLinksFrom,
  listNotesPage,
  parseNoteListFilters,
  parseNoteSearchFilters,
  searchNotesDetailed,
  upsertNote,
} from "../notes-service.js";
import { decodeNoteListCursor } from "../note-list-cursor.js";
import { noteListHasFrontmatterFilters } from "../note-list-filters.js";

const NoteSchema = z.object({
  id: z.string().uuid(),
  client_id: z.string(),
  title: z.string().nullable(),
  body: z.string(),
  frontmatter: z.record(z.unknown()),
  created_at: z.string(),
  updated_at: z.string(),
  untrusted_author: z.literal(true).optional(),
});

const EmbedFailureReasonSchema = z.union([
  z.object({ reason: z.literal("missing_key") }),
  z.object({ reason: z.literal("empty_text") }),
  z.object({ reason: z.literal("http_error"), httpStatus: z.number() }),
  z.object({
    reason: z.literal("minimax_status"),
    statusCode: z.number(),
    statusMsg: z.string().optional(),
  }),
  z.object({ reason: z.literal("no_vector") }),
  z.object({
    reason: z.literal("dimension_mismatch"),
    actual: z.number(),
    expected: z.number(),
  }),
  z.object({
    reason: z.literal("network_error"),
    detail: z.string().optional(),
  }),
  z.object({ reason: z.literal("rate_limited_breaker") }),
]);

const EmbeddingMetaSchema = z.object({
  indexed: z.boolean(),
  failure: EmbedFailureReasonSchema.optional(),
});

const NoteUpsertResponseSchema = NoteSchema.extend({
  embedding_meta: EmbeddingMetaSchema.optional(),
});

const NoteLinkSchema = z.object({
  from_id: z.string().uuid(),
  to_id: z.string().uuid(),
  rel: z.string(),
  created_at: z.string(),
});

export function createNoteRoutes(
  db: MemoryDb,
  env: MemoryEnv,
  options?: {
    externalAgentKeyIds?: (clientId: string) => Promise<ReadonlySet<string>>;
  },
): OpenAPIHono {
  const app = new OpenAPIHono();

  async function externalKeys(clientId: string): Promise<ReadonlySet<string> | undefined> {
    if (!options?.externalAgentKeyIds) return undefined;
    return options.externalAgentKeyIds(clientId);
  }

  const listRoute = createRoute({
    method: "get",
    path: "/notes",
    tags: ["Notes"],
    summary: "List notes for the authenticated client",
    request: {
      query: z.object({
        project: z.string().optional(),
        type: z.string().optional(),
        kind: z.string().optional(),
        read_status: z.string().optional(),
        status: z.string().optional(),
        since: z.string().optional(),
        until: z.string().optional(),
        updated_since: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        cursor: z.string().optional(),
        include_frontmatter: z
          .enum(["true", "false"])
          .optional()
          .transform((v) => v === "true"),
      }),
    },
    responses: {
      200: {
        description: "Note list",
        content: {
          "application/json": {
            schema: z.object({
              notes: z.array(
                z.object({
                  id: z.string().uuid(),
                  title: z.string().nullable(),
                  updated_at: z.string(),
                  frontmatter: z.record(z.unknown()).optional(),
                  untrusted_author: z.literal(true).optional(),
                }),
              ),
              next_cursor: z.string().optional(),
            }),
          },
        },
      },
    },
  });

  app.openapi(listRoute, async (c) => {
    const auth = getAuth(c);
    const query = c.req.valid("query");
    const filters = parseNoteListFilters(query);
    if (query.cursor && !decodeNoteListCursor(query.cursor)) {
      throw badRequest("Invalid cursor");
    }
    const page = await listNotesPage(
      db,
      auth.clientId,
      {
        limit: query.limit,
        cursor: query.cursor,
        filters,
        includeFrontmatter: query.include_frontmatter ?? false,
      },
      await externalKeys(auth.clientId),
    );
    const legacyShape =
      query.limit === undefined &&
      !query.cursor &&
      query.include_frontmatter !== true &&
      !filters.since &&
      !filters.until &&
      !noteListHasFrontmatterFilters(filters);
    if (legacyShape) {
      return c.json({ notes: page.notes }, 200);
    }
    return c.json(
      page.next_cursor
        ? { notes: page.notes, next_cursor: page.next_cursor }
        : { notes: page.notes },
      200,
    );
  });

  const searchRoute = createRoute({
    method: "get",
    path: "/notes/search",
    tags: ["Notes"],
    summary: "Search notes (embeddings, or keyword title+body when embeddings are unavailable)",
    request: {
      query: z.object({
        q: z.string().min(1),
        top_k: z.coerce.number().int().min(1).max(20).optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
        project: z.string().optional(),
        type: z.string().optional(),
        since: z.string().optional(),
        until: z.string().optional(),
        cursor: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description: "Search hits",
        content: {
          "application/json": {
            schema: z.object({
              notes: z.array(
                z.object({
                  id: z.string().uuid(),
                  title: z.string().nullable(),
                  body: z.string(),
                  updated_at: z.string(),
                  untrusted_author: z.literal(true).optional(),
                }),
              ),
              retrieval: z.enum(["vector", "keyword"]),
              embedding: z.object({
                status: z.enum(["ok", "unavailable"]),
                reason: z.string().optional(),
                detail: z.string().optional(),
              }),
              next_cursor: z.string().optional(),
            }),
          },
        },
      },
    },
  });

  app.openapi(searchRoute, async (c) => {
    const auth = getAuth(c);
    const query = c.req.valid("query");
    try {
      const result = await searchNotesDetailed(
        db,
        auth.clientId,
        query.q,
        env,
        {
          top_k: query.top_k,
          limit: query.limit,
          cursor: query.cursor,
          filters: parseNoteSearchFilters(query),
        },
        await externalKeys(auth.clientId),
      );
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof Error && err.message === "Invalid cursor") {
        throw badRequest("Invalid cursor");
      }
      throw err;
    }
  });

  const exportRoute = createRoute({
    method: "get",
    path: "/notes/export",
    tags: ["Notes"],
    summary: "Export all notes as Obsidian-friendly Markdown files",
    responses: {
      200: {
        description: "Markdown export payload",
        content: {
          "application/json": {
            schema: z.object({
              files: z.array(
                z.object({
                  path: z.string(),
                  body: z.string(),
                }),
              ),
            }),
          },
        },
      },
    },
  });

  app.openapi(exportRoute, async (c) => {
    const auth = getAuth(c);
    const result = await exportNotes(db, auth.clientId);
    return c.json(result, 200);
  });

  const getRoute = createRoute({
    method: "get",
    path: "/notes/{id}",
    tags: ["Notes"],
    summary: "Read a note by id",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Note",
        content: { "application/json": { schema: NoteSchema } },
      },
      404: {
        description: "Not found",
        content: { "application/json": { schema: ApiErrorBodySchema } },
      },
    },
  });

  app.openapi(getRoute, async (c) => {
    const auth = getAuth(c);
    const { id } = c.req.valid("param");
    const note = await getNoteById(
      db,
      auth.clientId,
      id,
      await externalKeys(auth.clientId),
    );
    if (!note) throw notFound("Note not found");
    return c.json(note, 200);
  });

  const upsertRoute = createRoute({
    method: "put",
    path: "/notes/{id}",
    tags: ["Notes"],
    summary: "Create or update a note",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              title: z.string().optional().nullable(),
              body: z.string().min(1),
              frontmatter: z.record(z.unknown()).optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: "Note stored",
        content: { "application/json": { schema: NoteUpsertResponseSchema } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ApiErrorBodySchema } },
      },
    },
  });

  app.openapi(upsertRoute, async (c) => {
    const auth = getAuth(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const result = await upsertNote(
      db,
      auth.clientId,
      {
        id,
        title: body.title,
        body: body.body,
        frontmatter: body.frontmatter,
        authorApiKeyId: options?.externalAgentKeyIds ? auth.apiKey.id : undefined,
      },
      env,
    );
    return c.json(result, 200);
  });

  const createLinkRoute = createRoute({
    method: "post",
    path: "/notes/links",
    tags: ["Notes"],
    summary: "Create a directed link between two notes",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              from_id: z.string().uuid(),
              to_id: z.string().uuid(),
              rel: z.string().min(1),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: "Link created",
        content: { "application/json": { schema: NoteLinkSchema } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ApiErrorBodySchema } },
      },
    },
  });

  app.openapi(createLinkRoute, async (c) => {
    const auth = getAuth(c);
    const body = c.req.valid("json");
    try {
      const link = await createNoteLink(
        db,
        auth.clientId,
        body.from_id,
        body.to_id,
        body.rel,
      );
      return c.json(link, 200);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw badRequest(message);
    }
  });

  const listLinksRoute = createRoute({
    method: "get",
    path: "/notes/{id}/links",
    tags: ["Notes"],
    summary: "List outgoing links from a note",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Outgoing links",
        content: {
          "application/json": {
            schema: z.object({ links: z.array(NoteLinkSchema) }),
          },
        },
      },
      404: {
        description: "Not found",
        content: { "application/json": { schema: ApiErrorBodySchema } },
      },
    },
  });

  app.openapi(listLinksRoute, async (c) => {
    const auth = getAuth(c);
    const { id } = c.req.valid("param");
    const note = await getNoteById(db, auth.clientId, id);
    if (!note) throw notFound("Note not found");
    const links = await listNoteLinksFrom(db, auth.clientId, id);
    return c.json({ links }, 200);
  });

  const neighborsRoute = createRoute({
    method: "get",
    path: "/notes/{id}/neighbors",
    tags: ["Notes"],
    summary: "Graph neighbors within depth (BFS)",
    request: {
      params: z.object({ id: z.string().uuid() }),
      query: z.object({
        depth: z.coerce.number().int().min(1).max(4).optional(),
        include_incoming: z
          .enum(["true", "false"])
          .optional()
          .transform((v) => v !== "false"),
      }),
    },
    responses: {
      200: {
        description: "Neighbor notes",
        content: {
          "application/json": {
            schema: z.object({
              root_id: z.string().uuid(),
              neighbors: z.array(
                z.object({
                  id: z.string().uuid(),
                  title: z.string().nullable(),
                  body: z.string(),
                  depth: z.number(),
                  rel: z.string(),
                  direction: z.enum(["out", "in"]),
                }),
              ),
            }),
          },
        },
      },
      404: {
        description: "Not found",
        content: { "application/json": { schema: ApiErrorBodySchema } },
      },
    },
  });

  app.openapi(neighborsRoute, async (c) => {
    const auth = getAuth(c);
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    try {
      const neighbors = await getNoteNeighbors(db, auth.clientId, id, {
        depth: query.depth,
        includeIncoming: query.include_incoming,
        includeBody: true,
      });
      return c.json(
        {
          root_id: id,
          neighbors: neighbors.map((neighbor) => ({
            id: neighbor.id,
            title: neighbor.title,
            body: neighbor.body ?? "",
            depth: neighbor.depth,
            rel: neighbor.rel,
            direction: neighbor.direction,
          })),
        },
        200,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "Note not found") throw notFound(message);
      throw badRequest(message);
    }
  });

  return app;
}
