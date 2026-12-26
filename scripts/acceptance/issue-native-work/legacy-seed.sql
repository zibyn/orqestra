begin;

insert into "user" (id, name, email, last_active_at) values
  ('owner', '林青', 'linqing@example.test', '2026-12-01T00:00:00Z'),
  ('editor', '编辑甲', 'editor@example.test', '2026-12-01T00:00:00Z'),
  ('viewer', '旁观者', 'viewer@example.test', '2026-12-01T00:00:00Z');

insert into agent (id, definition, created_at) values
  ('analyst', '{"name":"小析","description":"核对数据","instructions":"","pickable":true,"default":false,"skills":[]}'::jsonb, '2026-11-01T00:00:00Z'),
  ('researcher', '{"name":"小研","description":"复核方案","instructions":"","pickable":true,"default":false,"skills":[]}'::jsonb, '2026-11-01T00:00:00Z');

insert into workspace (id, name, description, brief, state, issue_counter, created_at, updated_at) values
  ('10000000-0000-4000-8000-000000000024', 'Legacy Pricing', '旧版升级样本', '保留历史账单；仅后续导出调整。', 'active', 7, '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z');

insert into workspace_member (workspace_id, actor_kind, actor_id, role, sponsor_user_id, created_at) values
  ('10000000-0000-4000-8000-000000000024', 'user', 'owner', 'owner', null, '2026-11-01T00:00:00Z'),
  ('10000000-0000-4000-8000-000000000024', 'user', 'editor', 'editor', null, '2026-11-01T00:01:00Z'),
  ('10000000-0000-4000-8000-000000000024', 'user', 'viewer', 'viewer', null, '2026-11-01T00:02:00Z'),
  ('10000000-0000-4000-8000-000000000024', 'agent', 'analyst', 'editor', 'owner', '2026-11-01T00:03:00Z'),
  ('10000000-0000-4000-8000-000000000024', 'agent', 'researcher', 'editor', 'owner', '2026-11-01T00:04:00Z');

insert into issue (id, workspace_id, number, title, body, body_version, status, created_by_kind, created_by_id, created_at, updated_at) values
  ('20000000-0000-4000-8000-000000000022', '10000000-0000-4000-8000-000000000024', 22, '仅保存人的草稿', '草稿：等林青确认后导出。', 2, 'open', 'user', 'editor', '2026-11-10T00:00:00Z', '2026-11-10T00:10:00Z'),
  ('20000000-0000-4000-8000-000000000023', '10000000-0000-4000-8000-000000000024', 23, '空表导出', '导出空表时保留表头。', 1, 'open', 'user', 'editor', '2026-11-11T00:00:00Z', '2026-11-11T00:10:00Z'),
  ('20000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000024', 24, '席位差额 120 vs 128', '页面 120 席，CSV 有 128 行，保留表头。', 3, 'open', 'user', 'editor', '2026-11-12T00:00:00Z', '2026-11-20T00:00:00Z'),
  ('20000000-0000-4000-8000-000000000025', '10000000-0000-4000-8000-000000000024', 25, '历史执行失败', '导出空表任务曾失败。', 1, 'open', 'user', 'owner', '2026-11-13T00:00:00Z', '2026-11-13T00:20:00Z'),
  ('20000000-0000-4000-8000-000000000026', '10000000-0000-4000-8000-000000000024', 26, '等待回答的历史问题', '需确认历史账单是否重算。', 1, 'open', 'user', 'owner', '2026-11-14T00:00:00Z', '2026-11-14T00:20:00Z'),
  ('20000000-0000-4000-8000-000000000027', '10000000-0000-4000-8000-000000000024', 27, '已关闭的旧问题', '历史已关闭。', 1, 'closed', 'user', 'editor', '2026-11-15T00:00:00Z', '2026-11-16T00:00:00Z');

