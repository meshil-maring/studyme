-- Plans bought through Google Play (src/billing/play.ts): each purchase as Google last described it, and the
-- subscription it gives. A new table only, so the running server keeps working while this applies, and it
-- stays empty while BILLING_PLAY is off. Row-level security like every other table (see 0003): only this
-- server reads it. Every statement can run again safely.
-- Undo it only before anyone has bought a plan: this is the record of who paid.
-- To undo: DROP TABLE "play_purchases"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797232065896;
CREATE TABLE IF NOT EXISTS "play_purchases" (
	"purchase_token" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"product_id" text NOT NULL,
	"base_plan_id" text,
	"state" text NOT NULL,
	"expires_at" timestamp with time zone,
	"auto_renewing" boolean NOT NULL,
	"order_id" text,
	"linked_purchase_token" text,
	"subscription_id" text,
	"test_purchase" boolean DEFAULT false NOT NULL,
	"region_code" text,
	"currency" text,
	"acknowledged_at" timestamp with time zone,
	"checked_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "play_purchases" ADD CONSTRAINT "play_purchases_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "play_purchases" ADD CONSTRAINT "play_purchases_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "play_purchases_user_idx" ON "play_purchases" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "play_purchases_checked_idx" ON "play_purchases" USING btree ("checked_at");
--> statement-breakpoint
ALTER TABLE "play_purchases" ENABLE ROW LEVEL SECURITY;
