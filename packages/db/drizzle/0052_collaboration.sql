ALTER TABLE "project_collaborator" RENAME TO "project_member";--> statement-breakpoint
ALTER TABLE "project_member" RENAME COLUMN "user_id" TO "actor_id";--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "actor_kind" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "sponsor_user_id" text;--> statement-breakpoint
ALTER TABLE "project_member" ALTER COLUMN "actor_kind" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "project_member" DROP CONSTRAINT "project_collaborator_project_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_project_id_actor_kind_actor_id_pk" PRIMARY KEY("project_id","actor_kind","actor_id");--> statement-breakpoint
ALTER TABLE "project_member" DROP CONSTRAINT "project_collaborator_project_id_project_id_fk";--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_member" DROP CONSTRAINT "project_collaborator_role";--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_actor_kind" CHECK ("project_member"."actor_kind" in ('user', 'agent'));--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_role" CHECK ("project_member"."role" in ('owner', 'editor', 'viewer'));--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_owner_is_user" CHECK ("project_member"."role" <> 'owner' or "project_member"."actor_kind" = 'user');--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_agent_sponsor" CHECK ("project_member"."actor_kind" <> 'agent' or "project_member"."sponsor_user_id" is not null);--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_user_sponsor" CHECK ("project_member"."actor_kind" <> 'user' or "project_member"."sponsor_user_id" is null);--> statement-breakpoint
DROP INDEX "project_collaborator_one_owner";--> statement-breakpoint
DROP INDEX "project_collaborator_user_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "project_member_one_owner" ON "project_member" USING btree ("project_id") WHERE "project_member"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "project_member_actor_idx" ON "project_member" USING btree ("actor_kind","actor_id","project_id");
--> statement-breakpoint
CREATE TABLE "field_definition" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_definition_project_id_key_unique" UNIQUE("project_id","key"),
	CONSTRAINT "field_definition_type" CHECK ("field_definition"."type" in ('text', 'number', 'select', 'multi_select', 'date', 'person', 'url', 'checkbox')),
	CONSTRAINT "field_definition_key_length" CHECK (char_length("field_definition"."key") between 1 and 40),
	CONSTRAINT "field_definition_name_length" CHECK (char_length("field_definition"."name") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "issue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"status_id" uuid NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" text NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_created_by_kind" CHECK ("issue"."created_by_kind" in ('user', 'agent')),
	CONSTRAINT "issue_priority" CHECK ("issue"."priority" in ('low', 'normal', 'high', 'urgent')),
	CONSTRAINT "issue_title_length" CHECK (char_length("issue"."title") between 1 and 200),
	CONSTRAINT "issue_body_length" CHECK (char_length("issue"."body") <= 20000)
);
--> statement-breakpoint
CREATE TABLE "issue_field_value" (
	"issue_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "issue_field_value_issue_id_field_id_pk" PRIMARY KEY("issue_id","field_id")
);
--> statement-breakpoint
CREATE TABLE "issue_participant" (
	"issue_id" uuid NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"added_by_kind" text NOT NULL,
	"added_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_participant_issue_id_actor_kind_actor_id_pk" PRIMARY KEY("issue_id","actor_kind","actor_id"),
	CONSTRAINT "issue_participant_actor_kind" CHECK ("issue_participant"."actor_kind" in ('user', 'agent')),
	CONSTRAINT "issue_participant_added_by_kind" CHECK ("issue_participant"."added_by_kind" in ('user', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "issue_status" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_status_project_id_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "issue_status_type" CHECK ("issue_status"."type" in ('todo', 'active', 'done', 'canceled')),
	CONSTRAINT "issue_status_name_length" CHECK (char_length("issue_status"."name") between 1 and 50)
);
--> statement-breakpoint
CREATE TABLE "issue_type" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"color" text,
	"position" integer NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_type_project_id_name_unique" UNIQUE("project_id","name"),
	CONSTRAINT "issue_type_name_length" CHECK (char_length("issue_type"."name") between 1 and 50)
);
--> statement-breakpoint
CREATE TABLE "issue_type_field" (
	"issue_type_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "issue_type_field_issue_type_id_field_id_pk" PRIMARY KEY("issue_type_id","field_id")
);
--> statement-breakpoint
ALTER TABLE "field_definition" ADD CONSTRAINT "field_definition_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_type_id_issue_type_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."issue_type"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_status_id_issue_status_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."issue_status"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_field_value" ADD CONSTRAINT "issue_field_value_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_field_value" ADD CONSTRAINT "issue_field_value_field_id_field_definition_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."field_definition"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_participant" ADD CONSTRAINT "issue_participant_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_status" ADD CONSTRAINT "issue_status_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_type" ADD CONSTRAINT "issue_type_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_type_field" ADD CONSTRAINT "issue_type_field_issue_type_id_issue_type_id_fk" FOREIGN KEY ("issue_type_id") REFERENCES "public"."issue_type"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_type_field" ADD CONSTRAINT "issue_type_field_field_id_field_definition_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."field_definition"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "field_definition_project_idx" ON "field_definition" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "issue_project_idx" ON "issue" USING btree ("project_id","status_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "issue_type_idx" ON "issue" USING btree ("project_id","type_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "issue_creator_idx" ON "issue" USING btree ("created_by_kind","created_by_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "issue_participant_actor_idx" ON "issue_participant" USING btree ("actor_kind","actor_id","issue_id");--> statement-breakpoint
CREATE INDEX "issue_status_project_idx" ON "issue_status" USING btree ("project_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_type_one_default" ON "issue_type" USING btree ("project_id") WHERE "issue_type"."is_default";
--> statement-breakpoint
INSERT INTO "issue_status" ("project_id", "name", "type", "position")
SELECT "id", "name", "type", "position" FROM (
  SELECT "id", 'Todo' AS "name", 'todo' AS "type", 0 AS "position" FROM "project"
  UNION ALL SELECT "id", 'Doing', 'active', 1 FROM "project"
  UNION ALL SELECT "id", 'Done', 'done', 2 FROM "project"
) AS "default_status";--> statement-breakpoint
INSERT INTO "issue_type" ("project_id", "name", "position", "is_default")
SELECT "id", "name", "position", "is_default" FROM (
  SELECT "id", 'Task' AS "name", 0 AS "position", true AS "is_default" FROM "project"
  UNION ALL SELECT "id", 'Bug', 1, false FROM "project"
  UNION ALL SELECT "id", 'Feature', 2, false FROM "project"
) AS "default_type";
--> statement-breakpoint
CREATE TABLE "message_mention" (
	"message_id" bigint NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	CONSTRAINT "message_mention_message_id_actor_kind_actor_id_pk" PRIMARY KEY("message_id","actor_kind","actor_id"),
	CONSTRAINT "message_mention_actor_kind" CHECK ("message_mention"."actor_kind" in ('user', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "thread_participant" (
	"conversation_id" uuid NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"added_by_kind" text NOT NULL,
	"added_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_participant_conversation_id_actor_kind_actor_id_pk" PRIMARY KEY("conversation_id","actor_kind","actor_id"),
	CONSTRAINT "thread_participant_actor_kind" CHECK ("thread_participant"."actor_kind" in ('user', 'agent')),
	CONSTRAINT "thread_participant_added_by_kind" CHECK ("thread_participant"."added_by_kind" in ('user', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "thread_read" (
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"last_read_message_id" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_read_conversation_id_user_id_pk" PRIMARY KEY("conversation_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "visibility" text DEFAULT 'project' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "author_kind" text;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "author_id" text;--> statement-breakpoint
ALTER TABLE "message_mention" ADD CONSTRAINT "message_mention_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_participant" ADD CONSTRAINT "thread_participant_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_read" ADD CONSTRAINT "thread_read_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_mention_actor_idx" ON "message_mention" USING btree ("actor_kind","actor_id","message_id");--> statement-breakpoint
CREATE INDEX "thread_participant_actor_idx" ON "thread_participant" USING btree ("actor_kind","actor_id","conversation_id");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_issue_idx" ON "conversation" USING btree ("issue_id","created_at" DESC NULLS LAST) WHERE "conversation"."issue_id" is not null;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_visibility" CHECK ("conversation"."visibility" in ('project', 'private'));
--> statement-breakpoint
CREATE TABLE "attention" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"project_id" uuid,
	"reason" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"conversation_id" uuid,
	"message_id" bigint,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attention_reason" CHECK ("attention"."reason" in ('mention', 'reply', 'assigned', 'question', 'run_failed', 'thread_invite')),
	CONSTRAINT "attention_subject_kind" CHECK ("attention"."subject_kind" in ('thread', 'issue', 'message')),
	CONSTRAINT "attention_actor_kind" CHECK ("attention"."actor_kind" in ('user', 'agent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"kind" text DEFAULT 'url' NOT NULL,
	"url" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_subject_kind" CHECK ("link"."subject_kind" in ('thread', 'issue')),
	CONSTRAINT "link_kind" CHECK ("link"."kind" in ('url', 'pull_request', 'document')),
	CONSTRAINT "link_url_not_empty" CHECK ("link"."url" <> ''),
	CONSTRAINT "link_created_by_kind" CHECK ("link"."created_by_kind" in ('user', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "project_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"kind" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_event_actor_kind" CHECK ("project_event"."actor_kind" in ('user', 'agent', 'system')),
	CONSTRAINT "project_event_kind" CHECK ("project_event"."kind" in (
				'thread_created', 'thread_updated', 'thread_linked', 'thread_unlinked', 'thread_deleted',
				'thread_participant_added', 'thread_participant_removed',
				'issue_created', 'issue_deleted', 'status_changed',
				'issue_participant_added', 'issue_participant_removed',
				'link_added', 'link_removed',
				'run_started', 'run_ended',
				'member_added', 'member_removed', 'member_role_changed'
			)),
	CONSTRAINT "project_event_subject_kind" CHECK ("project_event"."subject_kind" in ('thread', 'issue', 'link', 'member'))
);
--> statement-breakpoint
ALTER TABLE "limits" ADD COLUMN "max_issues_per_project" integer DEFAULT 500 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage" ADD COLUMN "issue_id" uuid;--> statement-breakpoint
ALTER TABLE "attention" ADD CONSTRAINT "attention_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attention" ADD CONSTRAINT "attention_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attention" ADD CONSTRAINT "attention_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link" ADD CONSTRAINT "link_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attention_user_idx" ON "attention" USING btree ("user_id","read_at","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "attention_project_idx" ON "attention" USING btree ("project_id","user_id","read_at");--> statement-breakpoint
CREATE INDEX "attention_subject_idx" ON "attention" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "link_subject_idx" ON "link" USING btree ("subject_kind","subject_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "link_project_idx" ON "link" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "project_event_project_idx" ON "project_event" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "project_event_subject_idx" ON "project_event" USING btree ("subject_kind","subject_id","created_at");
