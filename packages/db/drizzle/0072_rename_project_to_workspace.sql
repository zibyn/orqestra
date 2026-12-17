ALTER TABLE "project" RENAME TO "workspace";--> statement-breakpoint
ALTER TABLE "project_member" RENAME TO "workspace_member";--> statement-breakpoint
ALTER TABLE "project_agent_config" RENAME TO "workspace_agent_config";--> statement-breakpoint
ALTER TABLE "project_event" RENAME TO "workspace_event";--> statement-breakpoint
ALTER TABLE "project_update" RENAME TO "workspace_update";--> statement-breakpoint
ALTER TABLE "project_view" RENAME TO "workspace_view";--> statement-breakpoint
ALTER TABLE "workspace_event" DROP CONSTRAINT "project_event_kind";--> statement-breakpoint
ALTER TABLE "workspace_event" DROP CONSTRAINT "project_event_subject_kind";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "workspace_agent_config" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "workspace_event" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "workspace_update" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "issue" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "conversation" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "library_file" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "usage" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "link" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "attention" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "field_definition" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "issue_relation" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "issue_status" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "issue_template" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "issue_type" RENAME COLUMN "project_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "limits" RENAME COLUMN "max_projects_per_user" TO "max_workspaces_per_user";--> statement-breakpoint
ALTER TABLE "limits" RENAME COLUMN "max_collaborators_per_project" TO "max_collaborators_per_workspace";--> statement-breakpoint
ALTER TABLE "limits" RENAME COLUMN "max_issues_per_project" TO "max_issues_per_workspace";--> statement-breakpoint
UPDATE "workspace_event" SET "kind" = 'workspace_update_posted' WHERE "kind" = 'project_update_posted';--> statement-breakpoint
UPDATE "workspace_event" SET "kind" = 'workspace_update_edited' WHERE "kind" = 'project_update_edited';--> statement-breakpoint
UPDATE "workspace_event" SET "kind" = 'workspace_update_deleted' WHERE "kind" = 'project_update_deleted';--> statement-breakpoint
UPDATE "workspace_event" SET "subject_kind" = 'workspace_update' WHERE "subject_kind" = 'project_update';--> statement-breakpoint
ALTER TABLE "workspace_event" ADD CONSTRAINT "workspace_event_kind" CHECK ("workspace_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed', 'issue_lead_changed',
				'issue_participant_added', 'issue_participant_removed',
				'issue_parent_changed',
				'issue_relation_added', 'issue_relation_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'workspace_update_posted', 'workspace_update_edited', 'workspace_update_deleted',
				'agent_config_changed'
			));--> statement-breakpoint
