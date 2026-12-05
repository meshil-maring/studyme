-- Links to notes (src/share): one row per shared note; anyone with the token can read the note.
-- A new table only, so the running server keeps working while this applies.
-- Row-level security like every other table (see 0003): only this server reads it.
-- To undo: DROP TABLE "note_shares";
CREATE TABLE "note_shares" (
	"token" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"note_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "note_shares" ADD CONSTRAINT "note_shares_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "note_shares_user_note_idx" ON "note_shares" USING btree ("user_id","note_id");--> statement-breakpoint
ALTER TABLE "note_shares" ENABLE ROW LEVEL SECURITY;
