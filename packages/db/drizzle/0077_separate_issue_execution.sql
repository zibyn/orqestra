DO $$
BEGIN
	EXECUTE 'LOCK TABLE "conversation", "message", "message_mention", "message_reference", "attachment", "inbox", "subagent", "background_call", "timer", "compaction", "attention", "issue", "workspace", "workspace_member", "library_file" IN ACCESS EXCLUSIVE MODE';
	IF EXISTS (
		SELECT 1 FROM conversation root
		WHERE root.issue_id IS NOT NULL AND root.parent_id IS NULL
			AND EXISTS (
				SELECT 1 FROM conversation c
				WHERE c.root_id = root.id
					AND (
						c.status = 'running'
						OR EXISTS (SELECT 1 FROM inbox i WHERE i.conversation_id = c.id)
						OR EXISTS (SELECT 1 FROM subagent s WHERE s.conversation_id = c.id AND s.outcome IN ('queued', 'running'))
						OR EXISTS (SELECT 1 FROM background_call b WHERE b.conversation_id = c.id AND b.status = 'running')
					)
			)
	) THEN
		RAISE EXCEPTION 'Cannot migrate Issue collaboration with active work: stop and drain Runs, pending Inbox work, Subagents and Background Calls first';
	END IF;
	IF EXISTS (
		SELECT 1 FROM conversation root
		WHERE root.issue_id IS NOT NULL AND root.parent_id IS NULL
			AND root.agent_id IS NULL
			AND (
				root.awaiting_reply
				OR root.status = 'failed'
				OR root.failure IS NOT NULL
				OR root.job_id IS NOT NULL
				OR root.stopped_job_id IS NOT NULL
				OR root.opened_job_id IS NOT NULL
				OR EXISTS (SELECT 1 FROM timer t WHERE t.conversation_id = root.id)
			)
	) THEN
		RAISE EXCEPTION 'Cannot migrate Issue collaboration: pending Questions, failures, stopped jobs and Timers must belong to an assigned Agent';
	END IF;
END $$;--> statement-breakpoint
DROP INDEX "conversation_issue_unique";--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "purpose" text DEFAULT 'conversation' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "source_conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "source_message_id" integer;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_source_conversation_id_conversation_id_fk" FOREIGN KEY ("source_conversation_id") REFERENCES "public"."conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_source_message_id_message_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE TEMP TABLE issue_execution_map (
	old_id uuid PRIMARY KEY,
	new_id uuid NOT NULL,
	revoked boolean NOT NULL
);--> statement-breakpoint
INSERT INTO issue_execution_map (old_id, new_id, revoked)
SELECT old.id, gen_random_uuid(),
	NOT (w.state = 'active' AND agent.actor_id IS NOT NULL AND sponsor.actor_id IS NOT NULL)
FROM conversation old
JOIN workspace w ON w.id = old.workspace_id
LEFT JOIN workspace_member agent
	ON agent.workspace_id = old.workspace_id
	AND agent.actor_kind = 'agent'
	AND agent.actor_id = old.agent_id
LEFT JOIN workspace_member sponsor
	ON sponsor.workspace_id = old.workspace_id
	AND sponsor.actor_kind = 'user'
	AND sponsor.actor_id = agent.sponsor_user_id
	AND sponsor.role IN ('owner', 'editor')
WHERE old.issue_id IS NOT NULL AND old.parent_id IS NULL AND old.agent_id IS NOT NULL;--> statement-breakpoint
INSERT INTO conversation (
	id, purpose, user_id, actor_id, workspace_id, issue_id, parent_id, agent_id,
	title, title_edited, status, failure, job_id, stopped_job_id, opened_job_id,
	subagents_since_user, sandbox_id, incognito, unattended, unread, awaiting_reply,
	scheduled_task_id, timer_rings_since_user, created_at, updated_at, revoked_at
)
SELECT m.new_id, 'issue_execution',
	COALESCE(agent.sponsor_user_id, old.user_id), old.actor_id,
	old.workspace_id, old.issue_id, NULL, old.agent_id,
	old.title, old.title_edited, old.status, old.failure, old.job_id, old.stopped_job_id, old.opened_job_id,
	old.subagents_since_user, old.sandbox_id, old.incognito, old.unattended, old.unread, old.awaiting_reply,
	old.scheduled_task_id, old.timer_rings_since_user, old.created_at, old.updated_at,
	CASE WHEN m.revoked THEN now() ELSE NULL END
