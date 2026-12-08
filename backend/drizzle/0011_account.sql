-- Account & profile management (src/account): profile photos and privacy choices, profile photo
-- moderation decisions (restricted: no API reads them), single-use emailed links, and the account audit
-- log. New tables only, so the running server keeps working while this applies. Row-level security like
-- every other table (see 0003): only this server reads them.
-- To undo: DROP TABLE "account_audit_log", "account_tokens", "avatar_moderation", "user_profiles";
CREATE TABLE "account_audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"event" text NOT NULL,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"purpose" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "avatar_moderation" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_by" text NOT NULL,
	"image_hash" text NOT NULL,
	"storage_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" text
);
--> statement-breakpoint
CREATE TABLE "user_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"avatar_key" text,
	"avatar_updated_at" timestamp with time zone,
	"pending_avatar_key" text,
	"pending_avatar_at" timestamp with time zone,
	"pending_moderation_id" bigint,
	"sign_in_alerts" boolean DEFAULT false NOT NULL,
	"profile_updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "account_tokens" ADD CONSTRAINT "account_tokens_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_audit_user_idx" ON "account_audit_log" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "account_audit_created_idx" ON "account_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "account_tokens_user_idx" ON "account_tokens" USING btree ("user_id","purpose");--> statement-breakpoint
CREATE INDEX "account_tokens_expires_idx" ON "account_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "avatar_moderation_user_idx" ON "avatar_moderation" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "avatar_moderation_status_idx" ON "avatar_moderation" USING btree ("status","created_at");--> statement-breakpoint
ALTER TABLE "user_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "avatar_moderation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_audit_log" ENABLE ROW LEVEL SECURITY;
