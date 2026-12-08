-- Importing handwritten pages (photos and PDFs) as notes (src/handwriting): the imports, their
-- files and the pages read from them. New tables only, so the running server keeps working while this
-- applies. Row-level security like every other table (see 0003): only this server reads them.
-- To undo: DROP TABLE "handwriting_import_pages", "handwriting_import_files", "handwriting_imports";
CREATE TABLE "handwriting_import_files" (
	"import_id" text NOT NULL,
	"id" text NOT NULL,
	"user_id" text NOT NULL,
	"file_key" text,
	"name" text NOT NULL,
	"kind" text,
	"mime_type" text NOT NULL,
	"size" bigint DEFAULT 0 NOT NULL,
	"width" integer,
	"height" integer,
	"page_count" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handwriting_import_files_import_id_id_pk" PRIMARY KEY("import_id","id")
);
--> statement-breakpoint
CREATE TABLE "handwriting_import_pages" (
	"import_id" text NOT NULL,
	"position" integer NOT NULL,
	"file_id" text NOT NULL,
	"pdf_page" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"reading" jsonb,
	"organized" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handwriting_import_pages_import_id_position_pk" PRIMARY KEY("import_id","position")
);
--> statement-breakpoint
CREATE TABLE "handwriting_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"stage" text,
	"mode" text DEFAULT 'structured' NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"folder_id" text,
	"page_count" integer DEFAULT 0 NOT NULL,
	"pages_done" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"error" text,
	"error_code" text,
	"tokens_used" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"heartbeat_at" timestamp with time zone,
	"note_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "handwriting_import_files" ADD CONSTRAINT "handwriting_import_files_import_id_handwriting_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."handwriting_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handwriting_import_files" ADD CONSTRAINT "handwriting_import_files_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handwriting_import_files" ADD CONSTRAINT "handwriting_import_files_file_key_files_key_fk" FOREIGN KEY ("file_key") REFERENCES "public"."files"("key") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handwriting_import_pages" ADD CONSTRAINT "handwriting_import_pages_import_id_handwriting_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."handwriting_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handwriting_import_pages" ADD CONSTRAINT "handwriting_import_pages_import_id_file_id_handwriting_import_files_import_id_id_fk" FOREIGN KEY ("import_id","file_id") REFERENCES "public"."handwriting_import_files"("import_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handwriting_imports" ADD CONSTRAINT "handwriting_imports_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "handwriting_import_files_user_file_idx" ON "handwriting_import_files" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "handwriting_imports_user_idx" ON "handwriting_imports" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "handwriting_imports_status_idx" ON "handwriting_imports" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "handwriting_imports_expires_idx" ON "handwriting_imports" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "handwriting_imports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "handwriting_import_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "handwriting_import_pages" ENABLE ROW LEVEL SECURITY;
