-- Stable OAuth connection identity: the API key presented on the consent page.
-- Nullable so grants issued before this column keep resolving as the "oauth" placeholder.
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "api_key_id" text;
ALTER TABLE "oauth_refresh_tokens" ADD COLUMN IF NOT EXISTS "api_key_id" text;
