ALTER TABLE "conversation" DROP CONSTRAINT "conversation_issue_id_issue_id_fk";
--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_issue_unique" ON "conversation" USING btree ("issue_id") WHERE "conversation"."issue_id" is not null and "conversation"."parent_id" is null;