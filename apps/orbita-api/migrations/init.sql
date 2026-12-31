-- Orbita schema bootstrap (idempotent)
CREATE TABLE IF NOT EXISTS "api_keys" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL,
  "allowed_client_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "expires_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);

CREATE TABLE IF NOT EXISTS "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "agent_profile_id" text NOT NULL,
  "profile_snapshot" jsonb NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "token_count_estimate" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ended_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id" uuid NOT NULL REFERENCES "sessions"("id") ON DELETE CASCADE,
  "sequence" integer NOT NULL,
  "role" text NOT NULL,
  "input" jsonb,
  "output" jsonb,
  "execution_meta" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "messages_session_sequence_idx" ON "messages" ("session_id", "sequence");

CREATE TABLE IF NOT EXISTS "client_memories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "key" text NOT NULL,
  "content" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "client_memories_client_idx" ON "client_memories" ("client_id");

CREATE TABLE IF NOT EXISTS "trajectory_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id" uuid NOT NULL,
  "client_id" text NOT NULL,
  "event_type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "trajectory_session_idx" ON "trajectory_events" ("session_id", "created_at");

CREATE TABLE IF NOT EXISTS "session_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id" uuid NOT NULL,
  "client_id" text NOT NULL,
  "every_seconds" integer NOT NULL,
  "task" jsonb NOT NULL,
  "output_routing" jsonb NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "last_run_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "credentials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "name" text NOT NULL,
  "secret_ciphertext" text NOT NULL,
  "scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "credentials_client_name_unique" UNIQUE("client_id", "name")
);

CREATE INDEX IF NOT EXISTS "credentials_client_idx" ON "credentials" ("client_id");

ALTER TABLE "credentials" ADD COLUMN IF NOT EXISTS "rotated_at" timestamp with time zone;
ALTER TABLE "credentials" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;

-- W6: context compression + pgvector memory
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "context_summary" text;

CREATE TABLE IF NOT EXISTS "usage_ledger" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "month" text NOT NULL,
  "eur" double precision NOT NULL,
  "tokens" integer NOT NULL,
  "model" text NOT NULL,
  "source" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "usage_ledger_client_month_idx" ON "usage_ledger" ("client_id", "month");

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "client_memories" ADD COLUMN IF NOT EXISTS "embedding" vector(1024);

CREATE UNIQUE INDEX IF NOT EXISTS "client_memories_client_key_unique"
  ON "client_memories" ("client_id", "key");

-- W7: scheduler cron + rate limiting
ALTER TABLE "session_jobs" ALTER COLUMN "every_seconds" DROP NOT NULL;
ALTER TABLE "session_jobs" ADD COLUMN IF NOT EXISTS "cron" text;
ALTER TABLE "session_jobs" ADD COLUMN IF NOT EXISTS "next_run_at" timestamp with time zone;

ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "rate_limit_per_minute" integer;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "label" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "purpose" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "suspended_at" timestamp with time zone;

CREATE TABLE IF NOT EXISTS "rate_limit_counters" (
  "key_id" uuid NOT NULL,
  "window_start" timestamp with time zone NOT NULL,
  "count" integer DEFAULT 0 NOT NULL,
  PRIMARY KEY ("key_id", "window_start")
);

