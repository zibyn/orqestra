CREATE TABLE "issue_agent_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"handoff_id" uuid NOT NULL,
	"sender_agent_id" text NOT NULL,
	"sender_conversation_id" uuid NOT NULL,
	"recipient_agent_id" text NOT NULL,
	"recipient_conversation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"request_id" uuid,
	"delivery_key" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'delivered' NOT NULL,
	"blocked_reason" text,
	"public_message_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_agent_message_kind" CHECK ("issue_agent_message"."kind" in ('ask', 'reply')),
	CONSTRAINT "issue_agent_message_status" CHECK ("issue_agent_message"."status" in ('delivered', 'blocked')),
	CONSTRAINT "issue_agent_message_reply_request" CHECK (("issue_agent_message"."kind" = 'ask' and "issue_agent_message"."request_id" is null) or ("issue_agent_message"."kind" = 'reply' and "issue_agent_message"."request_id" is not null)),
	CONSTRAINT "issue_agent_message_body_length" CHECK (char_length("issue_agent_message"."body") between 1 and 20000),
	CONSTRAINT "issue_agent_message_blocked_reason" CHECK ("issue_agent_message"."blocked_reason" is null or "issue_agent_message"."blocked_reason" in ('delivery_limit', 'target_stopped', 'target_unavailable'))
);
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "human_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "handoff_id" uuid;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inbox" ADD COLUMN "agent_message_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_handoff" ADD COLUMN "agent_deliveries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_handoff_id_issue_handoff_id_fk" FOREIGN KEY ("handoff_id") REFERENCES "public"."issue_handoff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_sender_conversation_id_conversation_id_fk" FOREIGN KEY ("sender_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_recipient_conversation_id_conversation_id_fk" FOREIGN KEY ("recipient_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_request_id_issue_agent_message_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."issue_agent_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_agent_message" ADD CONSTRAINT "issue_agent_message_public_message_id_message_id_fk" FOREIGN KEY ("public_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_agent_message_delivery_unique" ON "issue_agent_message" USING btree ("sender_conversation_id","delivery_key");--> statement-breakpoint
CREATE INDEX "issue_agent_message_issue_idx" ON "issue_agent_message" USING btree ("issue_id","created_at","id");--> statement-breakpoint
CREATE INDEX "issue_agent_message_handoff_idx" ON "issue_agent_message" USING btree ("handoff_id");--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_handoff_id_issue_handoff_id_fk" FOREIGN KEY ("handoff_id") REFERENCES "public"."issue_handoff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox" ADD CONSTRAINT "inbox_agent_message_id_issue_agent_message_id_fk" FOREIGN KEY ("agent_message_id") REFERENCES "public"."issue_agent_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_human_enabled" CHECK ("conversation"."human_enabled" = false or "conversation"."purpose" = 'issue_execution');--> statement-breakpoint
ALTER TABLE "issue_handoff" ADD CONSTRAINT "issue_handoff_agent_deliveries" CHECK ("issue_handoff"."agent_deliveries" between 0 and 8);--> statement-breakpoint
UPDATE "conversation" SET "human_enabled" = true WHERE "purpose" = 'issue_execution';--> statement-breakpoint
UPDATE "conversation" c SET "handoff_id" = matched.id
FROM (
	SELECT c2.id AS conversation_id, (
		SELECT ih.id FROM "issue_handoff" ih
		WHERE ih.workspace_id = c2.workspace_id AND ih.issue_id = c2.issue_id
			AND ih.result->'executions' @> jsonb_build_array(
				jsonb_build_object('conversationId', c2.id::text, 'agentId', c2.agent_id)
			)
		ORDER BY ih.created_at DESC, ih.id DESC LIMIT 1
	) AS id
	FROM "conversation" c2 WHERE c2.purpose = 'issue_execution'
) matched WHERE c.id = matched.conversation_id AND matched.id IS NOT NULL;--> statement-breakpoint
INSERT INTO "issue_handoff" (
	"workspace_id", "issue_id", "submission_id", "actor_kind", "actor_id",
	"comment_conversation_id", "result"
)
SELECT c.workspace_id, c.issue_id, 'legacy:' || c.id::text, 'user', c.user_id,
	(SELECT shared.id FROM "conversation" shared
		WHERE shared.issue_id = c.issue_id AND shared.workspace_id = c.workspace_id
			AND shared.purpose = 'issue_comments' LIMIT 1),
	jsonb_build_object(
		'issueId', c.issue_id,
		'commentConversationId', coalesce((
			SELECT shared.id::text FROM "conversation" shared
			WHERE shared.issue_id = c.issue_id AND shared.workspace_id = c.workspace_id
				AND shared.purpose = 'issue_comments' LIMIT 1
		), ''),
		'commentId', NULL,
		'executions', jsonb_build_array(
			jsonb_build_object('agentId', c.agent_id, 'conversationId', c.id::text)
		)
	)
FROM "conversation" c
WHERE c.purpose = 'issue_execution' AND c.handoff_id IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "conversation" c SET "handoff_id" = ih.id
FROM "issue_handoff" ih
WHERE c.purpose = 'issue_execution' AND c.handoff_id IS NULL
	AND ih.workspace_id = c.workspace_id
	AND ih.submission_id = 'legacy:' || c.id::text;
