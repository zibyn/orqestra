import type { Agents } from "@orqestra/agents/live";
import {
	accountOf,
	accountState,
	credentialsInput,
	credentialsStatus,
	enabledIn,
	type Fetch,
	finishAccount,
	finishInstallation,
	finishLink,
	installationInput,
	installationStatus,
	installedIn,
	linkedAccounts,
	linkedBy,
	queueEvent,
	registerInstallation,
	saveCredentials,
	setAccountAgent,
	setEnabled,
	startAccount,
	startInstallation,
	unlinkAccount,
	type WorkSource,
	webhookEvent,
} from "@orqestra/integrations";
import { sources as served } from "@orqestra/integrations/sources";
import { Elysia, status } from "elysia";
import { z } from "zod";
import { adminOnly, signedInOnly } from "./admin.ts";
import type { SignedIn } from "./app.ts";
import { saved } from "./saved.ts";

// Each WorkSource Orqestra serves at /api/<kind>: Orqestra's app, an Integration Installation an Admin installs in
// /console/<kind> by OAuth or by entering the credentials the Integration gave them, its secrets and tokens only going in; and each
// User's Integration Account, linked from the Connections page by authorizing as themselves or by opening the link the app sent them,
// and the Agent they pick there for the work they hand in through it. For a source with its own MCP Server, Orqestra keeps that server,
// and the User's Connection to it links the account instead (/api/connections).

const notFound = { errors: { "": { code: "not_found" as const } } };

/** Refuses a route of another kind of install than the source's. */
const only = (applies: boolean) =>
	applies ? undefined : status(404, notFound);