-- W11: admin-editable deployment settings
CREATE TABLE IF NOT EXISTS "deployment_settings" (
  "key" text PRIMARY KEY NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- W12: admin device authorization flow
CREATE TABLE IF NOT EXISTS "device_auth_requests" (
  "device_code" text PRIMARY KEY NOT NULL,
  "user_code" text NOT NULL UNIQUE,
  "status" text DEFAULT 'pending' NOT NULL,
  "session_token" text,
  "expires_at" timestamp with time zone NOT NULL,
  "approved_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

-- W27: Harness (Loop Engineering infrastructure)
CREATE TABLE IF NOT EXISTS "harnesses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "name" text NOT NULL,
  "template_id" text NOT NULL,
  "template_version" text DEFAULT '1' NOT NULL,
  "config_version" text DEFAULT '1' NOT NULL,
  "config" jsonb NOT NULL,
  "session_id" uuid NOT NULL,
  "cron" text,
  "timezone" text DEFAULT 'UTC' NOT NULL,
  "next_run_at" timestamp with time zone,
  "last_run_at" timestamp with time zone,
  "session_memory_key" text,
  "feedback_memory_key" text,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "harnesses_client_idx" ON "harnesses" ("client_id", "enabled");

CREATE TABLE IF NOT EXISTS "harness_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "harness_id" uuid NOT NULL,
  "client_id" text NOT NULL,
  "session_id" uuid NOT NULL,
  "status" text NOT NULL,
  "trigger" text NOT NULL,
  "cron_fingerprint" text,
  "error" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);

CREATE UNIQUE INDEX IF NOT EXISTS "harness_runs_idempotency_idx"
  ON "harness_runs" ("harness_id", "cron_fingerprint");

-- W32: memory graph — notes + links (Postgres + pgvector)
CREATE TABLE IF NOT EXISTS "notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "title" text,
  "body" text NOT NULL,
  "frontmatter" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "embedding" vector(1024),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "notes_client_idx" ON "notes" ("client_id", "updated_at" DESC);

CREATE INDEX IF NOT EXISTS "notes_frontmatter_gin_idx" ON "notes" USING GIN ("frontmatter");

-- E-34 / T-0151: note_search at ~100k rows (vector cosine + keyword ILIKE)
CREATE INDEX IF NOT EXISTS "notes_embedding_hnsw_idx"
  ON "notes" USING hnsw ("embedding" vector_cosine_ops);

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "notes_title_trgm_gin_idx"
  ON "notes" USING gin ("title" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "notes_body_trgm_gin_idx"
  ON "notes" USING gin ("body" gin_trgm_ops);

ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "author_api_key_id" text;

CREATE TABLE IF NOT EXISTS "note_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "from_id" uuid NOT NULL REFERENCES "notes"("id") ON DELETE CASCADE,
  "to_id" uuid NOT NULL REFERENCES "notes"("id") ON DELETE CASCADE,
  "rel" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "note_links_unique" UNIQUE ("client_id", "from_id", "to_id", "rel")
);

CREATE INDEX IF NOT EXISTS "note_links_from_idx" ON "note_links" ("client_id", "from_id");
CREATE INDEX IF NOT EXISTS "note_links_to_idx" ON "note_links" ("client_id", "to_id");

-- PA1.5: MCP OAuth for Claude Custom Connector
CREATE TABLE IF NOT EXISTS "oauth_clients" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "client_name" text,
  "redirect_uris" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "grant_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "response_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "token_endpoint_auth_method" text DEFAULT 'none' NOT NULL,
  "client_secret_hash" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "oauth_clients_client_id_unique" UNIQUE("client_id")
);

CREATE TABLE IF NOT EXISTS "oauth_authorization_codes" (
  "code" text PRIMARY KEY NOT NULL,
  "oauth_client_id" text NOT NULL,
  "redirect_uri" text NOT NULL,
  "orbita_client_id" text NOT NULL,
  "scope" text NOT NULL,
  "code_challenge" text NOT NULL,
  "code_challenge_method" text DEFAULT 'S256' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "oauth_refresh_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "token_hash" text NOT NULL,
  "oauth_client_id" text NOT NULL,
  "orbita_client_id" text NOT NULL,
  "scope" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "oauth_refresh_tokens_token_hash_unique" UNIQUE("token_hash")
);

ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "api_key_id" text;
ALTER TABLE "oauth_refresh_tokens" ADD COLUMN IF NOT EXISTS "api_key_id" text;

-- Project charters: source of truth for goal, autonomy, priority, and budget.
-- The JSON portfolio registry stays the collector list.
-- Mirrored from packages/lane-portfolio/drizzle/0001_project_charters.sql (docker-entrypoint 010_).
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

CREATE TABLE IF NOT EXISTS "executor_capabilities" (
  "client_id" text NOT NULL,
  "executor_id" text NOT NULL,
  "record" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("client_id", "executor_id")
);

CREATE TABLE IF NOT EXISTS "executor_capability_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" text NOT NULL,
  "executor_id" text NOT NULL,
  "before" jsonb NOT NULL,
  "after" jsonb NOT NULL,
  "actor" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "executor_capability_revisions_lookup_idx"
  ON "executor_capability_revisions" ("client_id", "executor_id", "created_at" DESC);
