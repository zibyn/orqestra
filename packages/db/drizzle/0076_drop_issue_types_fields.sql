ALTER TABLE "issue_type_field" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "issue_field_value" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "field_definition" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "issue_type" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "issue_type_field" CASCADE;--> statement-breakpoint
DROP TABLE "issue_field_value" CASCADE;--> statement-breakpoint
ALTER TABLE "issue" DROP CONSTRAINT "issue_type_id_issue_type_id_fk";--> statement-breakpoint
DROP INDEX "issue_type_idx";--> statement-breakpoint
ALTER TABLE "issue" DROP COLUMN "type_id";--> statement-breakpoint
DROP TABLE "field_definition" CASCADE;--> statement-breakpoint
DROP TABLE "issue_type" CASCADE;
