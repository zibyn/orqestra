ALTER TABLE "mcp_connection" ADD COLUMN "account_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_connection" ADD COLUMN "config_key" text;--> statement-breakpoint
ALTER TABLE "mcp_pending_authorization" ADD COLUMN "config_key" text;