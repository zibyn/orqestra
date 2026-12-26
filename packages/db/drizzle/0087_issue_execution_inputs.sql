ALTER TABLE "conversation" ADD COLUMN "input_round_id" uuid;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "input_unknowns" jsonb;--> statement-breakpoint
ALTER TABLE "inbox" ADD COLUMN "input_source" jsonb;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "input_source" jsonb;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "input_round_id" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "input_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "input_batch_kind" text;--> statement-breakpoint
CREATE INDEX "message_input_round_idx" ON "message" USING btree ("conversation_id","input_round_id") WHERE "message"."input_source" is not null;