ALTER TABLE "project" ADD COLUMN "issue_counter" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "issue" ADD COLUMN "number" integer;--> statement-breakpoint
UPDATE "issue" SET "number" = numbered.n
FROM (
	SELECT "id", row_number() OVER (PARTITION BY "project_id" ORDER BY "created_at", "id") AS n
	FROM "issue"
) AS numbered
WHERE "issue"."id" = numbered."id";--> statement-breakpoint
ALTER TABLE "issue" ALTER COLUMN "number" SET NOT NULL;--> statement-breakpoint
UPDATE "project" SET "issue_counter" = COALESCE(
	(SELECT MAX("number") FROM "issue" WHERE "issue"."project_id" = "project"."id"), 0
);--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_project_id_number_unique" UNIQUE("project_id","number");
