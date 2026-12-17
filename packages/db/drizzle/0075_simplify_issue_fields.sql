ALTER TABLE "issue_status" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "issue_template" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "issue_template" CASCADE;--> statement-breakpoint
DROP TABLE "issue_status" CASCADE;--> statement-breakpoint
ALTER TABLE "issue" DROP CONSTRAINT "issue_priority";--> statement-breakpoint
ALTER TABLE "workspace_event" DROP CONSTRAINT "workspace_event_kind";--> statement-breakpoint
DELETE FROM "workspace_event" WHERE "kind" = 'issue_lead_changed';--> statement-breakpoint
DROP INDEX "issue_lead_idx";--> statement-breakpoint
DROP INDEX "issue_workspace_idx";--> statement-breakpoint
ALTER TABLE "issue" DROP COLUMN "lead_user_id";--> statement-breakpoint
ALTER TABLE "issue" DROP COLUMN "status_id";--> statement-breakpoint
ALTER TABLE "issue" DROP COLUMN "priority";--> statement-breakpoint
ALTER TABLE "issue" DROP COLUMN "due_at";--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "status" text DEFAULT 'todo' NOT NULL;--> statement-breakpoint
CREATE INDEX "issue_workspace_idx" ON "issue" USING btree ("workspace_id","status","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_status" CHECK ("issue"."status" in ('todo', 'doing', 'done', 'canceled'));--> statement-breakpoint
ALTER TABLE "workspace_event" ADD CONSTRAINT "workspace_event_kind" CHECK ("workspace_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed',
				'issue_participant_added', 'issue_participant_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'agent_config_changed'
			));
