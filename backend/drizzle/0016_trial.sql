-- Free trials (src/plans/trial.ts): one per account, ever (a unique index on trial subscriptions,
-- ended and revoked ones included), and the reminder emails sent as a trial ends. A new table and a
-- new index, so the running server keeps working while this applies. Row-level security like every
-- other table (see 0003): only this server reads it.
-- No trials are added here: the server gives one to every user who never had one each time it starts
-- and every hour (so existing users get theirs on launch day), and to each new user at sign-up.
-- To undo: DROP TABLE "subscription_emails"; DROP INDEX "subscriptions_one_trial_idx"; and, for it to
-- run again on the next start, DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796798388197;
CREATE TABLE "subscription_emails" (
	"subscription_id" text NOT NULL,
	"kind" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	CONSTRAINT "subscription_emails_subscription_id_kind_pk" PRIMARY KEY("subscription_id","kind")
);
--> statement-breakpoint
ALTER TABLE "subscription_emails" ADD CONSTRAINT "subscription_emails_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_one_trial_idx" ON "subscriptions" USING btree ("user_id") WHERE "subscriptions"."source" = 'trial';--> statement-breakpoint
ALTER TABLE "subscription_emails" ENABLE ROW LEVEL SECURITY;