FROM issue_execution_map m
JOIN conversation old ON old.id = m.old_id
LEFT JOIN workspace_member agent
	ON agent.workspace_id = old.workspace_id
	AND agent.actor_kind = 'agent'
	AND agent.actor_id = old.agent_id;--> statement-breakpoint
UPDATE conversation old
SET purpose = 'issue_comments', agent_id = NULL, status = 'idle', failure = NULL,
	awaiting_reply = false, job_id = NULL, stopped_job_id = NULL, opened_job_id = NULL,
	unattended = false, unread = false, subagents_since_user = 0, timer_rings_since_user = 0,
	sandbox_id = NULL, scheduled_task_id = NULL
WHERE old.issue_id IS NOT NULL AND old.parent_id IS NULL
	AND old.id NOT IN (SELECT new_id FROM issue_execution_map);--> statement-breakpoint
UPDATE conversation c
SET root_id = m.new_id,
	parent_id = CASE WHEN c.parent_id = m.old_id THEN m.new_id ELSE c.parent_id END
FROM issue_execution_map m
WHERE c.root_id = m.old_id AND c.id <> m.old_id;--> statement-breakpoint
CREATE TEMP TABLE message_copy_map (
	exec_id uuid NOT NULL,
	old_conversation_id uuid NOT NULL,
	old_message_id integer NOT NULL,
	new_message_id integer NOT NULL,
	PRIMARY KEY (exec_id, old_message_id)
);--> statement-breakpoint
DO $$
DECLARE
	rec record;
	msg record;
	created_id integer;
BEGIN
	FOR rec IN SELECT m.old_id, m.new_id, m.revoked FROM issue_execution_map m ORDER BY m.old_id LOOP
		FOR msg IN SELECT * FROM message WHERE conversation_id = rec.old_id ORDER BY id LOOP
			INSERT INTO message (
				conversation_id, author_kind, author_id, message, model, thinking_level,
				subagent_id, background_call_id, origin, reply_to_id, created_at
			)
			VALUES (
				rec.new_id, msg.author_kind, msg.author_id, msg.message, msg.model, msg.thinking_level,
				msg.subagent_id, msg.background_call_id, msg.origin,
				(SELECT new_message_id FROM message_copy_map WHERE exec_id = rec.new_id AND old_message_id = msg.reply_to_id),
				msg.created_at
			)
			RETURNING id INTO created_id;
			INSERT INTO message_copy_map (exec_id, old_conversation_id, old_message_id, new_message_id)
			VALUES (rec.new_id, rec.old_id, msg.id, created_id);
		END LOOP;
		INSERT INTO message_mention (message_id, actor_kind, actor_id)
		SELECT cm.new_message_id, mm.actor_kind, mm.actor_id
		FROM message_mention mm
		JOIN message_copy_map cm ON cm.exec_id = rec.new_id AND cm.old_message_id = mm.message_id
		ON CONFLICT DO NOTHING;
		INSERT INTO message_reference (message_id, subject_kind, subject_id, created_at)
		SELECT cm.new_message_id, mr.subject_kind, mr.subject_id, mr.created_at
		FROM message_reference mr
		JOIN message_copy_map cm ON cm.exec_id = rec.new_id AND cm.old_message_id = mr.message_id
		ON CONFLICT DO NOTHING;
		INSERT INTO attachment (conversation_id, file_id, name, message_id, created_at)
		SELECT rec.new_id, a.file_id, a.name, cm.new_message_id, a.created_at
		FROM attachment a
		LEFT JOIN message_copy_map cm ON cm.exec_id = rec.new_id AND cm.old_message_id = a.message_id
		WHERE a.conversation_id = rec.old_id;
		INSERT INTO compaction (conversation_id, summary, first_kept_message_id, tokens_before, created_at)
		SELECT rec.new_id, cp.summary,
			COALESCE((SELECT new_message_id FROM message_copy_map WHERE exec_id = rec.new_id AND old_message_id = cp.first_kept_message_id), cp.first_kept_message_id),
			cp.tokens_before, cp.created_at
		FROM compaction cp WHERE cp.conversation_id = rec.old_id;
		DELETE FROM compaction WHERE conversation_id = rec.old_id;
		UPDATE background_call b
		SET conversation_id = rec.new_id,
			message_id = COALESCE((SELECT new_message_id FROM message_copy_map WHERE exec_id = rec.new_id AND old_message_id = b.message_id), b.message_id)
		WHERE b.conversation_id = rec.old_id;
		IF rec.revoked THEN
			DELETE FROM timer WHERE conversation_id = rec.old_id;
		ELSE
			UPDATE timer t
			SET conversation_id = rec.new_id,
				message_id = COALESCE((SELECT new_message_id FROM message_copy_map WHERE exec_id = rec.new_id AND old_message_id = t.message_id), t.message_id)
			WHERE t.conversation_id = rec.old_id;
		END IF;
		UPDATE attention a
		SET conversation_id = rec.new_id,
			message_id = CASE WHEN a.message_id IS NULL THEN NULL
				ELSE COALESCE((SELECT new_message_id FROM message_copy_map WHERE exec_id = rec.new_id AND old_message_id = a.message_id), a.message_id) END
		WHERE a.conversation_id = rec.old_id AND a.reason IN ('question', 'run_failed');
	END LOOP;
