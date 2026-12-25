import { createMiddleware } from "hono/factory";

let dbRestoreMaintenance = false;

/** True while POST /v1/admin/db/import is mutating the database. */
export function isDbRestoreMaintenance(): boolean {
  return dbRestoreMaintenance;
}

export function setDbRestoreMaintenance(active: boolean): void {
  dbRestoreMaintenance = active;
}

/** Acquire the restore lock. Returns false when another import is already running. */
export function tryBeginDbRestoreMaintenance(): boolean {
  if (dbRestoreMaintenance) return false;
  dbRestoreMaintenance = true;
  return true;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Rejects non-read caller traffic with 503 while a database restore is in progress.
 * Mount on `/v1/*` excluding admin and health routes.
 */
export function createMaintenanceWriteBlockMiddleware() {
  return createMiddleware(async (c, next) => {
    if (!dbRestoreMaintenance) {
      await next();
      return;
    }
    if (!WRITE_METHODS.has(c.req.method)) {
      await next();
      return;
    }
    return c.json(
      { error: "Service temporarily unavailable during database maintenance" },
      503,
      { "Retry-After": "120" },
    );
  });
}