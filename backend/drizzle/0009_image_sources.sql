-- Where an image an AI app uploaded from a link came from (files.source_url), so notes can show
-- its source under it. One nullable column, so the running server keeps working while this applies.
-- To undo: ALTER TABLE "files" DROP COLUMN "source_url";
ALTER TABLE "files" ADD COLUMN "source_url" text;
