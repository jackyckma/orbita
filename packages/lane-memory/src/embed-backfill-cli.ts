import { loadMemoryEnv } from "./config.js";
import { createMemoryDb } from "./db/client.js";
import {
  loadEmbedBackfillConfig,
  runEmbedBackfillUntilDone,
} from "./embed-backfill.js";

/**
 * One-shot, idempotent backfill of notes whose embedding is NULL.
 * Re-running is safe. Stops when a pass writes nothing (missing key, rate limit, bad dimensions).
 *
 *   DATABASE_URL=... EMBEDDING_PROVIDER=openai_compatible \
 *   EMBEDDING_API_KEY=... EMBEDDING_BASE_URL=... EMBEDDING_MODEL=... \
 *   node packages/lane-memory/dist/embed-backfill-cli.js
 */
const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("error: DATABASE_URL is required");
  process.exit(1);
}

const env = loadMemoryEnv();
const db = createMemoryDb(databaseUrl);
const config = loadEmbedBackfillConfig({
  ...process.env,
  ORBITA_EMBED_BACKFILL: "1",
});

const result = await runEmbedBackfillUntilDone(db, env, {
  info(obj, msg) {
    console.log(JSON.stringify({ msg, ...obj }));
  },
}, config);

console.log(JSON.stringify({ event: "embedding_backfill_done", ...result }));
await db.client.end({ timeout: 5 });
process.exit(result.remaining === 0 ? 0 : 1);
