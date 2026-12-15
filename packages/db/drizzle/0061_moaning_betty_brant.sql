CREATE TABLE "project_update" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"author_user_id" text NOT NULL,
	"health" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_update_health" CHECK ("project_update"."health" in ('on_track', 'at_risk', 'off_track')),
	CONSTRAINT "project_update_body_length" CHECK (char_length("project_update"."body") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_kind";--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_subject_kind";--> statement-breakpoint
ALTER TABLE "project_update" ADD CONSTRAINT "project_update_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_update_project_idx" ON "project_update" USING btree ("project_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_kind" CHECK ("project_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed',
				'issue_participant_added', 'issue_participant_removed',
				'issue_parent_changed',
				'issue_relation_added', 'issue_relation_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'project_update_posted'
			));--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_subject_kind" CHECK ("project_event"."subject_kind" in ('issue', 'link', 'member', 'project_update'));