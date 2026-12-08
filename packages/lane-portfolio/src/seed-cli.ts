/**
 * Idempotent personal-jacky charter seed.
 * Relative imports so Node resolves this file's dependencies from this
 * package. A script under the repo scripts/ directory cannot.
 *
 *   DATABASE_URL=... ./scripts/seed-project-charters.sh
 */
import { createPostgresCharterStore } from "./charter/postgres.js";
import { PERSONAL_JACKY_CLIENT_ID, personalJackyCharterSeeds } from "./charter/seeds.js";
import { seedProjectCharters } from "./charter/store.js";
import { createPortfolioDb } from "./db/client.js";

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const db = createPortfolioDb(databaseUrl);
try {
  const result = await seedProjectCharters(createPostgresCharterStore(db), {
    clientId: PERSONAL_JACKY_CLIENT_ID,
    seeds: personalJackyCharterSeeds,
  });
  console.log(
    JSON.stringify({
      client_id: PERSONAL_JACKY_CLIENT_ID,
      inserted: result.inserted,
      unchanged: result.unchanged,
      left_edited: result.left_edited,
    }),
  );
} finally {
  await db.client.end({ timeout: 5 });
}
