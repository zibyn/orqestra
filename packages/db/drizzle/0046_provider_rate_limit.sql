ALTER TABLE "document_parser" ADD COLUMN "requests_per_minute" integer;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD COLUMN "requests_per_minute" integer;--> statement-breakpoint
ALTER TABLE "search_provider" ADD COLUMN "requests_per_minute" integer;