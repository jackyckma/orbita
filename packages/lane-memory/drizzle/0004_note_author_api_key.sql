-- Author of the latest note write. Null for notes written before this column.
-- Reads add untrusted_author only when this id is bound to an external-agent principal.
ALTER TABLE "notes" ADD COLUMN IF NOT EXISTS "author_api_key_id" text;
