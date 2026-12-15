ALTER TABLE "project_event" DROP CONSTRAINT "project_event_kind";--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "lead_user_id" text;--> statement-breakpoint
CREATE INDEX "issue_lead_idx" ON "issue" USING btree ("project_id","lead_user_id");--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_kind" CHECK ("project_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed', 'issue_lead_changed',
				'issue_participant_added', 'issue_participant_removed',
				'issue_parent_changed',
				'issue_relation_added', 'issue_relation_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'project_update_posted'
			));