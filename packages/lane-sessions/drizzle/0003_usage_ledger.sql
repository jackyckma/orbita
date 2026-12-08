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
