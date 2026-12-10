CREATE TABLE "library_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"size" integer NOT NULL,
	"key" text NOT NULL,
	"kind" text GENERATED ALWAYS AS (CASE
					WHEN lower("name") ~ '\.(png|jpe?g|gif|webp|avif|bmp|tiff?)$' THEN 'image'
					WHEN lower("name") ~ '\.pdf$' THEN 'pdf'
					WHEN lower("name") ~ '\.(docx?|xlsx?|pptx?|odt|ods|odp)$' THEN 'office'
					WHEN lower("name") ~ '\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$' THEN 'archive'
					WHEN lower("name") ~ '\.(txt|md|markdown|csv|tsv|json|ya?ml|toml|ini|log|xml|html?|css|js|ts|tsx|jsx|py|go|rs|java|c|cc|cpp|h|sh|sql)$' THEN 'text'
					ELSE 'other'
				END) STORED,
	"origin" text NOT NULL,
	"scope" text NOT NULL,
	"source_conversation_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "library_file_key_unique" UNIQUE("key"),
	CONSTRAINT "library_file_origin" CHECK ("library_file"."origin" in ('upload', 'agent')),
	CONSTRAINT "library_file_scope" CHECK ("library_file"."scope" in ('pending', 'library', 'conversation'))
);
--> statement-breakpoint
-- nullable until the backfill below fills it
ALTER TABLE "attachment" ADD COLUMN "file_id" uuid;--> statement-breakpoint
-- library_file.key is unique: refuse to backfill when old keys are not
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM attachment GROUP BY key HAVING count(*) > 1) THEN
		RAISE EXCEPTION 'attachment.key has duplicates; cannot backfill library_file.key';
	END IF;
END $$;--> statement-breakpoint
-- one File per Attachment, its object left where it is; scope by the top-level Conversation's incognito
WITH made AS (
	INSERT INTO library_file (id, user_id, name, size, key, origin, scope, source_conversation_id, created_at)
	SELECT gen_random_uuid(), c.user_id, a.name, a.size, a.key,
		CASE WHEN a.message_id IS NULL OR m.message->>'role' = 'user' THEN 'upload' ELSE 'agent' END,
		CASE WHEN a.sent = false THEN 'pending' WHEN coalesce(r.incognito, c.incognito) THEN 'conversation' ELSE 'library' END,
		a.conversation_id, a.created_at
	FROM attachment a
	JOIN conversation c ON c.id = a.conversation_id
	LEFT JOIN conversation r ON r.id = c.root_id
	LEFT JOIN message m ON m.id = a.message_id
	RETURNING id, key
)
UPDATE attachment a SET file_id = made.id FROM made WHERE made.key = a.key;--> statement-breakpoint
ALTER TABLE "attachment" ALTER COLUMN "file_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "library_file" ADD CONSTRAINT "library_file_source_conversation_id_conversation_id_fk" FOREIGN KEY ("source_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_file_id_library_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."library_file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_file_user_library_idx" ON "library_file" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "library_file"."scope" = 'library';--> statement-breakpoint
CREATE INDEX "library_file_user_kind_idx" ON "library_file" USING btree ("user_id","kind","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "library_file"."scope" = 'library';--> statement-breakpoint
CREATE INDEX "library_file_name_trgm_idx" ON "library_file" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "library_file_source_idx" ON "library_file" USING btree ("source_conversation_id") WHERE "library_file"."scope" in ('pending', 'conversation');--> statement-breakpoint
CREATE INDEX "library_file_scope_created_idx" ON "library_file" USING btree ("scope","created_at");--> statement-breakpoint
CREATE INDEX "attachment_fileId_idx" ON "attachment" USING btree ("file_id");--> statement-breakpoint
ALTER TABLE "attachment" DROP COLUMN "size";--> statement-breakpoint
ALTER TABLE "attachment" DROP COLUMN "key";--> statement-breakpoint
ALTER TABLE "attachment" DROP COLUMN "sent";
