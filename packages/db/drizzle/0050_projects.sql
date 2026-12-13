CREATE TABLE "project" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"brief" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"sandbox_id" text,
	"volume_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_state" CHECK ("project"."state" in ('active', 'archived', 'deleting')),
	CONSTRAINT "project_name_length" CHECK (char_length("project"."name") between 1 and 100),
	CONSTRAINT "project_description_length" CHECK (char_length("project"."description") <= 500),
	CONSTRAINT "project_brief_length" CHECK (char_length("project"."brief") <= 20000)
);
--> statement-breakpoint
CREATE TABLE "project_collaborator" (
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_collaborator_project_id_user_id_pk" PRIMARY KEY("project_id","user_id"),
	CONSTRAINT "project_collaborator_role" CHECK ("project_collaborator"."role" in ('owner', 'editor', 'viewer'))
);
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "library_file" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "limits" ADD COLUMN "max_projects_per_user" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "limits" ADD COLUMN "max_collaborators_per_project" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "project_collaborator" ADD CONSTRAINT "project_collaborator_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_collaborator_one_owner" ON "project_collaborator" USING btree ("project_id") WHERE "project_collaborator"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "project_collaborator_user_idx" ON "project_collaborator" USING btree ("user_id","project_id");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_file" ADD CONSTRAINT "library_file_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_project_idx" ON "conversation" USING btree ("project_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "conversation"."parent_id" is null and "conversation"."scheduled_task_id" is null;--> statement-breakpoint
CREATE INDEX "library_file_project_library_idx" ON "library_file" USING btree ("project_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "library_file"."scope" = 'library';--> statement-breakpoint
CREATE INDEX "usage_project_idx" ON "usage" USING btree ("project_id","created_at");