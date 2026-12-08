ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "context_summary" text;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "usage_retained_by_month" jsonb DEFAULT '{}'::jsonb NOT NULL;
