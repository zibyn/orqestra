// Read-only acceptance check for scripts/acceptance/personal-tools/legacy-seed.sql.
// Usage:
//   bun scripts/acceptance/personal-tools/verify-legacy.ts <database-url> pre   # 0091 sample or its restored backup
//   bun scripts/acceptance/personal-tools/verify-legacy.ts <database-url> post  # after migrating to the current schema
// Never writes to the database, so it is safe to run on the sample, an upgraded copy and a restored backup.
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
const { Client } = createRequire(join(root, "packages", "db", "package.json"))("pg") as {
	Client: new (options: { connectionString: string }) => {
		connect(): Promise<void>;
		end(): Promise<void>;
		query<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
	};
};

const url = process.argv[2];
const mode = process.argv[3] ?? "post";
if (!url || !["pre", "post"].includes(mode)) {
	console.error("usage: verify-legacy.ts <database-url> pre|post");
	process.exit(2);
}

const client = new Client({ connectionString: url });
await client.connect();

const WORKSPACE = "20000000-0000-4000-8000-000000000001";
const ALICE_CONVERSATION = "11111111-1111-4111-8111-111111111111";
const BOB_CONVERSATION = "22222222-2222-4222-8222-222222222222";
const STALE_SKILL_ID = "10000000-0000-4000-8000-000000000099";
const LEGACY_SKILL_MESSAGE =
	'<skill name="weekly-report" location="/workspace/.skills/weekly-report/SKILL.md">\nReferences are relative to /workspace/.skills/weekly-report.\n\n旧版周报步骤。\n</skill>\n\n用这个格式写周报';
const WEEKLY_V1 = Buffer.from("---\nname: weekly-report\ndescription: old weekly\n---\n旧版周报步骤。\n");
const WEEKLY_V2 = Buffer.from("---\nname: weekly-report\ndescription: current weekly\n---\n新版周报步骤。\n");
const COLLECT = Buffer.from('print("weekly")\n');
const HANDBOOK = Buffer.from("---\nname: handbook\ndescription: team handbook\n---\n手册正文。\n");
const LOGO_HASH = "b".repeat(64);

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`FAILED: ${message}`);
}
const rows = async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
	try {
		return (await client.query<T>(sql, params)).rows;
	} catch (error) {
		throw new Error(`${(error as Error).message}\nSQL: ${sql}`);
	}
};
const equal = (actual: unknown, expected: unknown, message: string) =>
	check(isDeepStrictEqual(actual, expected), `${message}: got ${JSON.stringify(actual)}`);

