ALTER TABLE "mcp_server" ADD COLUMN "integration_kind" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_integration_kind_unique" UNIQUE("integration_kind");