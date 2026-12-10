-- AI credits (src/ai/usage.ts, src/ai/pricing.ts): each user's daily AI spend in micro-dollars of real
-- AI cost (1 credit = $0.0003 = 300), and what each handwriting import and page cost. New columns with
-- defaults only, so the running server keeps working while this applies; the old tokens columns stay
-- (no longer written) until a later migration drops them.
-- To undo: ALTER TABLE "ai_usage" DROP COLUMN "micro_usd"; ALTER TABLE "handwriting_import_pages" DROP COLUMN "cost_micro_usd"; ALTER TABLE "handwriting_imports" DROP COLUMN "cost_micro_usd";
-- and, for it to run again on the next start, DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796753551446;
ALTER TABLE "ai_usage" ADD COLUMN "micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "handwriting_import_pages" ADD COLUMN "cost_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "handwriting_imports" ADD COLUMN "cost_micro_usd" bigint DEFAULT 0 NOT NULL;
