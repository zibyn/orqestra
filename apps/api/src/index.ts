import { createConversations } from "@orqestra/conversations";
import { db } from "@orqestra/db";
import { keepMcpServers } from "@orqestra/integrations";
import { s3Store } from "@orqestra/integrations/s3";
import { sources } from "@orqestra/integrations/sources";
import { connectionStore } from "@orqestra/mcp";
import { memoryService } from "@orqestra/memory";
import { backfillSkillFiles } from "@orqestra/skills";
import { z } from "zod";
import { createApp } from "./app.ts";
import { createCapabilities } from "./capabilities.ts";
import { polaris } from "./polaris.ts";
import { rememberUsers } from "./users.ts";

// Validated at startup rather than on the first request
const env = z
	.object({
		ORQESTRA_URL: z.url(),
		POLARIS_ISSUER: z.url(),
		POLARIS_CLIENT_ID: z.string().min(1),
		POLARIS_CLIENT_SECRET: z.string().min(1),
		POLARIS_AUDIENCE: z.string().min(1),
		// Encrypts the session cookie; changing it signs everyone out. `openssl rand -base64 32`
		POLARIS_SECRET: z.string().min(32),
		// Encrypts Provider API keys in the database; `openssl rand -base64 32`
		ORQESTRA_ENCRYPTION_KEY: z.base64().refine((s) => atob(s).length === 32, {
			message: "must be 32 bytes of base64 (openssl rand -base64 32)",
		}),
		// Web Push Alerts, all three or none; `npx web-push generate-vapid-keys`
		VAPID_PUBLIC_KEY: z.string().min(1).optional(),
		VAPID_PRIVATE_KEY: z.string().min(1).optional(),
		VAPID_SUBJECT: z
			.string()
			.regex(/^(mailto:|https:\/\/)/, "must be a mailto: or https:// URL")
			.optional(),
	})
	.refine(
		(e) =>
			new Set(
				[e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT].map(
					(v) => !v,
				),
			).size === 1,
		{
			message:
				"set all of VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT, or none",
		},
	)
	.safeParse(process.env);
if (!env.success) {
	console.error(z.prettifyError(env.error));
	process.exit(1);
}

let store: ReturnType<typeof s3Store>;
try {
	store = s3Store();
} catch (error) {
	console.error((error as Error).message);
	process.exit(1);
}

// Skill files kept in Postgres before object storage, moved before anything reads them; the worker does the same, whichever starts first
const moved = await backfillSkillFiles(db, store).catch((error) => {
	console.error("could not move Skill files to object storage:", error);
	process.exit(1);
});
if (moved) console.log(`moved ${moved} Skill file(s) to object storage`);

const config = createCapabilities(db, store);
// a misconfigured instance does not come up
await config.current().catch((error) => {
	console.error(error.message);
	process.exit(1);
});

// an Integration installed before it kept its own MCP Server gets it, for its Users to connect to
await keepMcpServers(sources).catch((error) => {
	console.error("could not keep the Integrations' MCP Servers:", error);
	process.exit(1);
});

const { session, auth } = polaris(env.data);
// without both, memory is unavailable: Runs have none, no Memory change is undone, and the Memory page has no Memories
const { MEMORY_URL, MEMORY_SECRET } = process.env;
const memories =
	MEMORY_URL && MEMORY_SECRET
		? memoryService({ url: MEMORY_URL, secret: MEMORY_SECRET })
		: undefined;
const conversations = createConversations({
	capabilities: config,
	store,
	connections: connectionStore,
	memoryService: memories,
});
// queues a Run whose start this api saved just before crashing, as a worker's start does
await conversations.requeue();
createApp({
	session: rememberUsers(session),
	auth,
	orqestraUrl: env.data.ORQESTRA_URL,
	config,
	conversations,
	memoryService: memories,
}).listen(3001);
console.log("api listening on 3001");