async function checkSharedData() {
	const users = await rows<{ id: string; name: string }>(
		`select id, name from "user" where id in ('legacy-admin','alice','bob') order by id`,
	);
	equal(users, [
		{ id: "alice", name: "Alice Legacy" },
		{ id: "bob", name: "Bob Legacy" },
		{ id: "legacy-admin", name: "Legacy Admin" },
	], "legacy Users");

	// Platform OAuth connection, registration, pending authorization and shared server survive byte-for-byte.
	const servers = await rows<Record<string, unknown>>(
		`select id, name, url, headers, auth, oauth_client_id, oauth_client_secret, "authorization", enabled
		 from mcp_server where id in ('board-platform','shared-platform','retired-platform') order by id`,
	);
	equal(
		servers.map((row) => ({
			id: row.id,
			name: row.name,
			url: row.url,
			headers: row.headers,
			auth: row.auth,
			oauth_client_id: row.oauth_client_id,
			oauth_client_secret: row.oauth_client_secret,
			authorization: row.authorization,
			enabled: row.enabled,
		})),
		[
			{
				id: "board-platform",
				name: "Platform Board",
				url: "https://board.example.test/mcp",
				headers: [],
				auth: "oauth",
				oauth_client_id: "platform-client-id",
				oauth_client_secret: "legacy-encrypted-client-secret",
				authorization: {
					issuer: "https://auth.example.test",
					authorizationEndpoint: "https://auth.example.test/authorize",
					tokenEndpoint: "https://auth.example.test/token",
					scope: "read",
				},
				enabled: true,
			},
			{
				id: "retired-platform",
				name: "Retired Platform",
				url: "https://retired.example.test/mcp",
				headers: [],
				auth: "shared",
				oauth_client_id: null,
				oauth_client_secret: null,
				authorization: null,
				enabled: false,
			},
			{
				id: "shared-platform",
				name: "Shared Platform",
				url: "https://shared.example.test/mcp",
				headers: [{ name: "X-Legacy", value: "legacy-encrypted-header" }],
				auth: "shared",
				oauth_client_id: null,
				oauth_client_secret: null,
				authorization: null,
				enabled: true,
			},
		],
		"platform MCP Servers",
	);
	const connections = await rows<Record<string, unknown>>(
		`select user_id, mcp_server_id, tokens, issuer, scope, status,
		        to_char(connected_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as connected_at
		 from mcp_connection order by user_id, mcp_server_id`,
	);
	equal(connections, [
		{
			user_id: "alice",
			mcp_server_id: "board-platform",
			tokens: "legacy-encrypted-tokens",
			issuer: "https://auth.example.test",
			scope: "read write",
			status: "connected",
			connected_at: "2026-11-04 00:00:00",
		},
	], "platform OAuth Connections");
	const registered = await rows(
		`select mcp_server_id, issuer, client from mcp_registered_client order by mcp_server_id`,
	);
	equal(registered, [
		{
			mcp_server_id: "board-platform",
			issuer: "https://auth.example.test",
			client: "legacy-encrypted-client-registration",
		},
	], "platform OAuth registered client");
	const pending = await rows(
		`select state, user_id, mcp_server_id, issuer, secret from mcp_pending_authorization order by state`,
	);
	equal(pending, [
		{
			state: "legacy-state-1",
			user_id: "bob",
			mcp_server_id: "board-platform",
			issuer: "https://auth.example.test",
			secret: "legacy-encrypted-pending",
		},
	], "platform OAuth pending authorization");

	// Historical Messages and their old expanded Skill stay byte-for-byte.
	const conversations = await rows(
		`select id, user_id, agent_id, title, status from conversation order by id`,
	);
	equal(conversations, [
		{
			id: ALICE_CONVERSATION,
			user_id: "alice",
			agent_id: "inherit",
			title: "旧周报请求",
			status: "idle",
		},
		{
			id: BOB_CONVERSATION,
			user_id: "bob",
			agent_id: "empty",
			title: "乙的旧对话",
			status: "idle",
		},
	], "historical Conversations");
	const messages = await rows<{ id: number; conversation_id: string; message: Record<string, unknown> }>(
		`select id, conversation_id, message from message order by id`,
	);
	check(messages.length === 3, `expected 3 historical Messages, got ${messages.length}`);
	check(
		messages[0].conversation_id === ALICE_CONVERSATION &&
			messages[0].message.content === LEGACY_SKILL_MESSAGE,
		"legacy expanded Skill Message unchanged",
	);
	check(
		JSON.stringify(messages[1].message).includes("LEGACY-PERSONAL-TOOLS-MARKER"),
		"legacy assistant Message unchanged",
	);
	check(
		messages[2].conversation_id === BOB_CONVERSATION &&
			messages[2].message.content === "乙的历史消息",
		"Bob's historical Message unchanged",
	);
	const file = await rows(
		`select id, user_id, name, size, key, origin, scope from library_file order by id`,
	);
	equal(file, [
		{
			id: "33333333-3333-4333-8333-333333333333",
			user_id: "alice",
			name: "legacy.csv",
			size: 12,
			key: "files/legacy-0001",
			origin: "upload",
			scope: "library",
		},
	], "legacy Library File");
	const attachments = await rows(
		`select conversation_id, file_id, name, message_id from attachment order by id`,
	);
	equal(attachments, [
		{
			conversation_id: ALICE_CONVERSATION,
			file_id: "33333333-3333-4333-8333-333333333333",
			name: "legacy.csv",
			message_id: 1,
		},
	], "legacy Attachment");
}

