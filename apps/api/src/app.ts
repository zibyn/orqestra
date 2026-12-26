import type { Conversations } from "@orqestra/conversations";
import type { WorkSource } from "@orqestra/integrations";
import type { OrqestraReach } from "@orqestra/mcp";
import type { MemoryService } from "@orqestra/memory";
import { Elysia } from "elysia";
import { z } from "zod";
import { activityRoutes } from "./activity.ts";
import { signedInOnly } from "./admin.ts";
import { adminWorkspaceRoutes } from "./admin-workspaces.ts";
import { agentRuns, agents } from "./agents.ts";
import type { Capabilities } from "./capabilities.ts";
import { connectionRoutes } from "./connections.ts";
import { conversationRoutes, notFound } from "./conversations.ts";
import { documentParser } from "./document-parser.ts";
import { download, upload } from "./files.ts";
import type { User } from "./identity.ts";
import { inboxRoutes } from "./inbox.ts";
import { integrationRoutes, integrationWebhooks } from "./integrations.ts";
import { issueRoutes } from "./issues.ts";
import { libraryRoutes } from "./library.ts";
import { limits } from "./limits.ts";
import { mcpServers, personalMcpServerRoutes } from "./mcp-servers.ts";
import { memoryRoutes } from "./memories.ts";
import { providers } from "./providers.ts";
import { pushRoutes } from "./push.ts";
import { sandboxProvider } from "./sandbox-provider.ts";
import { scheduledTaskRoutes } from "./scheduled-tasks.ts";
import { searchRoutes } from "./search.ts";
import { searchProviders } from "./search-providers.ts";
import { personalSkills, skills } from "./skills.ts";
import { usageRoutes } from "./usage.ts";
import { users } from "./users.ts";
import { workspaceFileRoutes } from "./workspace-files.ts";
import { workspaceRoutes } from "./workspaces.ts";

export type { ConversationEvent } from "@orqestra/conversations";
export type { SaveError, SaveErrors } from "./saved.ts";
export type { User };

/**
 * Reads the signed-in User from a request, refreshing the session when due. Every cookie in
 * cookies must reach the browser: a refresh rotates the refresh token, and the stale one reused
 * later ends the whole Polaris Session.
 */
export type Session = (
	request: Request,
) => Promise<{ user: User | null; cookies: string[] }>;

/** The session could not be read right now; the User is still signed in, so the request may be retried. */
export class SessionUnavailable extends Error {
	constructor(options?: ErrorOptions) {
		super("session unavailable", options);
		this.name = "SessionUnavailable";
	}
}

/** Polaris' /auth/login, /auth/callback and /auth/logout. */
export type Auth = (request: Request) => Response | Promise<Response>;

/**
 * `user` for the routes of whoever uses it; by its name, the session is read once per request however many do.
 * A derive, so the guards in admin.ts can refuse a request before its body is validated.
 */
const signedIn = (session: Session) =>
	new Elysia({ name: "signed-in" }).derive(
		{ as: "scoped" },
		async ({ request, set }) => {
			const { user, cookies } = await session(request);
			if (cookies.length) set.headers["set-cookie"] = cookies;
			return { user };
		},
	);
export type SignedIn = ReturnType<typeof signedIn>;

