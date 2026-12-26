-- Old (migration 0091) sample database for the personal-tools upgrade and recovery drill.
-- Covers legacy Agent tool/skill scopes, platform OAuth connections, historical messages with an expanded Skill,
-- Skill versions and file bytes, Workspace Skill subsets with a missing name and a stale UUID, and a platform Skill
-- named weekly-report that a personal Skill may later share.
begin;

insert into "user" (id, name, email, last_active_at) values
  ('legacy-admin', 'Legacy Admin', 'legacy-admin@example.test', '2026-12-01T00:00:00Z'),
  ('alice', 'Alice Legacy', 'alice@example.test', '2026-12-01T00:00:00Z'),
  ('bob', 'Bob Legacy', 'bob@example.test', '2026-12-01T00:00:00Z');

-- Legacy Agent Definitions: the seeded general (no tools/skills keys), an explicit empty policy, stale/disabled
-- references, and an inheriting template.
insert into agent (id, definition) values
  ('empty', '{"name":"Empty","description":"d","instructions":"","tools":[],"skills":[],"pickable":true,"default":false}'::jsonb),
  ('offline', '{"name":"Offline","description":"d","instructions":"","tools":["search","mcp:offline","mcp:board-platform"],"skills":["handbook","weekly-report","gone"],"pickable":true,"default":false}'::jsonb),
  ('inherit', '{"name":"Inherit","description":"d","instructions":"","model":"faux/faux-1","thinking":"high","pickable":false,"default":false}'::jsonb);

-- Platform Skills in the old name-keyed shape.
insert into skill (name, enabled) values
  ('weekly-report', true),
  ('handbook', false);

insert into skill_version (skill_name, number, description, disable_model_invocation, created_at) values
  ('weekly-report', 1, 'old weekly', false, '2026-11-01T00:00:00Z'),
  ('weekly-report', 2, 'current weekly', true, '2026-11-15T00:00:00Z'),
  ('handbook', 1, 'team handbook', false, '2026-11-02T00:00:00Z');

update skill set current_version_id = (
  select id from skill_version where skill_name = 'weekly-report' and number = 2
) where name = 'weekly-report';
update skill set current_version_id = (
  select id from skill_version where skill_name = 'handbook' and number = 1
) where name = 'handbook';

-- File bytes that must survive migration and backup/restore unchanged.
insert into skill_file (version_id, path, content)
select id, 'SKILL.md', convert_to(E'---\nname: weekly-report\ndescription: old weekly\n---\n旧版周报步骤。\n', 'UTF8')
from skill_version where skill_name = 'weekly-report' and number = 1;

insert into skill_file (version_id, path, content)
select id, 'SKILL.md', convert_to(E'---\nname: weekly-report\ndescription: current weekly\n---\n新版周报步骤。\n', 'UTF8')
from skill_version where skill_name = 'weekly-report' and number = 2;

insert into skill_file (version_id, path, content)
select id, 'scripts/collect.py', convert_to(E'print("weekly")\n', 'UTF8')
from skill_version where skill_name = 'weekly-report' and number = 2;

insert into skill_file (version_id, path, sha256, size)
select id, 'assets/logo.bin', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 4
from skill_version where skill_name = 'weekly-report' and number = 2;

insert into skill_file (version_id, path, content)
select id, 'SKILL.md', convert_to(E'---\nname: handbook\ndescription: team handbook\n---\n手册正文。\n', 'UTF8')
from skill_version where skill_name = 'handbook' and number = 1;

