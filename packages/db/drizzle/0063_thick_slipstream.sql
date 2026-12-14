CREATE TABLE "project_agent_config" (
	"project_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"guidance" text DEFAULT '' NOT NULL,
	"run_mode" text DEFAULT 'ask_sensitive' NOT NULL,
	"allowed_skill_ids" jsonb,
	"updated_by_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_agent_config_project_id_agent_id_pk" PRIMARY KEY("project_id","agent_id"),
	CONSTRAINT "project_agent_config_guidance_length" CHECK (char_length("project_agent_config"."guidance") <= 20000),
	CONSTRAINT "project_agent_config_run_mode" CHECK ("project_agent_config"."run_mode" in ('plan_first', 'ask_sensitive', 'auto_until_review')),
	CONSTRAINT "project_agent_config_allowed_skill_ids" CHECK ("project_agent_config"."allowed_skill_ids" is null or jsonb_typeof("project_agent_config"."allowed_skill_ids") = 'array')
);
--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_kind";--> statement-breakpoint
ALTER TABLE "project_agent_config" ADD CONSTRAINT "project_agent_config_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_kind" CHECK ("project_event"."kind" in (
				'issue_created', 'issue_deleted', 'status_changed', 'issue_lead_changed',
				'issue_participant_added', 'issue_participant_removed',
				'issue_parent_changed',
				'issue_relation_added', 'issue_relation_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed',
				'project_update_posted', 'agent_config_changed'
			));