ALTER TABLE "workspace_event" ADD CONSTRAINT "workspace_event_subject_kind" CHECK ("workspace_event"."subject_kind" in ('issue', 'link', 'member', 'workspace_update'));--> statement-breakpoint
ALTER TABLE "attention" RENAME CONSTRAINT "attention_project_id_project_id_fk" TO "attention_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "conversation" RENAME CONSTRAINT "conversation_issue_needs_project" TO "conversation_issue_needs_workspace";--> statement-breakpoint
ALTER TABLE "conversation" RENAME CONSTRAINT "conversation_project_id_project_id_fk" TO "conversation_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "field_definition" RENAME CONSTRAINT "field_definition_project_id_key_unique" TO "field_definition_workspace_id_key_unique";--> statement-breakpoint
ALTER TABLE "field_definition" RENAME CONSTRAINT "field_definition_project_id_project_id_fk" TO "field_definition_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "issue" RENAME CONSTRAINT "issue_project_id_number_unique" TO "issue_workspace_id_number_unique";--> statement-breakpoint
ALTER TABLE "issue" RENAME CONSTRAINT "issue_project_id_project_id_fk" TO "issue_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "issue_relation" RENAME CONSTRAINT "issue_relation_project_id_project_id_fk" TO "issue_relation_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "issue_status" RENAME CONSTRAINT "issue_status_project_id_name_unique" TO "issue_status_workspace_id_name_unique";--> statement-breakpoint
ALTER TABLE "issue_status" RENAME CONSTRAINT "issue_status_project_id_project_id_fk" TO "issue_status_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "issue_template" RENAME CONSTRAINT "issue_template_project_id_project_id_fk" TO "issue_template_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "issue_type" RENAME CONSTRAINT "issue_type_project_id_name_unique" TO "issue_type_workspace_id_name_unique";--> statement-breakpoint
ALTER TABLE "issue_type" RENAME CONSTRAINT "issue_type_project_id_project_id_fk" TO "issue_type_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "library_file" RENAME CONSTRAINT "library_file_project_id_project_id_fk" TO "library_file_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "link" RENAME CONSTRAINT "link_project_id_project_id_fk" TO "link_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "workspace" RENAME CONSTRAINT "project_brief_length" TO "workspace_brief_length";--> statement-breakpoint
ALTER TABLE "workspace" RENAME CONSTRAINT "project_description_length" TO "workspace_description_length";--> statement-breakpoint
ALTER TABLE "workspace" RENAME CONSTRAINT "project_name_length" TO "workspace_name_length";--> statement-breakpoint
ALTER TABLE "workspace" RENAME CONSTRAINT "project_pkey" TO "workspace_pkey";--> statement-breakpoint
ALTER TABLE "workspace" RENAME CONSTRAINT "project_state" TO "workspace_state";--> statement-breakpoint
ALTER TABLE "workspace_agent_config" RENAME CONSTRAINT "project_agent_config_allowed_skill_ids" TO "workspace_agent_config_allowed_skill_ids";--> statement-breakpoint
ALTER TABLE "workspace_agent_config" RENAME CONSTRAINT "project_agent_config_guidance_length" TO "workspace_agent_config_guidance_length";--> statement-breakpoint
ALTER TABLE "workspace_agent_config" RENAME CONSTRAINT "project_agent_config_project_id_agent_id_pk" TO "workspace_agent_config_workspace_id_agent_id_pk";--> statement-breakpoint
ALTER TABLE "workspace_agent_config" RENAME CONSTRAINT "project_agent_config_project_id_project_id_fk" TO "workspace_agent_config_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "workspace_agent_config" RENAME CONSTRAINT "project_agent_config_run_mode" TO "workspace_agent_config_run_mode";--> statement-breakpoint
ALTER TABLE "workspace_event" RENAME CONSTRAINT "project_event_actor_kind" TO "workspace_event_actor_kind";--> statement-breakpoint
ALTER TABLE "workspace_event" RENAME CONSTRAINT "project_event_pkey" TO "workspace_event_pkey";--> statement-breakpoint
ALTER TABLE "workspace_event" RENAME CONSTRAINT "project_event_project_id_project_id_fk" TO "workspace_event_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_actor_kind" TO "workspace_member_actor_kind";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_agent_sponsor" TO "workspace_member_agent_sponsor";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_owner_is_user" TO "workspace_member_owner_is_user";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_project_id_actor_kind_actor_id_pk" TO "workspace_member_workspace_id_actor_kind_actor_id_pk";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_project_id_project_id_fk" TO "workspace_member_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_role" TO "workspace_member_role";--> statement-breakpoint
ALTER TABLE "workspace_member" RENAME CONSTRAINT "project_member_user_sponsor" TO "workspace_member_user_sponsor";--> statement-breakpoint
ALTER TABLE "workspace_update" RENAME CONSTRAINT "project_update_body_length" TO "workspace_update_body_length";--> statement-breakpoint
ALTER TABLE "workspace_update" RENAME CONSTRAINT "project_update_health" TO "workspace_update_health";--> statement-breakpoint
ALTER TABLE "workspace_update" RENAME CONSTRAINT "project_update_pkey" TO "workspace_update_pkey";--> statement-breakpoint
ALTER TABLE "workspace_update" RENAME CONSTRAINT "project_update_project_id_project_id_fk" TO "workspace_update_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME CONSTRAINT "project_view_config_object" TO "workspace_view_config_object";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME CONSTRAINT "project_view_name_length" TO "workspace_view_name_length";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME CONSTRAINT "project_view_owner" TO "workspace_view_owner";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME CONSTRAINT "project_view_pkey" TO "workspace_view_pkey";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME CONSTRAINT "project_view_project_id_project_id_fk" TO "workspace_view_workspace_id_workspace_id_fk";--> statement-breakpoint
ALTER TABLE "workspace_view" RENAME CONSTRAINT "project_view_scope" TO "workspace_view_scope";--> statement-breakpoint
ALTER INDEX "attention_project_idx" RENAME TO "attention_workspace_idx";--> statement-breakpoint
ALTER INDEX "conversation_project_idx" RENAME TO "conversation_workspace_idx";--> statement-breakpoint
ALTER INDEX "field_definition_project_idx" RENAME TO "field_definition_workspace_idx";--> statement-breakpoint
ALTER INDEX "issue_project_idx" RENAME TO "issue_workspace_idx";--> statement-breakpoint
ALTER INDEX "issue_status_project_idx" RENAME TO "issue_status_workspace_idx";--> statement-breakpoint
ALTER INDEX "issue_template_project_idx" RENAME TO "issue_template_workspace_idx";--> statement-breakpoint
ALTER INDEX "library_file_project_library_idx" RENAME TO "library_file_workspace_library_idx";--> statement-breakpoint
ALTER INDEX "link_project_idx" RENAME TO "link_workspace_idx";--> statement-breakpoint
ALTER INDEX "project_event_project_idx" RENAME TO "workspace_event_workspace_idx";--> statement-breakpoint
ALTER INDEX "project_event_subject_idx" RENAME TO "workspace_event_subject_idx";--> statement-breakpoint
ALTER INDEX "project_member_actor_idx" RENAME TO "workspace_member_actor_idx";--> statement-breakpoint
ALTER INDEX "project_member_one_owner" RENAME TO "workspace_member_one_owner";--> statement-breakpoint
ALTER INDEX "project_update_project_idx" RENAME TO "workspace_update_workspace_idx";--> statement-breakpoint
ALTER INDEX "project_view_one_default" RENAME TO "workspace_view_one_default";--> statement-breakpoint
ALTER INDEX "project_view_project_idx" RENAME TO "workspace_view_workspace_idx";--> statement-breakpoint
ALTER INDEX "usage_project_idx" RENAME TO "usage_workspace_idx";
--> statement-breakpoint
DO $$
DECLARE
	r record;
	new_name text;
BEGIN
	-- PostgreSQL 18 tracks NOT NULL constraints in pg_constraint, with names generated from the old table and column names.
	IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'n') THEN
		FOR r IN
			SELECT n.nspname AS schema_name, c.relname AS table_name, con.conname AS old_name,
			       a.attname AS column_name, con.conrelid, con.oid AS constraint_oid
			FROM pg_constraint con
			JOIN pg_class c ON c.oid = con.conrelid
			JOIN pg_namespace n ON n.oid = c.relnamespace
			JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
			WHERE con.contype = 'n' AND con.conname ILIKE '%project%'
		LOOP
			new_name := r.table_name || '_' || r.column_name || '_not_null';
			IF new_name <> r.old_name AND NOT EXISTS (
				SELECT 1 FROM pg_constraint WHERE conrelid = r.conrelid AND conname = new_name
			) THEN
				EXECUTE format('ALTER TABLE %I.%I RENAME CONSTRAINT %I TO %I',
					r.schema_name, r.table_name, r.old_name, new_name);
			END IF;
		END LOOP;
	END IF;
END $$;