insert into issue_participant (issue_id, actor_kind, actor_id, added_by_kind, added_by_id, created_at) values
  ('20000000-0000-4000-8000-000000000024', 'user', 'owner', 'user', 'editor', '2026-11-12T00:01:00Z'),
  ('20000000-0000-4000-8000-000000000024', 'user', 'editor', 'user', 'editor', '2026-11-12T00:01:00Z'),
  ('20000000-0000-4000-8000-000000000024', 'agent', 'analyst', 'user', 'owner', '2026-11-12T00:02:00Z'),
  ('20000000-0000-4000-8000-000000000024', 'agent', 'researcher', 'user', 'owner', '2026-11-12T00:03:00Z');

-- shared comment roots and execution roots (handoff linked after the handoff rows exist)
insert into conversation (id, purpose, user_id, actor_id, workspace_id, issue_id, agent_id, status, failure, awaiting_reply, human_enabled, created_at, updated_at) values
  ('30000000-0000-4000-8000-000000000124', 'issue_comments', 'owner', null, '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000024', null, 'idle', null, false, false, '2026-11-12T00:00:30Z', '2026-11-20T00:00:00Z'),
  ('30000000-0000-4000-8000-000000000125', 'issue_comments', 'owner', null, '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000025', null, 'idle', null, false, false, '2026-11-13T00:00:30Z', '2026-11-13T00:20:00Z'),
  ('30000000-0000-4000-8000-000000000126', 'issue_comments', 'owner', null, '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000026', null, 'idle', null, false, false, '2026-11-14T00:00:30Z', '2026-11-14T00:20:00Z'),
  ('30000000-0000-4000-8000-000000000224', 'issue_execution', 'owner', 'owner', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000024', 'analyst', 'idle', null, false, true, '2026-11-12T00:02:00Z', '2026-11-12T00:10:00Z'),
  ('30000000-0000-4000-8000-000000000324', 'issue_execution', 'owner', 'owner', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000024', 'researcher', 'idle', null, false, true, '2026-11-12T00:02:00Z', '2026-11-12T00:20:00Z'),
  ('30000000-0000-4000-8000-000000000225', 'issue_execution', 'owner', 'owner', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000025', 'analyst', 'failed', 'error', false, true, '2026-11-13T00:02:00Z', '2026-11-13T00:02:30Z'),
  ('30000000-0000-4000-8000-000000000226', 'issue_execution', 'owner', 'owner', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000026', 'analyst', 'idle', null, true, true, '2026-11-14T00:02:00Z', '2026-11-14T00:05:00Z');

-- execution messages first (public comments point back at them)
insert into message (id, conversation_id, author_kind, author_id, message, model, thinking_level, created_at) values
  (301, '30000000-0000-4000-8000-000000000224', 'agent', 'analyst', '{"role":"assistant","content":[{"type":"text","text":"方案二可行，历史账单不重算，示例导出稍后给出。"}],"stopReason":"stop","timestamp":1794442020000}'::jsonb, 'faux/faux-1', 'off', '2026-11-12T00:06:30Z'),
  (302, '30000000-0000-4000-8000-000000000324', 'agent', 'researcher', '{"role":"assistant","content":[{"type":"text","text":"交付示例导出，120 行，保留表头，尚未合并。"}],"stopReason":"stop","timestamp":1794442200000}'::jsonb, 'faux/faux-1', 'off', '2026-11-12T00:19:30Z'),
  (303, '30000000-0000-4000-8000-000000000224', 'agent', 'analyst', '{"role":"assistant","content":[{"type":"text","text":"LEGACY-EXEC-MARKER-DO-NOT-REPLAY"}],"stopReason":"stop","timestamp":1794442100000}'::jsonb, 'faux/faux-1', 'off', '2026-11-12T00:09:00Z'),
  (350, '30000000-0000-4000-8000-000000000225', 'user', 'owner', '{"role":"user","content":"导出空表。","timestamp":1794528120000}'::jsonb, 'faux/faux-1', 'off', '2026-11-13T00:02:00Z'),
  (360, '30000000-0000-4000-8000-000000000226', 'agent', 'analyst', '{"role":"assistant","content":[{"type":"text","text":"我需要确认历史账单是否重算。"},{"type":"toolCall","id":"call-ask-legacy","name":"ask_user","arguments":{"question":"历史问题：是否重算历史账单？","suggestions":["重算","不重算"]}}],"stopReason":"toolUse","timestamp":1794614520000}'::jsonb, 'faux/faux-1', 'off', '2026-11-14T00:02:00Z');

-- public comments (shared comment roots)
insert into message (id, conversation_id, author_kind, author_id, message, model, thinking_level, reply_to_id, source_conversation_id, source_message_id, created_at) values
  (100, '30000000-0000-4000-8000-000000000124', 'user', 'owner', '{"role":"user","content":"请核对 #24 的 CSV 与页面席位差异，先给方案。","timestamp":1794441660000}'::jsonb, 'faux/faux-1', 'off', null, null, null, '2026-11-12T00:01:00Z'),
  (101, '30000000-0000-4000-8000-000000000124', 'user', 'editor', '{"role":"user","content":"方案一：按页面 120 席重算全部历史账单。","timestamp":1794441720000}'::jsonb, 'faux/faux-1', 'off', null, null, null, '2026-11-12T00:02:00Z'),
  (102, '30000000-0000-4000-8000-000000000124', 'user', 'editor', '{"role":"user","content":"方案二：只改后续导出，不重算历史账单。","timestamp":1794441780000}'::jsonb, 'faux/faux-1', 'off', null, null, null, '2026-11-12T00:03:00Z'),
  (103, '30000000-0000-4000-8000-000000000124', 'user', 'owner', '{"role":"user","content":"请检查 @analyst","timestamp":1794441840000}'::jsonb, 'faux/faux-1', 'off', 101, null, null, '2026-11-12T00:04:00Z'),
  (104, '30000000-0000-4000-8000-000000000124', 'user', 'owner', '{"role":"user","content":"请检查 @analyst","timestamp":1794441900000}'::jsonb, 'faux/faux-1', 'off', 102, null, null, '2026-11-12T00:05:00Z'),
  (105, '30000000-0000-4000-8000-000000000124', 'user', 'owner', '{"role":"user","content":[{"type":"text","text":"规则附件：试用账号不计入席位。"},{"type":"text","text":"\n\nAttached files:\n- legacy-rules.md"}],"attachments":[{"name":"legacy-rules.md","path":"/workspace/uploads/30000000-0000-4000-8000-000000000124/legacy-rules.md","fileId":"40000000-0000-4000-8000-000000000001"}],"timestamp":1794441960000}'::jsonb, 'faux/faux-1', 'off', null, null, null, '2026-11-12T00:06:00Z'),
  (106, '30000000-0000-4000-8000-000000000124', 'agent', 'analyst', '{"role":"assistant","content":[{"type":"text","text":"方案二可行；需要确认历史账单是否重算。"}],"stopReason":"stop","timestamp":1794442020000}'::jsonb, 'faux/faux-1', 'off', null, '30000000-0000-4000-8000-000000000224', 301, '2026-11-12T00:07:00Z'),
  (107, '30000000-0000-4000-8000-000000000124', 'user', 'owner', '{"role":"user","content":"只改后续导出。","timestamp":1794442080000}'::jsonb, 'faux/faux-1', 'off', 106, null, null, '2026-11-12T00:08:00Z'),
  (140, '30000000-0000-4000-8000-000000000124', 'agent', 'researcher', '{"role":"assistant","content":[{"type":"text","text":"示例导出：120 行，保留原表头。尚未合并。"}],"stopReason":"stop","timestamp":1794442200000}'::jsonb, 'faux/faux-1', 'off', null, '30000000-0000-4000-8000-000000000324', 302, '2026-11-12T00:20:00Z'),
  (150, '30000000-0000-4000-8000-000000000125', 'user', 'owner', '{"role":"user","content":"请导出空表。","timestamp":1794528060000}'::jsonb, 'faux/faux-1', 'off', null, null, null, '2026-11-13T00:01:00Z'),
  (160, '30000000-0000-4000-8000-000000000126', 'user', 'owner', '{"role":"user","content":"请确认是否重算历史账单。","timestamp":1794614460000}'::jsonb, 'faux/faux-1', 'off', null, null, null, '2026-11-14T00:01:00Z'),
  (161, '30000000-0000-4000-8000-000000000126', 'agent', 'analyst', '{"role":"assistant","content":[{"type":"text","text":"历史问题：是否重算历史账单？"}],"stopReason":"stop","timestamp":1794614520000}'::jsonb, 'faux/faux-1', 'off', null, '30000000-0000-4000-8000-000000000226', 360, '2026-11-14T00:02:00Z');

-- 25 ordinary comments after early replies
insert into message (id, conversation_id, author_kind, author_id, message, model, thinking_level, created_at)
select 108 + n, '30000000-0000-4000-8000-000000000124',
  case when n % 3 = 1 then 'editor' else 'owner' end,
  case when n % 3 = 1 then 'editor' else 'owner' end,
  jsonb_build_object('role','user','content','无关讨论 ' || n,'timestamp', 1794443000000 + n * 60000),
  'faux/faux-1', 'off',
  timestamptz '2026-11-12T00:30:00Z' + (n || ' minutes')::interval
from generate_series(1, 25) as g(n);

select setval(pg_get_serial_sequence('message', 'id'), 1000, true);

insert into message_mention (message_id, actor_kind, actor_id) values
  (103, 'agent', 'analyst'),
  (104, 'agent', 'analyst');

insert into library_file (id, user_id, name, size, key, origin, scope, workspace_id, source_conversation_id, created_at) values
  ('40000000-0000-4000-8000-000000000001', 'owner', 'legacy-rules.md', 92, 'files/legacy-rules', 'upload', 'library', '10000000-0000-4000-8000-000000000024', '30000000-0000-4000-8000-000000000124', '2026-11-12T00:04:00Z');

insert into attachment (id, conversation_id, file_id, name, message_id, created_at) values
  (201, '30000000-0000-4000-8000-000000000124', '40000000-0000-4000-8000-000000000001', 'legacy-rules.md', 105, '2026-11-12T00:06:00Z');
select setval(pg_get_serial_sequence('attachment', 'id'), 1000, true);

-- handoffs, then link execution roots back to their handoff
insert into issue_handoff (id, workspace_id, issue_id, submission_id, actor_kind, actor_id, comment_conversation_id, instruction_message_id, result, agent_deliveries, created_at) values
  ('70000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000024', 'legacy-handoff-24', 'user', 'owner', '30000000-0000-4000-8000-000000000124', 100,
   '{"issueId":"20000000-0000-4000-8000-000000000024","commentConversationId":"30000000-0000-4000-8000-000000000124","commentId":100,"executions":[{"agentId":"analyst","conversationId":"30000000-0000-4000-8000-000000000224"},{"agentId":"researcher","conversationId":"30000000-0000-4000-8000-000000000324"}]}'::jsonb, 2, '2026-11-12T00:01:00Z'),
  ('70000000-0000-4000-8000-000000000025', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000025', 'legacy-handoff-25', 'user', 'owner', '30000000-0000-4000-8000-000000000125', 150,
   '{"issueId":"20000000-0000-4000-8000-000000000025","commentConversationId":"30000000-0000-4000-8000-000000000125","commentId":150,"executions":[{"agentId":"analyst","conversationId":"30000000-0000-4000-8000-000000000225"}]}'::jsonb, 0, '2026-11-13T00:01:00Z'),
  ('70000000-0000-4000-8000-000000000026', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000026', 'legacy-handoff-26', 'user', 'owner', '30000000-0000-4000-8000-000000000126', 160,
   '{"issueId":"20000000-0000-4000-8000-000000000026","commentConversationId":"30000000-0000-4000-8000-000000000126","commentId":160,"executions":[{"agentId":"analyst","conversationId":"30000000-0000-4000-8000-000000000226"}]}'::jsonb, 0, '2026-11-14T00:01:00Z');

update conversation set handoff_id = '70000000-0000-4000-8000-000000000024' where id in ('30000000-0000-4000-8000-000000000224','30000000-0000-4000-8000-000000000324');
update conversation set handoff_id = '70000000-0000-4000-8000-000000000025' where id = '30000000-0000-4000-8000-000000000225';
update conversation set handoff_id = '70000000-0000-4000-8000-000000000026' where id = '30000000-0000-4000-8000-000000000226';

insert into issue_invitation (id, workspace_id, issue_id, submission_id, actor_kind, actor_id, agent_id, conversation_id, result, created_at) values
  ('80000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000024', 'legacy-invite-24', 'user', 'owner', 'analyst', '30000000-0000-4000-8000-000000000224',
   '{"issueId":"20000000-0000-4000-8000-000000000024","agentId":"analyst","conversationId":"30000000-0000-4000-8000-000000000224","started":true}'::jsonb, '2026-11-12T00:01:30Z');

insert into link (id, workspace_id, subject_kind, subject_id, url, title, created_by_kind, created_by_id, created_at) values
  ('50000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000024', 'issue', '20000000-0000-4000-8000-000000000024', 'https://example.test/legacy/sheet?view=old', '旧表格链接', 'user', 'owner', '2026-11-12T00:05:00Z');

insert into issue_deliverable (id, workspace_id, issue_id, agent_id, conversation_id, source_message_id, public_message_id, delivery_key, links, reviewed_at, reviewed_by_id, created_at) values
  ('60000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000024', 'researcher', '30000000-0000-4000-8000-000000000324', 302, 140, 'legacy-deliver-24',
   '[{"id":"legacy-deliverable-link","url":"https://example.test/exports/sample.csv","title":"示例导出"}]'::jsonb, '2026-11-21T00:00:00Z', 'owner', '2026-11-12T00:20:00Z');

insert into issue_question (id, workspace_id, issue_id, agent_id, conversation_id, source_message_id, public_message_id, question, suggestions, status, created_at) values
  ('90000000-0000-4000-8000-000000000026', '10000000-0000-4000-8000-000000000024', '20000000-0000-4000-8000-000000000026', 'analyst', '30000000-0000-4000-8000-000000000226', 360, 161, '历史问题：是否重算历史账单？', '["重算","不重算"]'::jsonb, 'pending', '2026-11-14T00:02:00Z');

insert into workspace_event (id, workspace_id, actor_kind, actor_id, kind, subject_kind, subject_id, payload, created_at) values
  ('a0000000-0000-4000-8000-000000000024', '10000000-0000-4000-8000-000000000024', 'user', 'editor', 'issue_created', 'issue', '20000000-0000-4000-8000-000000000024', '{"number":24,"title":"席位差额 120 vs 128"}'::jsonb, '2026-11-12T00:00:00Z'),
  ('a0000000-0000-4000-8000-000000000027', '10000000-0000-4000-8000-000000000024', 'user', 'editor', 'status_changed', 'issue', '20000000-0000-4000-8000-000000000027', '{"from":"doing","to":"done"}'::jsonb, '2026-11-16T00:00:00Z'),
  ('a0000000-0000-4000-8000-000000000025', '10000000-0000-4000-8000-000000000024', 'agent', 'analyst', 'run_ended', 'issue', '20000000-0000-4000-8000-000000000025', '{"failed":true}'::jsonb, '2026-11-13T00:02:30Z');

insert into attention (id, user_id, workspace_id, reason, subject_kind, subject_id, conversation_id, message_id, actor_kind, actor_id, created_at) values
  ('b0000000-0000-4000-8000-000000000026', 'owner', '10000000-0000-4000-8000-000000000024', 'question', 'issue', '20000000-0000-4000-8000-000000000026', '30000000-0000-4000-8000-000000000226', 161, 'agent', 'analyst', '2026-11-14T00:02:00Z'),
  ('b0000000-0000-4000-8000-000000000025', 'owner', '10000000-0000-4000-8000-000000000024', 'run_failed', 'issue', '20000000-0000-4000-8000-000000000025', '30000000-0000-4000-8000-000000000225', null, 'agent', 'analyst', '2026-11-13T00:02:30Z');

-- an old in-flight Inbox input written before input sources existed
insert into inbox (conversation_id, message, model, thinking_level, wake, created_at) values
  ('30000000-0000-4000-8000-000000000225', '{"role":"user","content":"补充：空表也要保留表头。","timestamp":1794528180000}'::jsonb, 'faux/faux-1', 'off', true, '2026-11-13T00:03:00Z');

commit;
