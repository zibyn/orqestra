CREATE TABLE "issue_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type_id" uuid,
	"status_id" uuid,
	"priority" text,
	"field_values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by_kind" text NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_template_name_length" CHECK (char_length("issue_template"."name") between 1 and 60),
	CONSTRAINT "issue_template_priority" CHECK ("issue_template"."priority" is null or "issue_template"."priority" in ('low', 'normal', 'high', 'urgent')),
	CONSTRAINT "issue_template_body_length" CHECK (char_length("issue_template"."body") <= 20000),
	CONSTRAINT "issue_template_field_values_object" CHECK (jsonb_typeof("issue_template"."field_values") = 'object'),
	CONSTRAINT "issue_template_created_by_kind" CHECK ("issue_template"."created_by_kind" in ('user', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "issue_template" ADD CONSTRAINT "issue_template_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_template" ADD CONSTRAINT "issue_template_type_id_issue_type_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."issue_type"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_template" ADD CONSTRAINT "issue_template_status_id_issue_status_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."issue_status"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_template_project_idx" ON "issue_template" USING btree ("project_id","position","created_at");