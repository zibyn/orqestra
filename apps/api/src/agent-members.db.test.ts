import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { AgentDefinition } from "@orqestra/agents";
import {
	createConversations,
	DEFAULT_LIMITS,
	type Snapshots,
} from "@orqestra/conversations";
import { noMcpServerDeletes } from "@orqestra/conversations/testing";
import { db } from "@orqestra/db";
import * as schema from "@orqestra/db/schema";
import { memoryStore } from "@orqestra/db/store";
import { createApp, type User } from "./app.ts";
import { type Capabilities, createCapabilities } from "./capabilities.ts";
import { seedGeneralAgent } from "./test-agent.ts";

// Needs a migrated, throwaway Postgres: TEST_DATABASE_URL, wiped before every test (see test-env.ts)
const url = process.env.TEST_DATABASE_URL;

const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
const agent = (id: string, name: string): AgentDefinition => ({
	id,
	name,
	description: "test Agent",
	instructions: "",
	default: id === "general",
	pickable: true,
	toolPolicy: { builtin: [], mcp: [], skills: [], personal: false },
});
const snapshot = {
	agents: [
		agent("general", "General"),
		agent("zeta", "Zeta"),
		agent("alpha", "Alpha"),
		agent("ghost", "Ghost"),
	],
	models: faux.models,
	defaultAgent: agent("general", "General"),
	skills: {},
	tools: {},
	mcpServers: {},
	limits: { ...DEFAULT_LIMITS },
} as unknown as Snapshots;
const conversations = createConversations({
	store: memoryStore().store,
	capabilities: {
		...noMcpServerDeletes,
		current: async () => snapshot,
		skillFiles: async () => [],
	},
});

const owner: User = {
	id: "owner",
	name: "Owner",
	email: "owner@x.io",
	admin: false,
};
const ada: User = { id: "ada", name: "Ada", email: "ada@x.io", admin: false };
const eve: User = { id: "eve", name: "Eve", email: "eve@x.io", admin: false };

const addUser = (user: User) =>
	db.execute(`insert into "user" (id, name, email, last_active_at)
		values ('${user.id}', '${user.name}', '${user.email}', now())`);