-- Platform MCP Servers: one OAuth server with a User connection, one shared server, and a retired server.
insert into mcp_server (id, name, url, headers, auth, oauth_client_id, oauth_client_secret, "authorization", enabled, created_at, updated_at) values
  ('board-platform', 'Platform Board', 'https://board.example.test/mcp', '[]'::jsonb, 'oauth',
   'platform-client-id', 'legacy-encrypted-client-secret',
   '{"issuer":"https://auth.example.test","authorizationEndpoint":"https://auth.example.test/authorize","tokenEndpoint":"https://auth.example.test/token","scope":"read"}'::jsonb,
   true, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
  ('shared-platform', 'Shared Platform', 'https://shared.example.test/mcp',
   '[{"name":"X-Legacy","value":"legacy-encrypted-header"}]'::jsonb, 'shared', null, null, null,
   true, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
  ('retired-platform', 'Retired Platform', 'https://retired.example.test/mcp', '[]'::jsonb, 'shared', null, null, null,
   false, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z');

insert into mcp_registered_client (mcp_server_id, issuer, client, created_at) values
  ('board-platform', 'https://auth.example.test', 'legacy-encrypted-client-registration', '2026-11-03T00:00:00Z');

insert into mcp_connection (user_id, mcp_server_id, tokens, issuer, scope, status, connected_at, updated_at) values
  ('alice', 'board-platform', 'legacy-encrypted-tokens', 'https://auth.example.test', 'read write', 'connected',
   '2026-11-04T00:00:00Z', '2026-11-05T00:00:00Z');

insert into mcp_pending_authorization (state, user_id, mcp_server_id, issuer, secret, created_at) values
  ('legacy-state-1', 'bob', 'board-platform', 'https://auth.example.test', 'legacy-encrypted-pending',
   '2026-11-06T00:00:00Z');

-- Workspace Skill subsets in the old shape: inherit, empty, names, and a stale name plus a stale UUID.
insert into workspace (id, name, description, brief, state, issue_counter, created_at, updated_at) values
  ('20000000-0000-4000-8000-000000000001', 'Legacy Team', '升级样本', '保留历史。', 'active', 0,
   '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z');

insert into workspace_member (workspace_id, actor_kind, actor_id, role, sponsor_user_id, created_at) values
  ('20000000-0000-4000-8000-000000000001', 'user', 'alice', 'owner', null, '2026-11-01T00:00:00Z'),
  ('20000000-0000-4000-8000-000000000001', 'user', 'bob', 'editor', null, '2026-11-01T00:01:00Z');

insert into workspace_agent_config (workspace_id, agent_id, guidance, allowed_skill_ids, updated_by_user_id, updated_at) values
  ('20000000-0000-4000-8000-000000000001', 'inherit', '', null, 'alice', '2026-11-01T00:00:00Z'),
  ('20000000-0000-4000-8000-000000000001', 'empty', '', '[]'::jsonb, 'alice', '2026-11-01T00:00:00Z'),
  ('20000000-0000-4000-8000-000000000001', 'offline', '', '["weekly-report","handbook"]'::jsonb, 'alice', '2026-11-01T00:00:00Z'),
  ('20000000-0000-4000-8000-000000000001', 'missing-sub', '',
   '["weekly-report","gone","10000000-0000-4000-8000-000000000099"]'::jsonb, 'alice', '2026-11-01T00:00:00Z');

-- Historical personal Conversations and Messages, including an old expanded Skill body.
insert into conversation (id, purpose, user_id, agent_id, title, status, created_at, updated_at) values
  ('11111111-1111-4111-8111-111111111111', 'conversation', 'alice', 'inherit', '旧周报请求', 'idle',
   '2026-11-10T00:00:00Z', '2026-11-10T00:02:00Z'),
  ('22222222-2222-4222-8222-222222222222', 'conversation', 'bob', 'empty', '乙的旧对话', 'idle',
   '2026-11-11T00:00:00Z', '2026-11-11T00:01:00Z');

insert into message (id, conversation_id, author_kind, author_id, message, model, thinking_level, created_at) values
  (1, '11111111-1111-4111-8111-111111111111', 'user', 'alice',
   '{"role":"user","content":"<skill name=\"weekly-report\" location=\"/workspace/.skills/weekly-report/SKILL.md\">\nReferences are relative to /workspace/.skills/weekly-report.\n\n旧版周报步骤。\n</skill>\n\n用这个格式写周报","timestamp":1794441660000}'::jsonb,
   'faux/faux-1', 'off', '2026-11-10T00:00:00Z'),
  (2, '11111111-1111-4111-8111-111111111111', 'assistant', null,
   '{"role":"assistant","content":[{"type":"text","text":"LEGACY-PERSONAL-TOOLS-MARKER"}],"stopReason":"stop","timestamp":1794441720000}'::jsonb,
   'faux/faux-1', 'off', '2026-11-10T00:02:00Z'),
  (3, '22222222-2222-4222-8222-222222222222', 'user', 'bob',
   '{"role":"user","content":"乙的历史消息","timestamp":1794528120000}'::jsonb,
   'faux/faux-1', 'off', '2026-11-11T00:00:00Z');

insert into library_file (id, user_id, name, size, key, origin, scope, created_at) values
  ('33333333-3333-4333-8333-333333333333', 'alice', 'legacy.csv', 12, 'files/legacy-0001', 'upload', 'library',
   '2026-11-10T00:00:00Z');

insert into attachment (conversation_id, file_id, name, message_id, created_at) values
  ('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'legacy.csv', 1,
   '2026-11-10T00:00:00Z');

commit;
