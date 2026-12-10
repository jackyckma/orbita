-- List filters on frontmatter (note_list / GET /v1/notes)
CREATE INDEX IF NOT EXISTS "notes_frontmatter_gin_idx" ON "notes" USING GIN ("frontmatter");