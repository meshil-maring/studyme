-- Users on one plan (src/members): a main account on a plan for more than one person (Pro, Pro Max) can add
-- users, each with their own notes, flashcards and study history, who share its plan, AI credits and storage.
-- account_members says which main account each added user belongs to; plan_versions.max_users is how many
-- people a plan is for, the main account included; session.parent_session_id ties the session of a user
-- switched to on a device to the main account's sign-in there, so signing that out ends both. A new table and
-- new columns with defaults only, so the running server keeps working while this applies. max_users is a new
-- term, so every version of a plan gets it here: 3 on Pro, 5 on Pro Max, 1 on the rest; a later change is the
-- plan's next version (src/plans/service.ts). Row-level security like every other table (see 0003). Every
-- statement can run again safely.
-- Undo it only while nobody has added a user (SELECT count(*) FROM account_members; says 0): the users' own
-- accounts would stay, with nobody able to reach them.
-- To undo: DROP TABLE "account_members"; ALTER TABLE "session" DROP COLUMN "parent_session_id";
-- ALTER TABLE "plan_versions" DROP COLUMN "max_users"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797442968664;
CREATE TABLE IF NOT EXISTS "account_members" (
	"member_id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_versions" ADD COLUMN IF NOT EXISTS "max_users" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "parent_session_id" text;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "account_members" ADD CONSTRAINT "account_members_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "account_members" ADD CONSTRAINT "account_members_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "session" ADD CONSTRAINT "session_parent_session_id_session_id_fk" FOREIGN KEY ("parent_session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_members_owner_idx" ON "account_members" USING btree ("owner_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_parentSessionId_idx" ON "session" USING btree ("parent_session_id");
--> statement-breakpoint
UPDATE "plan_versions" SET "max_users" = 3 WHERE "plan" = 'pro' AND "max_users" = 1;
--> statement-breakpoint
UPDATE "plan_versions" SET "max_users" = 5 WHERE "plan" = 'pro_max' AND "max_users" = 1;
--> statement-breakpoint
ALTER TABLE "account_members" ENABLE ROW LEVEL SECURITY;
