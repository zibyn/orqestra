ALTER TABLE "issue" DROP CONSTRAINT "issue_status";--> statement-breakpoint
CREATE TEMP TABLE issue_open_closed_map (
	issue_id uuid PRIMARY KEY,
	legacy_status text NOT NULL,
	new_status text NOT NULL,
	reason text
);--> statement-breakpoint
INSERT INTO issue_open_closed_map (issue_id, legacy_status, new_status, reason)
SELECT i.id, i.status,
	CASE
		WHEN i.status IN ('todo', 'doing') THEN 'open'
		WHEN EXISTS (
			SELECT 1 FROM issue_question q
			WHERE q.issue_id = i.id AND q.status = 'pending'
		) OR EXISTS (
			SELECT 1 FROM conversation root
			WHERE root.issue_id = i.id AND root.parent_id IS NULL
				AND root.purpose = 'issue_execution' AND root.revoked_at IS NULL
				AND (
					root.status = 'running'
					OR root.awaiting_reply
					OR EXISTS (
						SELECT 1 FROM conversation c
						WHERE (c.root_id = root.id OR c.id = root.id)
							AND (
								c.status = 'running'
								OR EXISTS (SELECT 1 FROM inbox ib WHERE ib.conversation_id = c.id)
								OR EXISTS (SELECT 1 FROM subagent s WHERE s.conversation_id = c.id AND s.outcome IN ('queued', 'running'))
								OR EXISTS (SELECT 1 FROM background_call b WHERE b.conversation_id = c.id AND b.status = 'running')
								OR EXISTS (SELECT 1 FROM timer t WHERE t.conversation_id = c.id)
							)
					)
				)
		) THEN 'open'
		ELSE 'closed'
	END,
	CASE
		WHEN i.status IN ('done', 'canceled') AND (
			EXISTS (
				SELECT 1 FROM issue_question q
				WHERE q.issue_id = i.id AND q.status = 'pending'
			) OR EXISTS (
				SELECT 1 FROM conversation root
				WHERE root.issue_id = i.id AND root.parent_id IS NULL
					AND root.purpose = 'issue_execution' AND root.revoked_at IS NULL
					AND (
						root.status = 'running'
						OR root.awaiting_reply
						OR EXISTS (
							SELECT 1 FROM conversation c
							WHERE (c.root_id = root.id OR c.id = root.id)
								AND (
									c.status = 'running'
									OR EXISTS (SELECT 1 FROM inbox ib WHERE ib.conversation_id = c.id)
									OR EXISTS (SELECT 1 FROM subagent s WHERE s.conversation_id = c.id AND s.outcome IN ('queued', 'running'))
									OR EXISTS (SELECT 1 FROM background_call b WHERE b.conversation_id = c.id AND b.status = 'running')
									OR EXISTS (SELECT 1 FROM timer t WHERE t.conversation_id = c.id)
								)
						)
					)
			)
		) THEN 'legacy_active_work'
	END
FROM issue i;--> statement-breakpoint
INSERT INTO workspace_event (
	workspace_id, actor_kind, actor_id, kind, subject_kind, subject_id, payload, created_at
)
SELECT i.workspace_id, 'system', 'migration', 'status_changed', 'issue', i.id::text,
	jsonb_strip_nulls(jsonb_build_object('from', m.legacy_status, 'to', m.new_status, 'reason', m.reason)),
	clock_timestamp()
FROM issue i
JOIN issue_open_closed_map m ON m.issue_id = i.id;--> statement-breakpoint
UPDATE issue i
SET status = m.new_status
FROM issue_open_closed_map m
WHERE m.issue_id = i.id;--> statement-breakpoint
ALTER TABLE "issue" ALTER COLUMN "status" SET DEFAULT 'open';--> statement-breakpoint
ALTER TABLE "issue" ADD CONSTRAINT "issue_status" CHECK ("issue"."status" in ('open', 'closed'));--> statement-breakpoint
DROP TABLE issue_open_closed_map;
