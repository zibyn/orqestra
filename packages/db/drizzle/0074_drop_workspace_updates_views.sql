ALTER TABLE "workspace_update" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_view" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "workspace_update" CASCADE;--> statement-breakpoint
DROP TABLE "workspace_view" CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_event" DROP CONSTRAINT "workspace_event_kind";--> statement-breakpoint
ALTER TABLE "workspace_event" DROP CONSTRAINT "workspace_event_subject_kind";--> statement-breakpoint
DELETE FROM "workspace_event" WHERE "kind" IN ('workspace_update_posted', 'workspace_update_edited', 'workspace_update_deleted') OR "subject_kind" = 'workspace_update';--> statement-breakpoint
ALTER TABLE "workspace_event" ADD CONSTRAINT "workspace_event_kind" CHECK ("workspace_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed', 'issue_lead_changed',
				'issue_participant_added', 'issue_participant_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'agent_config_changed'
			));--> statement-breakpoint
ALTER TABLE "workspace_event" ADD CONSTRAINT "workspace_event_subject_kind" CHECK ("workspace_event"."subject_kind" in ('issue', 'link', 'member'));