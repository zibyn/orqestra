ALTER TABLE "message" ADD COLUMN "reply_to_id" integer;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_reply_to_id_message_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_replyToId_idx" ON "message" USING btree ("reply_to_id");