async function checkSkillBytes() {
	const files = await rows<{
		skill_name: string;
		number: number;
		path: string;
		content: Buffer | null;
		sha256: string | null;
		size: number | null;
	}>(
		`select v.skill_name, v.number, f.path, f.content, f.sha256, f.size
		 from skill_file f
		 join skill_version v on v.id = f.version_id
		 order by v.skill_name, v.number, f.path`,
	);
	const keyed = new Map(files.map((f) => [`${f.skill_name}:${f.number}:${f.path}`, f]));
	const bytes = (key: string) => {
		const row = keyed.get(key);
		check(row, `missing Skill file ${key}`);
		return row.content ? Buffer.from(row.content) : null;
	};
	check(bytes("weekly-report:1:SKILL.md")?.equals(WEEKLY_V1), "weekly-report v1 SKILL.md bytes");
	check(bytes("weekly-report:2:SKILL.md")?.equals(WEEKLY_V2), "weekly-report v2 SKILL.md bytes");
	check(bytes("weekly-report:2:scripts/collect.py")?.equals(COLLECT), "weekly-report v2 script bytes");
	check(bytes("handbook:1:SKILL.md")?.equals(HANDBOOK), "handbook v1 SKILL.md bytes");
	const logo = keyed.get("weekly-report:2:assets/logo.bin");
	check(
		logo?.content === null && logo.sha256 === LOGO_HASH && logo.size === 4,
		"weekly-report v2 object-backed file index",
	);
}

async function preUpgrade() {
	const columns = await rows<{ column_name: string }>(
		`select column_name from information_schema.columns
		 where table_schema = 'public' and table_name in ('skill','skill_version')
		 order by table_name, column_name`,
	);
	check(columns.some((c) => c.column_name === "skill_name"), "old skill_version.skill_name column");
	check(!columns.some((c) => c.column_name === "owner_id"), "old skill has no owner_id yet");
	check(!columns.some((c) => c.column_name === "object_prefix"), "old skill has no object_prefix yet");

	const agents = Object.fromEntries(
		(await rows<{ id: string; definition: Record<string, unknown> }>(
			`select id, definition from agent order by id`,
		)).map((r) => [r.id, r.definition]),
	);
	check(agents.general?.name === "General" && !("toolPolicy" in agents.general), "legacy general definition");
	equal(agents.empty.tools, [], "legacy empty tools");
	equal(agents.empty.skills, [], "legacy empty skills");
	equal(agents.offline.tools, ["search", "mcp:offline", "mcp:board-platform"], "legacy offline tools");
	equal(agents.offline.skills, ["handbook", "weekly-report", "gone"], "legacy offline skills");
	check(!("tools" in agents.inherit) && !("skills" in agents.inherit), "legacy inherit definition has no tool/skill keys");

	const skills = await rows(
		`select name, enabled, current_version_id is not null as has_current from skill order by name`,
	);
	equal(skills, [
		{ name: "handbook", enabled: false, has_current: true },
		{ name: "weekly-report", enabled: true, has_current: true },
	], "legacy platform Skills");
	const versions = await rows(
		`select skill_name, number, description, disable_model_invocation
		 from skill_version order by skill_name, number`,
	);
	equal(versions, [
		{ skill_name: "handbook", number: 1, description: "team handbook", disable_model_invocation: false },
		{ skill_name: "weekly-report", number: 1, description: "old weekly", disable_model_invocation: false },
		{ skill_name: "weekly-report", number: 2, description: "current weekly", disable_model_invocation: true },
	], "legacy Skill versions");
	await checkSkillBytes();

	const configs = Object.fromEntries(
		(await rows<{ agent_id: string; allowed_skill_ids: unknown }>(
			`select agent_id, allowed_skill_ids from workspace_agent_config
			 where workspace_id = $1 order by agent_id`,
			[WORKSPACE],
		)).map((r) => [r.agent_id, r.allowed_skill_ids]),
	);
	equal(configs, {
		empty: [],
		inherit: null,
		"missing-sub": ["weekly-report", "gone", STALE_SKILL_ID],
		offline: ["weekly-report", "handbook"],
	}, "legacy Workspace Skill subsets");
}

