-- Plans (src/plans): every version of each plan's terms, and who has which plan from when until when.
-- New tables only, so the running server keeps working while this applies, and no limit reads them yet.
-- Puts in the launch price list as version 1 of each plan: the same terms as src/plans/catalog.ts
-- (test/plans.test.ts checks both). Row-level security like every other table (see 0003): only this
-- server reads them.
-- To undo: DROP TABLE "subscriptions", "plan_versions"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796757111664;
CREATE TABLE "plan_versions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"plan" text NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"monthly_paise" integer NOT NULL,
	"annual_paise" integer,
	"daily_credits" integer NOT NULL,
	"mcp_writes_per_day" integer,
	"storage_mb" integer NOT NULL,
	"rollover_cap" integer DEFAULT 0 NOT NULL,
	"ads" boolean NOT NULL,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"plan_version_id" bigint NOT NULL,
	"source" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_versions_plan_version_idx" ON "plan_versions" USING btree ("plan","version");--> statement-breakpoint
CREATE INDEX "subscriptions_user_idx" ON "subscriptions" USING btree ("user_id","starts_at");--> statement-breakpoint
ALTER TABLE "plan_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "plan_versions" ("plan", "version", "name", "monthly_paise", "annual_paise", "daily_credits", "mcp_writes_per_day", "storage_mb", "rollover_cap", "ads", "features", "created_by", "note") VALUES
	('free', 1, 'Free', 0, NULL, 3, 10, 100, 0, true, '[]', 'launch', 'Launch price list'),
	('starter', 1, 'Starter', 7900, 49000, 10, 50, 200, 0, false, '[]', 'launch', 'Launch price list'),
	('plus', 1, 'Plus', 15900, 159000, 15, NULL, 300, 0, false, '["learning_paths","memories","advanced_reminders"]', 'launch', 'Launch price list'),
	('pro', 1, 'Pro', 49900, 499000, 100, NULL, 1024, 0, false, '["learning_paths","memories","advanced_reminders","advanced_ai"]', 'launch', 'Launch price list'),
	('pro_max', 1, 'Pro Max', 199900, 1999000, 500, NULL, 10240, 5000, false, '["learning_paths","memories","advanced_reminders","advanced_ai"]', 'launch', 'Launch price list')
ON CONFLICT ("plan", "version") DO NOTHING;