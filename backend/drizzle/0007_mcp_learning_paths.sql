-- Learning paths through MCP (ChatGPT, Claude): roadmap drafts awaiting the student's approval, the
-- audit log of what AI apps did, and the student's time zone and language as AI apps learned them.
-- New tables only, so the running server keeps working while this applies.
-- Row-level security like every other table (see 0003): only this server reads them.
-- To undo: DROP TABLE "mcp_user_settings"; DROP TABLE "mcp_path_drafts"; DROP TABLE "mcp_audit_log";
CREATE TABLE "mcp_audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text,
	"tool" text NOT NULL,
	"status" text NOT NULL,
	"detail" jsonb,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_path_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text,
	"draft" jsonb NOT NULL,
	"previewed_at" timestamp with time zone,
	"saved_path_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_user_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"time_zone" text,
	"language" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_audit_log" ADD CONSTRAINT "mcp_audit_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_path_drafts" ADD CONSTRAINT "mcp_path_drafts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_user_settings" ADD CONSTRAINT "mcp_user_settings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_audit_user_created_idx" ON "mcp_audit_log" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_audit_created_idx" ON "mcp_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "mcp_path_drafts_user_idx" ON "mcp_path_drafts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "mcp_path_drafts_expires_idx" ON "mcp_path_drafts" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "mcp_audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mcp_path_drafts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mcp_user_settings" ENABLE ROW LEVEL SECURITY;