async function postUpgrade() {
	const columns = await rows<{ table_name: string; column_name: string }>(
		`select table_name, column_name from information_schema.columns
		 where table_schema = 'public' and table_name in ('skill','skill_version')`,
	);
	check(!columns.some((c) => c.column_name === "skill_name"), "skill_version.skill_name removed");
	check(columns.some((c) => c.table_name === "skill" && c.column_name === "owner_id"), "skill.owner_id added");
	check(columns.some((c) => c.table_name === "skill" && c.column_name === "object_prefix"), "skill.object_prefix added");
	const triggers = await rows(
		`select tgname from pg_trigger where tgrelid = 'skill_version'::regclass and not tgisinternal`,
	);
	equal(triggers, [], "legacy skill_version trigger removed");
	const functions = await rows(
		`select proname from pg_proc where proname = 'skill_version_identity'`,
	);
	equal(functions, [], "legacy skill_version identity function removed");

	const skills = await rows<{
		id: string;
		name: string;
		owner_id: string | null;
		enabled: boolean;
		object_prefix: string;
		invocation: string;
		scripts_enabled: boolean;
		current_number: number;
	}>(
		`select s.id, s.name, s.owner_id, s.enabled, s.object_prefix, s.invocation, s.scripts_enabled,
		        v.number as current_number
		 from skill s join skill_version v on v.id = s.current_version_id
		 order by s.name`,
	);
	check(skills.length === 2, `expected 2 platform Skills, got ${skills.length}`);
	const handbook = skills.find((s) => s.name === "handbook");
	const weekly = skills.find((s) => s.name === "weekly-report");
	check(handbook && weekly, "platform Skills preserved");
	check(handbook.id !== weekly.id, "platform Skills have distinct stable IDs");
	check(
		handbook.owner_id === null &&
			weekly.owner_id === null &&
			handbook.object_prefix === "skills/handbook/" &&
			weekly.object_prefix === "skills/weekly-report/" &&
			handbook.enabled === false &&
			weekly.enabled === true &&
			handbook.current_number === 1 &&
			weekly.current_number === 2 &&
			handbook.invocation === "automatic" &&
			weekly.invocation === "automatic" &&
			handbook.scripts_enabled === true &&
			weekly.scripts_enabled === true,
		`upgraded platform Skills changed: ${JSON.stringify({ handbook, weekly })}`,
	);

	const versions = await rows<{
		skill_name: string;
		number: number;
		description: string;
		disable_model_invocation: boolean;
		skill_id: string;
	}>(
		`select s.name as skill_name, v.number, v.description, v.disable_model_invocation, v.skill_id
		 from skill_version v join skill s on s.id = v.skill_id
		 order by s.name, v.number`,
	);
	equal(versions, [
		{ skill_name: "handbook", number: 1, description: "team handbook", disable_model_invocation: false, skill_id: handbook.id },
		{ skill_name: "weekly-report", number: 1, description: "old weekly", disable_model_invocation: false, skill_id: weekly.id },
		{ skill_name: "weekly-report", number: 2, description: "current weekly", disable_model_invocation: true, skill_id: weekly.id },
	], "upgraded Skill versions keep their Skill ID");
	// Bytes are read by stable Skill ID after the column rename.
	const files = await rows<{
		name: string;
		number: number;
		path: string;
		content: Buffer | null;
		sha256: string | null;
		size: number | null;
	}>(
		`select s.name, v.number, f.path, f.content, f.sha256, f.size
		 from skill_file f
		 join skill_version v on v.id = f.version_id
		 join skill s on s.id = v.skill_id
		 order by s.name, v.number, f.path`,
	);
	const keyed = new Map(files.map((f) => [`${f.name}:${f.number}:${f.path}`, f]));
	check(keyed.get("weekly-report:1:SKILL.md")?.content?.equals(WEEKLY_V1), "v1 SKILL.md bytes after upgrade");
	check(keyed.get("weekly-report:2:SKILL.md")?.content?.equals(WEEKLY_V2), "v2 SKILL.md bytes after upgrade");
	check(keyed.get("weekly-report:2:scripts/collect.py")?.content?.equals(COLLECT), "v2 script bytes after upgrade");
	check(keyed.get("handbook:1:SKILL.md")?.content?.equals(HANDBOOK), "handbook bytes after upgrade");
	const logo = keyed.get("weekly-report:2:assets/logo.bin");
	check(
		logo?.content === null && logo.sha256 === LOGO_HASH && logo.size === 4,
		"object-backed Skill file index after upgrade",
	);

	const agents = Object.fromEntries(
		(await rows<{ id: string; definition: Record<string, unknown> }>(
			`select id, definition from agent order by id`,
		)).map((r) => [r.id, r.definition]),
	);
	equal(agents.general?.toolPolicy, {
		builtin: "all",
		mcp: "all",
		skills: [],
		personal: false,
	}, "upgraded general policy");
	equal(agents.empty?.toolPolicy, {
		builtin: [],
		mcp: [],
		skills: [],
		personal: false,
	}, "upgraded empty policy");
	equal(agents.offline?.toolPolicy, {
		builtin: ["search"],
		mcp: ["offline", "board-platform"],
		skills: [handbook.id, weekly.id],
		personal: false,
	}, "upgraded offline policy");
	equal(agents.inherit?.toolPolicy, {
		builtin: "all",
		mcp: "all",
		skills: [],
		personal: false,
	}, "upgraded inherit policy");
	check(
		agents.inherit.model === "faux/faux-1" &&
			agents.inherit.thinking === "high" &&
			agents.inherit.pickable === false,
		"upgraded inherit definition keeps model/thinking/pickable",
	);
	for (const [id, definition] of Object.entries(agents)) {
		check(
			!("tools" in definition) && !("skills" in definition) && !("missingSkills" in definition),
			`Agent ${id} keeps legacy fields`,
		);
	}

	const configs = Object.fromEntries(
		(await rows<{ agent_id: string; allowed_skill_ids: string[] | null }>(
			`select agent_id, allowed_skill_ids from workspace_agent_config
			 where workspace_id = $1 order by agent_id`,
			[WORKSPACE],
		)).map((r) => [r.agent_id, r.allowed_skill_ids]),
	);
	equal(configs, {
		empty: [],
		inherit: null,
		"missing-sub": [weekly.id, STALE_SKILL_ID].sort(),
		offline: [handbook.id, weekly.id].sort(),
	}, "upgraded Workspace Skill subsets");

	const personalSkills = await rows(`select id from skill where owner_id is not null`);
	equal(personalSkills, [], "no personal Skills invented by upgrade");
	const grants = await rows(`select operation from personal_mcp_grant`);
	equal(grants, [], "no personal MCP grants invented by upgrade");
	const approvals = await rows(`select id from personal_mcp_approval`);
	equal(approvals, [], "no personal MCP approvals invented by upgrade");
	const connectionExtra = await rows<{ account_key: string; config_key: string | null }>(
		`select account_key, config_key from mcp_connection where user_id = 'alice' and mcp_server_id = 'board-platform'`,
	);
	equal(connectionExtra, [{ account_key: "", config_key: null }], "platform OAuth Connection default keys");
	const pendingExtra = await rows<{ config_key: string | null }>(
		`select config_key from mcp_pending_authorization where state = 'legacy-state-1'`,
	);
	equal(pendingExtra, [{ config_key: null }], "platform OAuth pending default key");
	const platformOwners = await rows<{ id: string; owner_id: string | null }>(
		`select id, owner_id from mcp_server where id in ('board-platform','shared-platform','retired-platform')
		 order by id`,
	);
	equal(platformOwners, [
		{ id: "board-platform", owner_id: null },
		{ id: "retired-platform", owner_id: null },
		{ id: "shared-platform", owner_id: null },
	], "platform MCP Servers remain platform-owned");
}

try {
	await checkSharedData();
	if (mode === "pre") await preUpgrade();
	else await postUpgrade();
	console.log(
		JSON.stringify(
			{
				ok: true,
				mode,
				database: url.replace(/:[^:@/]+@/, ":***@"),
				checked: [
					"legacy definitions and Workspace subsets",
					"platform OAuth Connection, client and pending authorization",
					"historical Messages and old Skill expansion",
					"Skill versions, object prefixes and file bytes",
					"personal defaults and no invented personal grants",
				],
			},
			null,
			2,
		),
	);
} finally {
	await client.end();
}
