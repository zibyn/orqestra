ALTER TABLE "conversation_read" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "conversation_read" CASCADE;--> statement-breakpoint
ALTER TABLE "conversation" DROP CONSTRAINT "conversation_project_scope";--> statement-breakpoint
ALTER TABLE "conversation" DROP CONSTRAINT "conversation_context_project_id_project_id_fk";
--> statement-breakpoint
DROP INDEX "conversation_contextProject_idx";--> statement-breakpoint
ALTER TABLE "conversation" DROP COLUMN "context_project_id";