ALTER TABLE "thread_read" RENAME TO "conversation_read";--> statement-breakpoint
ALTER TABLE "conversation_read" RENAME CONSTRAINT "thread_read_conversation_id_user_id_pk" TO "conversation_read_conversation_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "conversation_read" RENAME CONSTRAINT "thread_read_conversation_id_conversation_id_fk" TO "conversation_read_conversation_id_conversation_id_fk";--> statement-breakpoint
ALTER TABLE "thread_participant" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "thread_participant" CASCADE;--> statement-breakpoint
ALTER TABLE "attention" DROP CONSTRAINT "attention_reason";--> statement-breakpoint
ALTER TABLE "attention" DROP CONSTRAINT "attention_subject_kind";--> statement-breakpoint
ALTER TABLE "conversation" DROP CONSTRAINT "conversation_visibility";--> statement-breakpoint
ALTER TABLE "link" DROP CONSTRAINT "link_subject_kind";--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_kind";--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_subject_kind";--> statement-breakpoint
ALTER TABLE "conversation" DROP COLUMN "visibility";--> statement-breakpoint
ALTER TABLE "attention" ADD CONSTRAINT "attention_reason" CHECK ("attention"."reason" in ('mention', 'reply', 'assigned', 'question', 'run_failed'));--> statement-breakpoint
ALTER TABLE "attention" ADD CONSTRAINT "attention_subject_kind" CHECK ("attention"."subject_kind" in ('issue', 'message'));--> statement-breakpoint
ALTER TABLE "link" ADD CONSTRAINT "link_subject_kind" CHECK ("link"."subject_kind" in ('issue'));--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_kind" CHECK ("project_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed',
				'issue_participant_added', 'issue_participant_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed'
			));--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_subject_kind" CHECK ("project_event"."subject_kind" in ('issue', 'link', 'member'));
