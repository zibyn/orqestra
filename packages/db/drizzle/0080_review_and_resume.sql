CREATE TABLE "issue_deliverable" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"source_message_id" integer,
	"public_message_id" integer,
	"delivery_key" text NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_deliverable_delivery_key_length" CHECK (char_length("issue_deliverable"."delivery_key") between 1 and 500),
	CONSTRAINT "issue_deliverable_links" CHECK (jsonb_typeof("issue_deliverable"."links") = 'array')
);
--> statement-breakpoint
CREATE TABLE "issue_question" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"source_message_id" integer,
	"public_message_id" integer,
	"question" text NOT NULL,
	"suggestions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"answer_comment_id" integer,
	"answered_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_question_status" CHECK ("issue_question"."status" in ('pending', 'answered', 'withdrawn')),
	CONSTRAINT "issue_question_text_length" CHECK (char_length("issue_question"."question") between 1 and 20000),
	CONSTRAINT "issue_question_suggestions" CHECK (jsonb_typeof("issue_question"."suggestions") = 'array')
);
--> statement-breakpoint
ALTER TABLE "attention" DROP CONSTRAINT "attention_reason";--> statement-breakpoint
ALTER TABLE "issue_deliverable" ADD CONSTRAINT "issue_deliverable_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_deliverable" ADD CONSTRAINT "issue_deliverable_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_deliverable" ADD CONSTRAINT "issue_deliverable_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_deliverable" ADD CONSTRAINT "issue_deliverable_source_message_id_message_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_deliverable" ADD CONSTRAINT "issue_deliverable_public_message_id_message_id_fk" FOREIGN KEY ("public_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question" ADD CONSTRAINT "issue_question_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question" ADD CONSTRAINT "issue_question_issue_id_issue_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question" ADD CONSTRAINT "issue_question_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question" ADD CONSTRAINT "issue_question_source_message_id_message_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question" ADD CONSTRAINT "issue_question_public_message_id_message_id_fk" FOREIGN KEY ("public_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question" ADD CONSTRAINT "issue_question_answer_comment_id_message_id_fk" FOREIGN KEY ("answer_comment_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_deliverable_delivery_unique" ON "issue_deliverable" USING btree ("conversation_id","delivery_key");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_deliverable_source_unique" ON "issue_deliverable" USING btree ("source_message_id") WHERE "issue_deliverable"."source_message_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_deliverable_public_unique" ON "issue_deliverable" USING btree ("public_message_id") WHERE "issue_deliverable"."public_message_id" is not null;--> statement-breakpoint
CREATE INDEX "issue_deliverable_issue_idx" ON "issue_deliverable" USING btree ("issue_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_question_source_unique" ON "issue_question" USING btree ("conversation_id","source_message_id") WHERE "issue_question"."source_message_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_question_pending_unique" ON "issue_question" USING btree ("conversation_id") WHERE "issue_question"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "issue_question_public_unique" ON "issue_question" USING btree ("public_message_id") WHERE "issue_question"."public_message_id" is not null;--> statement-breakpoint
CREATE INDEX "issue_question_issue_idx" ON "issue_question" USING btree ("issue_id","created_at","id");--> statement-breakpoint
ALTER TABLE "attention" ADD CONSTRAINT "attention_reason" CHECK ("attention"."reason" in ('mention', 'reply', 'assigned', 'question', 'delivery', 'run_failed'));--> statement-breakpoint
INSERT INTO "issue_question" (
	"workspace_id", "issue_id", "agent_id", "conversation_id", "source_message_id",
	"public_message_id", "question", "suggestions", "status", "answered_at", "created_at"
)
SELECT
	c.workspace_id, c.issue_id, m.author_id, m.source_conversation_id, m.source_message_id,
	m.id, asked.args->>'question',
	CASE
		WHEN jsonb_typeof(asked.args->'suggestions') = 'array' THEN asked.args->'suggestions'
		ELSE '[]'::jsonb
	END,
	CASE
		WHEN ec.awaiting_reply AND m.source_message_id = (
			SELECT max(later.id) FROM "message" later
			WHERE later.conversation_id = m.source_conversation_id
				AND later.author_kind = 'agent'
				AND later.message->>'role' = 'assistant'
		) THEN 'pending'
		ELSE 'answered'
	END,
	CASE
		WHEN NOT (
			ec.awaiting_reply AND m.source_message_id = (
				SELECT max(later.id) FROM "message" later
				WHERE later.conversation_id = m.source_conversation_id
					AND later.author_kind = 'agent'
					AND later.message->>'role' = 'assistant'
			)
		) THEN m.created_at
	END,
	m.created_at
FROM "message" m
JOIN "conversation" c
	ON c.id = m.conversation_id AND c.purpose = 'issue_comments'
JOIN "conversation" ec
	ON ec.id = m.source_conversation_id AND ec.purpose = 'issue_execution'
CROSS JOIN LATERAL (
	SELECT elem->'arguments' AS args
	FROM jsonb_array_elements(
		CASE
			WHEN jsonb_typeof(m.message->'content') = 'array' THEN m.message->'content'
			ELSE '[]'::jsonb
		END
	) elem
	WHERE elem->>'type' = 'toolCall'
		AND elem->>'name' = 'ask_user'
	LIMIT 1
) asked
WHERE m.author_kind = 'agent'
	AND m.source_conversation_id IS NOT NULL
	AND m.source_message_id IS NOT NULL
	AND asked.args IS NOT NULL
	AND nullif(btrim(asked.args->>'question'), '') IS NOT NULL
ON CONFLICT DO NOTHING;