END $$;--> statement-breakpoint
DELETE FROM attachment a
USING message m, conversation c
WHERE a.message_id = m.id
	AND a.conversation_id = c.id
	AND m.author_kind IS NULL
	AND c.purpose = 'issue_comments';--> statement-breakpoint
UPDATE message m
SET source_conversation_id = cm.exec_id, source_message_id = cm.new_message_id
FROM message_copy_map cm, conversation exec
WHERE m.id = cm.old_message_id
	AND m.conversation_id = cm.old_conversation_id
	AND exec.id = cm.exec_id
	AND m.author_kind = 'agent'
	AND m.author_id = exec.agent_id;--> statement-breakpoint
DROP TABLE message_copy_map;--> statement-breakpoint
DROP TABLE issue_execution_map;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_issue_comments_unique" ON "conversation" USING btree ("issue_id") WHERE "conversation"."purpose" = 'issue_comments';--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_issue_execution_active_unique" ON "conversation" USING btree ("issue_id","agent_id") WHERE "conversation"."purpose" = 'issue_execution' and "conversation"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "message_source_unique" ON "message" USING btree ("source_message_id") WHERE "message"."source_message_id" is not null;--> statement-breakpoint
CREATE INDEX "message_source_conversation_idx" ON "message" USING btree ("source_conversation_id") WHERE "message"."source_conversation_id" is not null;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_purpose" CHECK ("conversation"."purpose" in ('conversation', 'issue_comments', 'issue_execution'));--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_issue_purpose" CHECK ((
				("conversation"."purpose" = 'conversation' and ("conversation"."issue_id" is null or "conversation"."parent_id" is not null))
				or ("conversation"."purpose" = 'issue_comments' and "conversation"."issue_id" is not null and "conversation"."parent_id" is null and "conversation"."agent_id" is null and "conversation"."revoked_at" is null)
				or ("conversation"."purpose" = 'issue_execution' and "conversation"."issue_id" is not null and "conversation"."parent_id" is null and "conversation"."agent_id" is not null)
			));--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_issue_execution_revoked" CHECK ("conversation"."revoked_at" is null or "conversation"."purpose" = 'issue_execution');
