CREATE TABLE "issue_relation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"related_issue_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_relation_kind" CHECK ("issue_relation"."kind" in ('blocks', 'related')),
	CONSTRAINT "issue_relation_not_self" CHECK ("issue_relation"."issue_id" <> "issue_relation"."related_issue_id"),
	CONSTRAINT "issue_relation_related_order" CHECK ("issue_relation"."kind" <> 'related' or "issue_relation"."issue_id" < "issue_relation"."related_issue_id"),
	CONSTRAINT "issue_relation_created_by_kind" CHECK ("issue_relation"."created_by_kind" in ('user', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_kind";--> statement-breakpoint
ALTER TABLE "issue_relation" ADD CONSTRAINT "issue_relation_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relation" ADD CONSTRAINT "issue_relation_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relation" ADD CONSTRAINT "issue_relation_related_issue_id_issue_id_fk" FOREIGN KEY ("related_issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_relation_pair_kind_unique" ON "issue_relation" USING btree ("project_id",least("issue_id", "related_issue_id"),greatest("issue_id", "related_issue_id"),"kind");--> statement-breakpoint
CREATE INDEX "issue_relation_issue_idx" ON "issue_relation" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "issue_relation_related_issue_idx" ON "issue_relation" USING btree ("related_issue_id");--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_kind" CHECK ("project_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed',
				'issue_participant_added', 'issue_participant_removed',
				'issue_parent_changed',
				'issue_relation_added', 'issue_relation_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed'
			));