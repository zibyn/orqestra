ALTER TABLE "inbox" ADD COLUMN "issue_comment_origin" jsonb;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "issue_comment_origin" jsonb;