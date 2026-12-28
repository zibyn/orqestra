CREATE TABLE "personal_mcp_approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"run_id" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"mcp_server_id" text NOT NULL,
	"server_name" text NOT NULL,
	"target" text NOT NULL,
	"operation" text NOT NULL,
	"operation_title" text DEFAULT '' NOT NULL,
	"definition_digest" text NOT NULL,
	"config_key" text NOT NULL,
	"account_key" text DEFAULT '' NOT NULL,
	"arguments" jsonb NOT NULL,
	"arguments_digest" text NOT NULL,
	"approvable" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"close_reason" text,
	"result_ok" boolean,
	"result_summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_mcp_approval_status" CHECK ("personal_mcp_approval"."status" in ('pending', 'approved', 'dispatching', 'done', 'failed', 'unknown', 'denied', 'expired', 'cancelled')),
	CONSTRAINT "personal_mcp_approval_arguments" CHECK (jsonb_typeof("personal_mcp_approval"."arguments") = 'object'),
	CONSTRAINT "personal_mcp_approval_ids" CHECK (char_length("personal_mcp_approval"."run_id") > 0 and char_length("personal_mcp_approval"."tool_call_id") > 0)
);
--> statement-breakpoint
ALTER TABLE "personal_mcp_approval" ADD CONSTRAINT "personal_mcp_approval_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_mcp_approval_call_unique" ON "personal_mcp_approval" USING btree ("conversation_id","run_id","tool_call_id");--> statement-breakpoint
CREATE INDEX "personal_mcp_approval_conversation_idx" ON "personal_mcp_approval" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "personal_mcp_approval_owner_server_idx" ON "personal_mcp_approval" USING btree ("user_id","mcp_server_id");--> statement-breakpoint
CREATE INDEX "personal_mcp_approval_expiry_idx" ON "personal_mcp_approval" USING btree ("status","expires_at");