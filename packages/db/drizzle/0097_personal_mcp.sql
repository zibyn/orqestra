ALTER TABLE "mcp_server" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "credential" text;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "discovery" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "mcp_server_owner_idx" ON "mcp_server" USING btree ("owner_id");--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_personal_only" CHECK ("mcp_server"."owner_id" is null or ("mcp_server"."git_host" is null and "mcp_server"."git_username" is null and "mcp_server"."token_env" is null and "mcp_server"."headers" = '[]'::jsonb and "mcp_server"."oauth_client_id" is null and "mcp_server"."oauth_client_secret" is null and "mcp_server"."authorization" is null and "mcp_server"."token_header" is null and "mcp_server"."integration_kind" is null));