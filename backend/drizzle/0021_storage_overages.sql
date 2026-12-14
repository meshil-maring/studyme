-- Accounts on Free whose paid plan ended while their files take up more than Free's storage: since when, when
-- their oldest extra files are deleted, and which warning emails went out (src/files/retention.ts). A new table
-- only, so the running server keeps working while this applies, and it is empty until a paid plan has ended.
-- Row-level security like every other table (see 0003): only this server reads it. Every statement can run
-- again safely.
-- To undo: DROP TABLE "storage_overages"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797231670231;
CREATE TABLE IF NOT EXISTS "storage_overages" (
	"user_id" text PRIMARY KEY NOT NULL,
	"over_since" timestamp with time zone NOT NULL,
	"delete_after" timestamp with time zone NOT NULL,
	"warnings" integer DEFAULT 0 NOT NULL,
	"warned_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "storage_overages" ADD CONSTRAINT "storage_overages_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
ALTER TABLE "storage_overages" ENABLE ROW LEVEL SECURITY;
