CREATE TABLE "issue_invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"submission_id" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_invitation_actor_kind" CHECK ("issue_invitation"."actor_kind" in ('user', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "issue_invitation" ADD CONSTRAINT "issue_invitation_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_invitation" ADD CONSTRAINT "issue_invitation_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_invitation" ADD CONSTRAINT "issue_invitation_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_invitation_submission_unique" ON "issue_invitation" USING btree ("workspace_id","actor_kind","actor_id","submission_id");--> statement-breakpoint
CREATE INDEX "issue_invitation_issue_idx" ON "issue_invitation" USING btree ("issue_id","created_at");