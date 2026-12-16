ALTER TABLE "integration_session" ADD COLUMN "shared" boolean;--> statement-breakpoint
UPDATE "integration_session" SET "shared" = CASE
	WHEN "kind" = 'email' THEN false
	WHEN "kind" = 'wecom' THEN "session_id" LIKE 'group:%'
	WHEN "kind" = 'feishu' THEN "session_id" LIKE 'thread:%' OR "session_id" LIKE 'comment:%'
	WHEN "kind" IN ('github', 'linear') THEN true
	ELSE false
END;--> statement-breakpoint
ALTER TABLE "integration_session" ALTER COLUMN "shared" SET NOT NULL;