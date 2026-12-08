/**
 * Idempotent project-charter seed for client personal-jacky.
 * Inserts missing rows and does not overwrite later edits.
 *
 *   DATABASE_URL=... pnpm --filter @orbita/api exec tsx ../../scripts/seed-project-charters.ts
 */
import {
  PERSONAL_JACKY_CLIENT_ID,
  createPortfolioDb,
  createPostgresCharterStore,
  personalJackyCharterSeeds,
  seedProjectCharters,
} from "@orbita/portfolio";

const databaseUrl = process.env.DATABASE_URL;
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
