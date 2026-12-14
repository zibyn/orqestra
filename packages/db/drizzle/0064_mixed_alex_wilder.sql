CREATE TABLE "project_view" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" text,
	"config" jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_view_name_length" CHECK (char_length("project_view"."name") between 1 and 60),
	CONSTRAINT "project_view_scope" CHECK ("project_view"."scope" in ('shared', 'personal')),
	CONSTRAINT "project_view_owner" CHECK (("project_view"."scope" = 'personal' and "project_view"."owner_user_id" is not null) or ("project_view"."scope" = 'shared' and "project_view"."owner_user_id" is null)),
	CONSTRAINT "project_view_config_object" CHECK (jsonb_typeof("project_view"."config") = 'object')
);
--> statement-breakpoint
ALTER TABLE "project_view" ADD CONSTRAINT "project_view_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_view_one_default" ON "project_view" USING btree ("project_id","scope",coalesce("owner_user_id", '')) WHERE "project_view"."is_default";--> statement-breakpoint
CREATE INDEX "project_view_project_idx" ON "project_view" USING btree ("project_id","scope","owner_user_id","position");