-- AI credits per plan (src/ai/credits.ts): every AI request's charge (held, then charged or refunded,
-- with what it really cost us), the credits carried over from a day on a plan with rollover, and the
-- Idempotency-Key and answer of a request sent with one, so a retry isn't charged twice; each user's
-- carried-over credits; the credits taken from each day's allowance; and what each handwriting import
-- cost in credits. New tables, and new columns with defaults, so the running server keeps working while
-- this applies. Row-level security like every other table (see 0003): only this server reads them.
-- Safe to run on a database that has some of it already: an earlier copy of this migration (journal
-- time 1796794037907, without credit_ledger_keyed_idx) ran on development databases while it was being
-- written, so every statement here skips what exists.
-- To undo: DROP TABLE "credit_ledger", "credit_balances"; ALTER TABLE "ai_usage" DROP COLUMN "credits";
-- ALTER TABLE "handwriting_imports" DROP COLUMN "credits"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796794221237;
CREATE TABLE IF NOT EXISTS "credit_balances" (
	"user_id" text PRIMARY KEY NOT NULL,
	"rollover" integer DEFAULT 0 NOT NULL,
	"rolled_through" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "credit_ledger" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"day" text NOT NULL,
	"credits" integer NOT NULL,
	"from_rollover" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"action" text,
	"model" text,
	"cost_micro_usd" bigint,
	"request_key" text,
	"request_hash" text,
	"answer" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN IF NOT EXISTS "credits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "handwriting_imports" ADD COLUMN IF NOT EXISTS "credits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_ledger_user_created_idx" ON "credit_ledger" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "credit_ledger_user_key_idx" ON "credit_ledger" USING btree ("user_id","request_key") WHERE "credit_ledger"."request_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_ledger_held_idx" ON "credit_ledger" USING btree ("created_at") WHERE "credit_ledger"."status" = 'held';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "credit_ledger_keyed_idx" ON "credit_ledger" USING btree ("created_at") WHERE "credit_ledger"."request_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "credit_balances" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_ledger" ENABLE ROW LEVEL SECURITY;
