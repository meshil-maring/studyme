-- The AI ceiling's alerts to the admins (src/ai/ceiling.ts): one per India month and level (80 or 100, the %
-- of the month's ceiling spent), so a restart or a second server never sends the same alert twice. A new table
-- only, so the running server keeps working while this applies. Row-level security like every other table
-- (see 0003): only this server reads it. Every statement can run again safely.
-- To undo: DROP TABLE "ai_ceiling_alerts"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796881686592;
CREATE TABLE IF NOT EXISTS "ai_ceiling_alerts" (
	"month" text NOT NULL,
	"level" integer NOT NULL,
	"spent_micro_usd" bigint NOT NULL,
	"limit_micro_usd" bigint NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_ceiling_alerts_month_level_pk" PRIMARY KEY("month","level")
);
--> statement-breakpoint
ALTER TABLE "ai_ceiling_alerts" ENABLE ROW LEVEL SECURITY;