function parse(text: string) {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

let config: Capabilities;

/** The app, every request signed in as user. */
function app(user: User | null) {
	const api = createApp({
		config,
		session: async () => ({ user, cookies: [] }),
		auth: () => new Response(),
		conversations,
	});
	return async (method: string, path: string, body?: unknown) => {
		const response = await api.handle(
			new Request(`http://localhost${path}`, {
				method,
				...(body !== undefined && {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
			}),
		);
		const text = await response.text();
		return { status: response.status, body: text ? parse(text) : undefined };
	};
}

const definition = (
	name: string,
	description: string,
): {
	name: string;
	description: string;
	instructions: string;
	toolPolicy: {
		builtin: "all";
		mcp: "all";
		skills: never[];
		personal: false;
	};
	pickable: true;
	default: false;
} => ({
	name,
	description,
	instructions: "",
	toolPolicy: { builtin: "all", mcp: "all", skills: [], personal: false },
	pickable: true,
	default: false,
});

describe.skipIf(!url)("Agent members through the api", () => {
	beforeEach(async () => {
		await db.$client.query(
			'truncate workspace, conversation, usage, limits, agent, "user" cascade',
		);
		await seedGeneralAgent(db);
		config = createCapabilities(db, memoryStore().store);
	});
	afterEach(async () => {
		await config?.close();
	});

	it("lists Agent Members for a non-Admin Member with live Agent names, descriptions and Sponsors", async () => {
		await addUser(owner);
		await addUser(ada);
		await addUser(eve);
		expect(
			await config.agents.save({
				id: "zeta",
				create: true,
				definition: definition("Alpha Agent", "First by name"),
			}),
		).toEqual({ errors: {} });
		expect(
			await config.agents.save({
				id: "alpha",
				create: true,
				definition: definition("Zeta Agent", "Second by name"),
			}),
		).toEqual({ errors: {} });

		const ownerCall = app(owner);
		const adaCall = app(ada);
		const paper = (
			await ownerCall("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await ownerCall("POST", `/api/workspaces/${paper}/members`, {
			kind: "user",
			email: "ada@x.io",
			role: "editor",
		});
		await ownerCall("POST", `/api/workspaces/${paper}/members`, {
			kind: "agent",
			agentId: "zeta",
			role: "editor",
			sponsorUserId: "ada",
		});
		await ownerCall("POST", `/api/workspaces/${paper}/members`, {
			kind: "agent",
			agentId: "alpha",
			role: "viewer",
		});
		const secret = (
			await ownerCall("POST", "/api/workspaces", { name: "Secret" })
		).body.id as string;
		await ownerCall("POST", `/api/workspaces/${secret}/members`, {
			kind: "agent",
			agentId: "zeta",
			role: "editor",
		});
		const eveCall = app(eve);
		const eves = (await eveCall("POST", "/api/workspaces", { name: "Eve's" }))
			.body.id as string;
		await eveCall("POST", `/api/workspaces/${eves}/members`, {
			kind: "agent",
			agentId: "alpha",
			role: "viewer",
		});

		const listed = await adaCall("GET", "/api/agents/members");
		expect(listed.status).toBe(200);
		expect(listed.body).toEqual([
			{
				workspaceId: paper,
				workspaceName: "Paper",
				workspaceState: "active",
				agentId: "zeta",
				agentName: "Alpha Agent",
				agentDescription: "First by name",
				role: "editor",
				sponsorUserId: "ada",
				sponsorName: "Ada",
				status: "idle",
				activeCount: 0,
				totalCount: 0,
			},
			{
				workspaceId: paper,
				workspaceName: "Paper",
				workspaceState: "active",
				agentId: "alpha",
				agentName: "Zeta Agent",
				agentDescription: "Second by name",
				role: "viewer",
				sponsorUserId: "owner",
				sponsorName: "Owner",
				status: "idle",
				activeCount: 0,
				totalCount: 0,
			},
		]);
	});

	it("falls back to the Agent id and an empty description when its Definition is gone", async () => {
		await addUser(owner);
		await config.agents.save({
			id: "ghost",
			create: true,
			definition: definition("Ghost Agent", "Will vanish"),
		});
		const ownerCall = app(owner);
		const paper = (
			await ownerCall("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		await ownerCall("POST", `/api/workspaces/${paper}/members`, {
			kind: "agent",
			agentId: "ghost",
			role: "viewer",
		});
		await config.agents.delete("ghost");

		const listed = await ownerCall("GET", "/api/agents/members");
		expect(listed.status).toBe(200);
		expect(listed.body).toEqual([
			{
				workspaceId: paper,
				workspaceName: "Paper",
				workspaceState: "active",
				agentId: "ghost",
				agentName: "ghost",
				agentDescription: "",
				role: "viewer",
				sponsorUserId: "owner",
				sponsorName: "Owner",
				status: "idle",
				activeCount: 0,
				totalCount: 0,
			},
		]);
	});

	it("includes each Member's aggregated status and counts across more than 100 sessions, defaulting to idle", async () => {
		await addUser(owner);
		expect(
			await config.agents.save({
				id: "zeta",
				create: true,
				definition: definition("Zeta Agent", "Zeta"),
			}),
		).toEqual({ errors: {} });
		expect(
			await config.agents.save({
				id: "alpha",
				create: true,
				definition: definition("Alpha Agent", "Alpha"),
			}),
		).toEqual({ errors: {} });
		const ownerCall = app(owner);
		const paper = (
			await ownerCall("POST", "/api/workspaces", { name: "Paper" })
		).body.id as string;
		for (const [agentId, role] of [
			["zeta", "editor"],
			["alpha", "viewer"],
		] as const)
			await ownerCall("POST", `/api/workspaces/${paper}/members`, {
				kind: "agent",
				agentId,
				role,
			});
		await db.insert(schema.conversation).values(
			Array.from({ length: 101 }, (_, index) => ({
				userId: "owner",
				actorId: "owner",
				workspaceId: paper,
				agentId: "zeta",
				title: `idle ${index}`,
				updatedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, index)),
			})),
		);
		await db.insert(schema.conversation).values({
			userId: "owner",
			actorId: "owner",
			workspaceId: paper,
			agentId: "zeta",
			title: "older waiting",
			awaitingReply: true,
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		});

		const listed = await ownerCall("GET", "/api/agents/members");
		expect(listed.status).toBe(200);
		const rows = listed.body as Array<Record<string, unknown>>;
		expect(rows.find((row) => row.agentId === "zeta")).toMatchObject({
			status: "waiting",
			activeCount: 1,
			totalCount: 102,
		});
		expect(rows.find((row) => row.agentId === "alpha")).toMatchObject({
			status: "idle",
			activeCount: 0,
			totalCount: 0,
		});
	});

	it("is 401 signed out", async () => {
		expect((await app(null)("GET", "/api/agents/members")).status).toBe(401);
	});
});
