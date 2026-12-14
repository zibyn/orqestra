CREATE TABLE "message_reference" (
	"id" serial PRIMARY KEY NOT NULL,
	"message_id" bigint NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "message_reference_message_id_subject_kind_subject_id_unique" UNIQUE("message_id","subject_kind","subject_id"),
	CONSTRAINT "message_reference_subject_kind" CHECK ("message_reference"."subject_kind" in ('issue', 'file'))
);
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "context_project_id" uuid;--> statement-breakpoint
ALTER TABLE "message_reference" ADD CONSTRAINT "message_reference_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_reference_message_idx" ON "message_reference" USING btree ("message_id");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_context_project_id_project_id_fk" FOREIGN KEY ("context_project_id") REFERENCES "public"."project"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_contextProject_idx" ON "conversation" USING btree ("context_project_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "conversation"."parent_id" is null and "conversation"."scheduled_task_id" is null;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_project_scope" CHECK (not ("conversation"."project_id" is not null and "conversation"."context_project_id" is not null));--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_issue_needs_project" CHECK ("conversation"."issue_id" is null or "conversation"."project_id" is not null);