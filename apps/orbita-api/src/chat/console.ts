import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "hono";
import { Hono } from "hono";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const publicDir = join(moduleDir, "..", "..", "public", "chat");

const CACHE_HEADERS = {
  "Cache-Control": "no-cache, no-store, must-revalidate",
  Pragma: "no-cache",
};

function readPublic(name: string): string | null {
  const path = join(publicDir, name);
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf8");
}

function withAssetVersion(html: string, assetVersion: string): string {
  const version = encodeURIComponent(assetVersion);
  return html
    .replace("/chat/chat.css", `/chat/chat.css?v=${version}`)
    .replace("/chat/chat.js", `/chat/chat.js?v=${version}`);
}

export function createChatConsoleRoutes(options?: { assetVersion?: string }): Hono {
  const assetVersion = options?.assetVersion ?? "1";
  const app = new Hono();

  const serve =
    (file: string, contentType: string) =>
    (c: Context): Response => {
      const body = readPublic(file);
      if (!body) return c.text("Orbita Chat assets not found", 404);
      return c.body(body, 200, {
        "Content-Type": contentType,
        ...CACHE_HEADERS,
      });
    };

  app.get("/chat", (c) => {
    const raw = readPublic("index.html");
    if (!raw) return c.text("Orbita Chat assets not found", 404);
    return c.body(withAssetVersion(raw, assetVersion), 200, {
      "Content-Type": "text/html; charset=utf-8",
      ...CACHE_HEADERS,
    });
  });
  app.get("/chat/", (c) => c.redirect("/chat", 302));
  app.get("/chat/chat.css", serve("chat.css", "text/css; charset=utf-8"));
  app.get("/chat/chat.js", serve("chat.js", "application/javascript; charset=utf-8"));
  app.get(
    "/chat/composer-guard.js",
    serve("composer-guard.js", "application/javascript; charset=utf-8"),
  );
  app.get(
    "/chat/sse-parse.js",
    serve("sse-parse.js", "application/javascript; charset=utf-8"),
  );
  return app;
}