export const integrationRoutes = (
	signedIn: SignedIn,
	agents: Pick<Agents, "current">,
	{
		orqestraUrl,
		fetch,
		sources = served,
	}: { orqestraUrl: string; fetch?: Fetch; sources?: WorkSource[] },
) => {
	// a guard of its own for each: one derive of an instance also guards the routes before it
	const ofKind = () =>
		new Elysia({ prefix: "/:kind" }).use(signedIn).derive(({ params }) => {
			const source = sources.find((s) => s.kind === params.kind);
			return source ? { source } : status(404, notFound);
		});
	return new Elysia()
		.use(
			new Elysia({ prefix: "/integrations" })
				.use(signedIn)
				.derive(signedInOnly)
				// every source the Admin has enabled, whether its app is installed, and the account the User linked in it: the Connections
				// page's; an Admin's console also gets the disabled ones, marked
				.get("/", async ({ user }) =>
					(
						await Promise.all(
							sources.map(async (source) => ({
								kind: source.kind,
								name: source.name,
								install: source.install.mode,
								proof: source.proof.mode,
								// its own MCP Server's id, whose Connection is the account's proof
								mcp: source.mcp ? source.kind : null,
								enabled: await enabledIn(source),
								workspace: await installedIn(source),
								account: await accountOf(source, user.id),
							})),
						)
					).filter((i) => i.enabled || user.admin),
				)
				// whom a private link the app sent links, for the User to confirm: opening it links nobody, since a mail's link scanner opens it first
				.get(
					"/link",
					({ query }) => {
						const sent = linkedBy(query.link);
						const source = sent && sources.find((s) => s.kind === sent.kind);
						return sent && source
							? { kind: sent.kind, integration: source.name, name: sent.name }
							: status(422, {
									errors: { link: { code: "link_invalid" as const } },
								});
					},
					{ query: z.object({ link: z.string() }) },
				)
				// a private link the app sent, confirmed by the User signed in
				.post(
					"/link",
					async ({ user, body }) => {
						const kind = await finishLink(user.id, body.link);
						return kind
							? { linked: kind }
							: status(422, {
									errors: { link: { code: "link_invalid" as const } },
								});
					},
					{ body: z.object({ link: z.string() }) },
				),
		)
		.use(
			ofKind()
				// the Integration sends both back here: a User linking their account, on to the Connections page; an Admin installing, on to the console
				.get("/callback", async ({ source, user, request, redirect }) => {
					const query = new URL(request.url).searchParams;
					if (accountState(source, query.get("state"))) {
						const error = user
							? await finishAccount(source, user.id, query, {
									orqestraUrl,
									fetch,
								})
							: "state_invalid";
						const to = new URLSearchParams(
							error ? { error } : { linked: source.kind },
						);
						return redirect(`/connections?${to}`, 302);
					}
					if (!user?.admin) return adminOnly({ user });
					const error = await finishInstallation(source, query, {
						orqestraUrl,
						fetch,
					});
					return redirect(
						error
							? `/console/${source.kind}?error=${error}`
							: `/console/${source.kind}`,
						302,
					);
				}),
		)
		.use(
			ofKind()
				// the Integration's own setup callback (GitHub's Setup URL): the Admin installing the app is sent back here with its
				// Installation ID, which is recorded against the fields they saved
				.get("/setup", async ({ source, user, request, redirect }) => {
					if (!user?.admin) return adminOnly({ user });
					const error = await registerInstallation(
						source,
						new URL(request.url).searchParams,
						{ fetch },
					);
					return redirect(
						error
							? `/console/${source.kind}?error=setup_${error}`
							: `/console/${source.kind}`,
						302,
					);
				}),
		)
		.use(
			ofKind()
				.derive(signedInOnly)
				// whether the app is installed, and the account the User linked
				.get("/account", async ({ source, user }) => ({
					installed: !!(await installedIn(source)),
					account: await accountOf(source, user.id),
				}))
				// the URL to send the User to, to authorize as themselves; none for a source whose people prove themselves by a link, or by connecting its own MCP Server
				.post("/account", async ({ source, user }) => {
					const url = await startAccount(source, user.id, orqestraUrl);
					return url ? { url } : status(404, notFound);
				})
				// the Agent that opens the Conversations of the work the User hands in through their account; null for the default Agent
				.put(
					"/account",
					async ({ source, user, body: { agentId } }) => {
						const notPickable = status(422, {
							errors: { agentId: { code: "not_found" as const } },
						});
						if (
							agentId !== null &&
							!(await agents.current()).agents.some(
								(a) => a.id === agentId && a.pickable,
							)
						)
							return notPickable;
						const refused = await setAccountAgent(source, user.id, agentId);
						if (refused === "account_missing") return status(404, notFound);
						if (refused === "agent_missing") return notPickable;
						return { agentId };
					},
					{ body: z.object({ agentId: z.string().min(1).nullable() }) },
				)
				.delete("/account", async ({ source, user }) => {
					await unlinkAccount(source, user.id);
					return null;
				}),
		)
		.use(
			ofKind()
				.derive(adminOnly)
				// whether Users see it and its events are taken; disabling it keeps its credentials and every account
				.put(
					"/enabled",
					async ({ source, body: { enabled } }) => {
						await setEnabled(source, enabled);
						return { enabled };
					},
					{ body: z.object({ enabled: z.boolean() }) },
				)
				.get(
					"/",
					async ({ source }) =>
						only(source.install.mode === "oauth") ?? {
							installation: await installationStatus(source),
							enabled: await enabledIn(source),
							accounts: await linkedAccounts(source),
							setup: setup(source, orqestraUrl),
						},
				)
				// once the credentials are saved, the URL to send the Admin to
				.post(
					"/",
					async ({ source, body }) =>
						only(source.install.mode === "oauth") ??
						saved(await startInstallation(source, body, orqestraUrl, fetch)),
					{ body: installationInput },
				)
				// a credentials install: the fields the Admin enters, a secret one only as whether it is set, and the workspace they are for
				.get(
					"/credentials",
					async ({ source }) =>
						only(source.install.mode === "credentials") ?? {
							name: source.name,
							...(await credentialsStatus(source)),
							enabled: await enabledIn(source),
							accounts: await linkedAccounts(source),
							setup: setup(source, orqestraUrl),
						},
				)
				.put(
					"/credentials",
					async ({ source, body }) =>
						only(source.install.mode === "credentials") ??
						saved(await saveCredentials(source, body, { fetch })),
					{ body: credentialsInput },
				),
		);
};

/** What the Admin does in the source's Integration, each path of Orqestra's to paste there as its absolute URL. */
const setup = (source: WorkSource, orqestraUrl: string) =>
	source.setup.map(({ copy, ...step }) => ({
		...step,
		copy: copy?.map((value) =>
			value.startsWith("/") ? new URL(value, orqestraUrl).href : value,
		),
	}));

// Each webhook source's webhook, signed with its webhook secret rather than signed in: it only queues the event for the worker, since
// Linear counts a delivery that takes over 5 seconds as failed; while the Admin has it disabled, it answers 200 and drops the event
export const integrationWebhooks = (sources = served) =>
	new Elysia().post(
		"/:kind/webhook",
		async ({ params, request, status }) => {
			const source = sources.find((s) => s.kind === params.kind);
			const event =
				source &&
				(await webhookEvent(source, await request.text(), request.headers));
			if (event === undefined)
				return status(401, { errors: { signature: { code: "invalid" } } });
			if (event && source) await queueEvent(source, event);
			return status(200, null);
		},
		// the signature is over the raw body
		{ parse: "none" },
	);
