-- Themes, study music and background sounds (README.md "Plans", "Feature locks"): three plan features, from
-- Starter up. Study music and background sounds are the app's study sounds (mobile src/lib/focus-sounds.ts),
-- which Free no longer plays; themes for notes and flashcards are for later, and nothing checks them yet. They
-- are new terms, so every version of Starter, Plus, Pro and Pro Max gets them here, and a subscription on an
-- older version has them too; a later change is the plan's next version (src/plans/service.ts). Only rows of
-- plan_versions change, and a server from before leaves features it doesn't know out, so it keeps working
-- while this applies. Every statement can run again safely.
-- To undo: UPDATE "plan_versions" SET "features" = "features" - 'themes' - 'study_music' - 'background_sounds';
-- and, for it to run again on the next start,
-- DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797604711057;
UPDATE "plan_versions" SET "features" = "features" || '["themes"]'::jsonb
WHERE "plan" IN ('starter', 'plus', 'pro', 'pro_max') AND NOT "features" @> '["themes"]'::jsonb;
--> statement-breakpoint
UPDATE "plan_versions" SET "features" = "features" || '["study_music"]'::jsonb
WHERE "plan" IN ('starter', 'plus', 'pro', 'pro_max') AND NOT "features" @> '["study_music"]'::jsonb;
--> statement-breakpoint
UPDATE "plan_versions" SET "features" = "features" || '["background_sounds"]'::jsonb
WHERE "plan" IN ('starter', 'plus', 'pro', 'pro_max') AND NOT "features" @> '["background_sounds"]'::jsonb;
