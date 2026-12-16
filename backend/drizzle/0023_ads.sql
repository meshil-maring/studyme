-- Ads for plans that show them (src/ads): AI credits earned by watching a rewarded ad, and when each
-- student last had a break ad. New tables only, so the running server keeps working while this applies.
-- Row-level security like every other table (see 0003): only this server reads them. Every statement
-- can run again safely.
-- To undo: DROP TABLE "ad_rewards"; DROP TABLE "ad_breaks"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797422774403;
CREATE TABLE IF NOT EXISTS "ad_breaks" (
	"user_id" text PRIMARY KEY NOT NULL,
	"last_break_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ad_rewards" (
	"transaction_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"day" text NOT NULL,
	"credits" integer NOT NULL,
	"ad_unit" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ad_breaks" ADD CONSTRAINT "ad_breaks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ad_rewards" ADD CONSTRAINT "ad_rewards_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ad_rewards_user_day_idx" ON "ad_rewards" USING btree ("user_id","day");
--> statement-breakpoint
ALTER TABLE "ad_breaks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ad_rewards" ENABLE ROW LEVEL SECURITY;
