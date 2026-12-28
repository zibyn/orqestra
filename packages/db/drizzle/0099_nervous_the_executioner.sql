CREATE TABLE "personal_mcp_grant" (
	"user_id" text NOT NULL,
	"mcp_server_id" text NOT NULL,
	"operation" text NOT NULL,
	"definition_digest" text NOT NULL,
	"config_key" text NOT NULL,
	"account_key" text DEFAULT '' NOT NULL,
	"selected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_mcp_grant_user_id_mcp_server_id_operation_pk" PRIMARY KEY("user_id","mcp_server_id","operation")
);
--> statement-breakpoint
ALTER TABLE "personal_mcp_grant" ADD CONSTRAINT "personal_mcp_grant_mcp_server_id_mcp_server_id_fk" FOREIGN KEY ("mcp_server_id") REFERENCES "public"."mcp_server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personal_mcp_grant_server_idx" ON "personal_mcp_grant" USING btree ("mcp_server_id");