-- Where each AI request's student is and the currency their plan is priced in (src/ai/log.ts), so AI cost can
-- later be set against revenue by country. The currency is filled from now on ('INR' for every plan); the
-- country stays empty until Google Play billing reports each buyer's country (docs/billing-design.md). Two
-- nullable columns, so the running server keeps working while this applies; older rows keep both empty. Every
-- statement can run again safely.
-- To undo: ALTER TABLE "ai_requests" DROP COLUMN "country", DROP COLUMN "currency"; and, for it to run again
-- on the next start, DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796900786379;
ALTER TABLE "ai_requests" ADD COLUMN IF NOT EXISTS "country" text;--> statement-breakpoint
ALTER TABLE "ai_requests" ADD COLUMN IF NOT EXISTS "currency" text;
