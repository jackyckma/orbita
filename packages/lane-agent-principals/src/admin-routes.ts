import { Hono } from "hono";
import { badRequest, conflict, notFound } from "@orbita/platform";
import { z } from "zod";
import type { AgentPrincipalRepository } from "./repository.js";
import { isAgentScope } from "./scopes.js";
import type { PrincipalKind, PrincipalStatus } from "./types.js";

const kinds = [
  "human",
  "claude",
  "cursor",
  "external-agent",
  "internal-worker",
] as const satisfies readonly PrincipalKind[];

const statuses = ["active", "suspended", "revoked"] as const satisfies readonly PrincipalStatus[];

const scopeSchema = z.string().refine(isAgentScope, "unknown agent scope");

const createBody = z.object({
  client_id: z.string().min(1),
  kind: z.enum(kinds),
  name: z.string().min(1).max(128),
  bound_api_key_id: z.string().min(1),
  scopes: z.array(scopeSchema),
  mandate_ids: z.array(z.string().uuid()).default([]),
  status: z.enum(statuses).optional(),
});

const patchBody = z
  .object({
    client_id: z.string().min(1),
    kind: z.enum(kinds).optional(),
    name: z.string().min(1).max(128).optional(),
    bound_api_key_id: z.string().min(1).optional(),
    scopes: z.array(scopeSchema).optional(),
    mandate_ids: z.array(z.string().uuid()).optional(),
    status: z.enum(statuses).optional(),
  })
  .refine(
    (body) =>
      body.kind !== undefined ||
      body.name !== undefined ||
      body.bound_api_key_id !== undefined ||
      body.scopes !== undefined ||
      body.mandate_ids !== undefined ||
      body.status !== undefined,
    { message: "At least one field to update is required" },
  );

function isBoundKeyConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if ("code" in err && String((err as { code: unknown }).code) === "23505") {
    return true;
  }
  return err instanceof Error && err.message.includes("bound_api_key_id");
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest("Invalid JSON body");
  }
}

/**
 * Admin-only principal CRUD. Mount under `/v1/admin` behind admin auth.
 * Not registered when `ORBITA_AGENT_PRINCIPALS_ENABLED` is off.
 */
export function createAgentPrincipalAdminRoutes(
  repo: AgentPrincipalRepository,
): Hono {
  const app = new Hono();

  app.post("/agent-principals", async (c) => {
    const parsed = createBody.safeParse(await readJson(c));
    if (!parsed.success) {
      throw badRequest(parsed.error.issues[0]?.message ?? "Invalid principal");
    }
    try {
      const row = await repo.createPrincipal(parsed.data);
      return c.json(row, 201);
    } catch (err) {
      if (isBoundKeyConflict(err)) {
        throw conflict("bound_api_key_id is already bound for this client_id");
      }
      throw err;
    }
  });

  app.get("/agent-principals", async (c) => {
    const clientId = c.req.query("client_id");
    if (!clientId) throw badRequest("client_id is required");
    const principals = await repo.listPrincipals(clientId);
    return c.json({ principals });
  });

  app.get("/agent-audit", async (c) => {
    const clientId = c.req.query("client_id");
    if (!clientId) throw badRequest("client_id is required");
    const principalId = c.req.query("principal_id");
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
      throw badRequest("limit must be an integer from 1 to 200");
    }
    const events = await repo.listAudit({
      client_id: clientId,
      principal_id: principalId || undefined,
      limit,
    });
    return c.json({ events });
  });

  app.get("/agent-principals/:id", async (c) => {
    const clientId = c.req.query("client_id");
    if (!clientId) throw badRequest("client_id is required");
    const row = await repo.getPrincipal(clientId, c.req.param("id"));
    if (!row) throw notFound("Principal not found");
    return c.json(row);
  });

  app.patch("/agent-principals/:id", async (c) => {
    const parsed = patchBody.safeParse(await readJson(c));
    if (!parsed.success) {
      throw badRequest(parsed.error.issues[0]?.message ?? "Invalid principal patch");
    }
    const { client_id, ...patch } = parsed.data;
    try {
      const row = await repo.updatePrincipal(client_id, c.req.param("id"), patch);
      if (!row) throw notFound("Principal not found");
      return c.json(row);
    } catch (err) {
      if (isBoundKeyConflict(err)) {
        throw conflict("bound_api_key_id is already bound for this client_id");
      }
      throw err;
    }
  });

  return app;
}