/** The api; production passes Polaris (see polaris.ts), tests a fake. */
export function createApp({
	session,
	auth,
	conversations,
	config,
	orqestraUrl = "http://localhost",
	fetch,
	lookup,
	personalMcpLimits,
	sources,
	memoryService,
}: {
	session: Session;
	auth: Auth;
	conversations: Conversations;
	config: Capabilities;
	/** The Memory Service the Memory page goes through; without it, the page's Memories are 503. */
	memoryService?: MemoryService;
	/** The WorkSources served, every one by default; tests add fakes. */
	sources?: WorkSource[];
	// tests that connect no User may leave orqestraUrl out
} & OrqestraReach) {
	const user = signedIn(session);
	const reach = {
		orqestraUrl: orqestraUrl ?? "http://localhost",
		fetch,
		lookup,
		personalMcpLimits,
	};
	// deleting a personal MCP Server revokes its OAuth Connections through the same reach as its routes
	const personalMcpServers = {
		...config.personalMcpServers,
		remove: (ownerId: string, id: string) =>
			config.personalMcpServers.remove(ownerId, id, reach),
	};
	return new Elysia()
		.all("/auth/*", ({ request }) => auth(request))
		.group("/api", (api) =>
			api
				.onError(({ code, error, status }) => {
					if (error instanceof SessionUnavailable)
						return status(503, {
							errors: { session: { code: "unavailable" } },
						});
					// invalid input: every field zod refused, with its message
					if (code !== "VALIDATION") return;
					return status(422, {
						errors: Object.fromEntries(
							error.all.map((issue) => [
								// `/thinking/default` as `thinking.default`, the console's field names
								"path" in issue
									? String(issue.path).replace(/^\//, "").replaceAll("/", ".")
									: "",
								{ code: "invalid", detail: issue.summary ?? issue.message },
							]),
						),
					});
				})
				.use(integrationWebhooks(sources))
				.use(user)
				.use(skills(user, config.skills, config.agents))
				.use(personalSkills(user, config.skills, config.tools))
				.use(conversationRoutes(user, conversations))
				.use(agentRuns(user, conversations, config.agents))
				.use(workspaceRoutes(user, conversations))
				.use(workspaceFileRoutes(user, conversations))
				.use(activityRoutes(user))
				.use(issueRoutes(user, conversations))
				.use(inboxRoutes(user, conversations))
				.use(searchRoutes(user))
				.use(adminWorkspaceRoutes(user, conversations))
				.use(scheduledTaskRoutes(user, conversations))
				.use(pushRoutes(user, conversations))
				.use(providers(user, config.models))
				.use(searchProviders(user, config.tools))
				.use(mcpServers(user, config.mcpServers, conversations, reach))
				.use(personalMcpServerRoutes(user, personalMcpServers, reach))
				.use(
					connectionRoutes(user, config.mcpServers, config.agents, {
						...reach,
						sources,
						personal: personalMcpServers,
					}),
				)
				.use(
					integrationRoutes(user, config.agents, {
						...reach,
						sources,
					}),
				)
				.use(sandboxProvider(user, config.tools))
				.use(documentParser(user, config.tools))
				.use(limits(user, config.limits))
				.use(agents(user, config.agents))
				.use(users(user))
				.use(usageRoutes(user))
				.derive(signedInOnly)
				.use(libraryRoutes(user, conversations))
				.get("/session", ({ user }) => user)
				// a Conversation's live events as server-sent events, until the client goes; see conversations.subscribe
				.get(
					"/conversations/:id/events",
					async ({ user, params, request, set, status }) => {
						const id = z.uuid().safeParse(params.id);
						const stream =
							id.success &&
							(await conversations.subscribe(user.id, id.data, request.signal));
						if (!stream) return status(404, notFound);
						set.headers["content-type"] = "text/event-stream";
						set.headers["cache-control"] = "no-cache";
						// an nginx in front would otherwise hold events in its buffer until the reply is saved
						set.headers["x-accel-buffering"] = "no";
						return new Response(stream);
					},
				)
				.post(
					"/conversations/:id/uploads",
					({ user, params, request }) =>
						upload(conversations, user.id, params.id, request),
					// the body is the file, streamed into the Sandbox as it arrives
					{ parse: "none" },
				)
				.get("/conversations/:id/files", ({ user, params, request, set }) => {
					// the file may change in the Sandbox, and is the User's alone
					set.headers["cache-control"] = "private, no-store";
					return download(conversations, user.id, params.id, request);
				})
				.use(memoryRoutes(user, conversations, memoryService)),
		);
}

export type App = ReturnType<typeof createApp>;
