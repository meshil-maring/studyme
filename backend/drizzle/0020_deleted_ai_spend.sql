-- What deleted accounts' AI requests cost us, per India day, with nothing about the accounts (forgetRequests in
-- src/ai/log.ts): when an account is deleted its ai_requests rows go, and their cost is added here first, so the AI
-- ceiling's spend for the month and the admin overview's days still count what the provider billed. A new table
-- only, so the running server keeps working while this applies. Row-level security like every other table (see
-- 0003): only this server reads it. Every statement can run again safely.
-- To undo: DROP TABLE "deleted_ai_spend"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796966772725;
CREATE TABLE IF NOT EXISTS "deleted_ai_spend" (
	"day" text PRIMARY KEY NOT NULL,
	"micro_usd" bigint DEFAULT 0 NOT NULL,
	"failed_micro_usd" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deleted_ai_spend" ENABLE ROW LEVEL SECURITY;
