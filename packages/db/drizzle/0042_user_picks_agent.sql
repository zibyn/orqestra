ALTER TABLE "integration_installation" DROP CONSTRAINT "integration_installation_default_agent_id_agent_id_fk";
--> statement-breakpoint
ALTER TABLE "integration_account" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "integration_account" ADD CONSTRAINT "integration_account_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- The User picks the Agent now: each linked account keeps the one the Admin had picked for its Integration until its User picks another
UPDATE "integration_account" SET "agent_id" = "integration_installation"."default_agent_id" FROM "integration_installation" WHERE "integration_installation"."kind" = "integration_account"."kind" AND "integration_installation"."default_agent_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_installation" DROP COLUMN "default_agent_id";--> statement-breakpoint
ALTER TABLE "integration_installation" DROP COLUMN "scope_repos";--> statement-breakpoint
ALTER TABLE "integration_installation" DROP COLUMN "open_scopes";
