CREATE TABLE "issue_share" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"submission_id" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"comment_conversation_id" uuid,
	"comment_message_id" bigint,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_share_actor_kind" CHECK ("issue_share"."actor_kind" in ('user', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "issue_share" ADD CONSTRAINT "issue_share_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_share" ADD CONSTRAINT "issue_share_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_share" ADD CONSTRAINT "issue_share_comment_conversation_id_conversation_id_fk" FOREIGN KEY ("comment_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_share" ADD CONSTRAINT "issue_share_comment_message_id_message_id_fk" FOREIGN KEY ("comment_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_share_submission_unique" ON "issue_share" USING btree ("workspace_id","actor_kind","actor_id","submission_id");--> statement-breakpoint
CREATE INDEX "issue_share_issue_idx" ON "issue_share" USING btree ("issue_id","created_at");