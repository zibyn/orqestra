ALTER TABLE "issue_relation" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "issue_relation" CASCADE;--> statement-breakpoint
ALTER TABLE "issue" DROP CONSTRAINT "issue_parent_not_self";--> statement-breakpoint
ALTER TABLE "workspace_event" DROP CONSTRAINT "workspace_event_kind";--> statement-breakpoint
DELETE FROM "workspace_event" WHERE "kind" IN ('issue_parent_changed', 'issue_relation_added', 'issue_relation_removed');--> statement-breakpoint
ALTER TABLE "issue" DROP CONSTRAINT "issue_parent_id_issue_id_fk";
--> statement-breakpoint
DROP INDEX "issue_parent_idx";--> statement-breakpoint
ALTER TABLE "issue" DROP COLUMN "parent_id";--> statement-breakpoint
ALTER TABLE "workspace_event" ADD CONSTRAINT "workspace_event_kind" CHECK ("workspace_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed', 'issue_lead_changed',
				'issue_participant_added', 'issue_participant_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'workspace_update_posted', 'workspace_update_edited', 'workspace_update_deleted',
				'agent_config_changed'
			));