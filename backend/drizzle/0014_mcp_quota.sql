-- MCP daily changes (src/mcp/quota.ts): how many changes each user's AI apps made each day (India time),
-- with a flag for a paid plan's unusually busy day, and the answers of changes made with an
-- idempotency_key, so a retry isn't made or counted twice. New tables only, so the running server keeps
-- working while this applies. Row-level security like every other table (see 0003): only this server reads them.
-- To undo: DROP TABLE "mcp_idempotency", "mcp_usage"; and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796791043275;
CREATE TABLE "mcp_idempotency" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"tool" text NOT NULL,
	"args_hash" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_idempotency_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "mcp_usage" (
	"user_id" text NOT NULL,
	"day" text NOT NULL,
	"writes" integer DEFAULT 0 NOT NULL,
	"flagged_at" timestamp with time zone,
	CONSTRAINT "mcp_usage_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
ALTER TABLE "mcp_idempotency" ADD CONSTRAINT "mcp_idempotency_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_usage" ADD CONSTRAINT "mcp_usage_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_idempotency_created_idx" ON "mcp_idempotency" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "mcp_usage_flagged_idx" ON "mcp_usage" USING btree ("flagged_at");--> statement-breakpoint
ALTER TABLE "mcp_idempotency" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mcp_usage" ENABLE ROW LEVEL SECURITY;
