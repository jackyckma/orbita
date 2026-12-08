-- Project charters: source of truth for goal, autonomy, priority, and budget.
-- The JSON portfolio registry stays the collector list.
CREATE TABLE IF NOT EXISTS "project_charters" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "goal" text NOT NULL,
  "constraints" text NOT NULL,
  "autonomy_level" text NOT NULL,
  "priority_tier" integer NOT NULL,
  "budget_eur_month" numeric(12, 2),
  "repos" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text NOT NULL,
  "temp_boost" jsonb,
  "notes" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" text NOT NULL,
  CONSTRAINT "project_charters_kind_check" CHECK ("kind" IN ('product', 'infra', 'assistant', 'experiment', 'content')),
  CONSTRAINT "project_charters_autonomy_check" CHECK ("autonomy_level" IN ('highest', 'high', 'normal', 'align')),
  CONSTRAINT "project_charters_status_check" CHECK ("status" IN ('active', 'paused')),
  CONSTRAINT "project_charters_tier_check" CHECK ("priority_tier" BETWEEN 1 AND 5)
);

CREATE UNIQUE INDEX IF NOT EXISTS "project_charters_client_slug_idx" ON "project_charters" ("client_id", "slug");
CREATE INDEX IF NOT EXISTS "project_charters_client_idx" ON "project_charters" ("client_id", "priority_tier");

CREATE TABLE IF NOT EXISTS "project_charter_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "slug" text NOT NULL,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "changes" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "project_charter_events_slug_idx" ON "project_charter_events" ("client_id", "slug", "created_at");
