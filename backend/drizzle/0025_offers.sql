-- Offers (src/offers): a plan free for some days, or a Google Play offer that sells a plan for less, shown on
-- Plans to the main accounts each is for (accounts that never bought a plan, those that opened its link or
-- typed its code, a share of accounts, between two dates, while places are left). offers holds what admins
-- made on the admin pages; offer_claims holds each account's use of one: when it opened the link or typed the
-- code, and when it took the offer, with the subscription (source 'offer') or Google Play purchase that gave.
-- New tables only, so the running server keeps working while this applies. Row-level security like every
-- other table (see 0003): only this server reads them. Every statement can run again safely.
-- Undo it only while no offer has been taken (SELECT count(*) FROM offer_claims WHERE taken_at IS NOT NULL;
-- says 0): the plans offers gave stay as subscriptions with source 'offer', which a server without this
-- doesn't know how to show.
-- To undo: DROP TABLE "offer_claims"; DROP TABLE "offers"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797512830827;
CREATE TABLE IF NOT EXISTS "offers" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"details" text,
	"plan" text NOT NULL,
	"gives" text NOT NULL,
	"days" integer,
	"play_base_plan" text,
	"play_offer_id" text,
	"new_buyers_only" boolean DEFAULT false NOT NULL,
	"code" text,
	"places" integer,
	"taken" integer DEFAULT 0 NOT NULL,
	"share_percent" integer DEFAULT 100 NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offers_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "offer_claims" (
	"offer_id" text NOT NULL,
	"user_id" text NOT NULL,
	"unlocked_at" timestamp with time zone,
	"taken_at" timestamp with time zone,
	"subscription_id" text,
	"purchase_token" text,
	CONSTRAINT "offer_claims_offer_id_user_id_pk" PRIMARY KEY("offer_id","user_id")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "offer_claims" ADD CONSTRAINT "offer_claims_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "offer_claims" ADD CONSTRAINT "offer_claims_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "offer_claims" ADD CONSTRAINT "offer_claims_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "offer_claims" ADD CONSTRAINT "offer_claims_purchase_token_play_purchases_purchase_token_fk" FOREIGN KEY ("purchase_token") REFERENCES "public"."play_purchases"("purchase_token") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_claims_user_idx" ON "offer_claims" USING btree ("user_id");
--> statement-breakpoint
ALTER TABLE "offers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "offer_claims" ENABLE ROW LEVEL SECURITY;
