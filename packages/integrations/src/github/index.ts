// GitHub as an Integration: a GitHub App the Admin registers and installs on an account, mentioned as `@<slug>` in an issue or a pull
// request, which answers there in a comment. https://docs.github.com/en/apps, https://docs.github.com/en/webhooks
// Only how work is handed in and answered: the Agent's own git and GitHub tools are the GitHub MCP Server.
// The App's repository permissions: Issues and Pull requests read and write (comments, reactions), Metadata read (who may write), and
// Contents read, or write when the Agent's GitHub MCP Connection, a user token of this app, pushes branches. Its webhook events: Issues,
// Issue comment (a pull request's too), Pull request review, and Pull request review comment.
// Handed in as claude-code-action and OpenHands take it: a new comment, review or issue that mentions the app, or an issue given the
// installation's `label`. Not by assigning an issue, which GitHub allows only to people, not to an ordinary App.
// shortcut: GitHub does not redeliver a delivery Orqestra failed to take; a scheduled job could list the app's failed ones
// (GET /app/hook/deliveries) and redeliver them (POST /app/hook/deliveries/{id}/attempts). Build it once deliveries are seen lost.
import { createHmac, createSign, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type {
	Credentials,
	Fetch,
	GitHost,
	SessionEvent,
	WorkSource,
} from "../ports.ts";

const API = "https://api.github.com";

/** GitHub's Git Host, which its App token and a person's MCP Connection token both sign in to. */
const GIT: GitHost = {
	host: "github.com",
	username: "x-access-token",
	tokenEnv: "GH_TOKEN",
};

/** The most GitHub takes in a comment's body. */
const MAX_BODY = 65_536;
const TRUNCATED =
	"\n\n[Cut short: longer than GitHub shows. The whole of it is in the Conversation in Orqestra.]";

// an issue or a pull request, as either event names it
const thread = z.object({
	number: z.number(),
	title: z.string(),
	body: z.string().nullish(),
	html_url: z.string(),
});
// only the fields Orqestra reads; the rest of the payload is ignored
const delivery = z.object({
	action: z.string(),
	issue: thread.optional(),
	pull_request: thread.optional(),
	comment: z.object({ id: z.number(), body: z.string() }).optional(),
	review: z.object({ body: z.string().nullish() }).optional(),
	label: z.object({ name: z.string() }).optional(),
	installation: z.object({ id: z.number() }),
	repository: z.object({ full_name: z.string() }),
	sender: z.object({ id: z.number(), login: z.string(), type: z.string() }),
});

/**
 * What a person wrote, cleared of what GitHub does not show them but the Agent would read: HTML comments, invisible and control
 * characters, image alt text and hidden HTML attributes (claude-code-action's sanitizer.ts).
 */
const sanitize = (text: string) =>
	text
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(
			// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this strips
			/[\u200B-\u200D\uFEFF\u00AD\u202A-\u202E\u2066-\u2069\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g,
			"",
		)
		.replace(/!\[[^\]]*\](?=[([])/g, "![]")
		.replace(
			/\s(?:alt|title|aria-label|placeholder|data-[\w-]+)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
			"",
		);

/** One request to GitHub's REST API: its JSON, null when it has no body; throws on an HTTP error. */
async function rest(
	fetch: Fetch,
	authorization: string,
	path: string,
	{ method = "GET", body }: { method?: string; body?: unknown } = {},
): Promise<unknown> {
	const response = await fetch(`${API}${path}`, {
		method,
		headers: {
			authorization,
			accept: "application/vnd.github+json",
			"x-github-api-version": "2022-11-28",
			...(body !== undefined && { "content-type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) {
		const body = (await response.json().catch(() => undefined)) as
			| { message?: unknown }
			| undefined;
		const message =
			typeof body?.message === "string" ? `: ${body.message}` : "";
		throw new Error(
			`GitHub's ${method} ${path} answered ${response.status}${message}`,
		);
	}
	return response.status === 204 ? null : response.json();
}

/** A PEM key with its lines as OpenSSL takes them: one pasted through a one-line field has its line breaks turned into spaces. */
function pem(key: string) {
	const begin = /-----BEGIN ([A-Z0-9 ]+)-----/.exec(key);
	if (!begin) return key;
	const header = begin[0];
	const end = `-----END ${begin[1]}-----`;
	const bodyStart = begin.index + header.length;
	const endAt = key.indexOf(end, bodyStart);
	if (endAt < 0) return key;
	const body = key.slice(bodyStart, endAt).replace(/\s+/g, "");
	const lines = body.match(/.{1,64}/g) ?? [];
	return [header, ...lines, end].join("\n");
}

/** The app's own JWT (RS256), which GitHub takes for 10 minutes at most: issued a minute back and ended a minute early, for clock drift. */
function appJwt({ appId, privateKey }: Credentials, now = Date.now()) {
	const s = Math.floor(now / 1000);
	const part = (o: object) =>
		Buffer.from(JSON.stringify(o)).toString("base64url");
	const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: s - 60, exp: s + 540, iss: appId })}`;
	return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(pem(privateKey), "base64url")}`;
}

const installation = ({ installationId }: Credentials) =>
	`/app/installations/${encodeURIComponent(installationId)}`;

/** `@<slug>` after a space or the start and before one or punctuation, as claude-code-action matches its trigger phrase. */
const mentionOf = (slug: string) =>
	`(^|\\s)@${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\s.,!?;:]|$)`;

/** The repository and the issue or pull request number a session's id names. */
const sessionOf = (id: string) => {
	const [, repo, number] = /^(.+)#(\d+)$/.exec(id) ?? [];
	if (!repo) throw new Error(`Not a GitHub session: ${id}`);
	return { repo, number };
};

export const github: WorkSource = {
	kind: "github",
	name: "GitHub",
	setup: [
		{
			text: "Register a GitHub App on the account or organization whose repositories it works in (Settings → Developer settings → GitHub Apps → New GitHub App).",
			url: "https://github.com/settings/apps/new",
		},
		{
			text: "Add this as its callback URL: each User connects their GitHub account through it.",
			copy: ["/api/connections/callback"],
		},
		{
			text: "Keep its webhook active, set this as the webhook URL and choose a webhook secret.",
			copy: ["/api/github/webhook"],
		},
		{
			text: "Under Post installation, set this as its Setup URL (tick Redirect on update to record repository changes too): when the app is installed, GitHub sends its Installation ID here and Orqestra records it.",
			copy: ["/api/github/setup"],
		},
		{
			text: "Under repository permissions give Issues and Pull requests read and write, Metadata read, and Contents read (read and write lets the Agent push branches); subscribe to the events Issues, Issue comment, Pull request review and Pull request review comment.",
		},
		{
			text: "Create it, generate a private key and a client secret, enter them below and save, then install it on that account and pick the repositories.",
		},
	],
	install: {
		mode: "credentials",
		fields: [
			{
				name: "appId",
				label: "App ID",
				hint: "On the app's General settings page.",
				secret: false,
			},
			{
				name: "privateKey",
				label: "Private key",
				hint: "The whole .pem file you generated.",
				secret: true,
				multiline: true,
			},
			{ name: "webhookSecret", label: "Webhook secret", secret: true },
			{ name: "clientId", label: "Client ID", secret: false },
			{ name: "clientSecret", label: "Client secret", secret: true },
			{
				name: "slug",
				label: "App slug",
				hint: "The name in the app's address, github.com/apps/<slug>: people hand it work by mentioning @<slug>.",
				secret: false,
			},
			{
				name: "label",
				label: "Issue label",
				hint: "An issue given this label is handed to the Agent too; leave blank to take mentions only.",
				secret: false,
				optional: true,
			},
		],
		// the Admin does not enter the installation: GitHub's Setup URL sends its id here when the app is installed or updated
		installationField: "installationId",
		registration(query) {
			const action = query.get("setup_action");
			const id = query.get("installation_id");
			return (action === "install" || action === "update") &&
				id &&
				/^\d+$/.test(id)
				? id
				: undefined;
		},
		// another App's id has installations of its own
		appFields: ["appId"],

		// an installation access token lasts an hour
		async token(credentials, fetch) {
			const { token, expires_at } = z
				.object({ token: z.string(), expires_at: z.string() })
				.parse(
					await rest(
						fetch,
						`Bearer ${appJwt(credentials)}`,
						`${installation(credentials)}/access_tokens`,
						{ method: "POST" },
					),
				);
			return { accessToken: token, expiresAt: Date.parse(expires_at) };
		},

		// the account it is installed on, which only the app's own key and the installation's id together reach
		async workspace({ credentials }, fetch) {
			const { account } = z
				.object({ account: z.object({ login: z.string() }) })
				.parse(
					await rest(
						fetch,
						`Bearer ${appJwt(credentials)}`,
						installation(credentials),
					),
				);
			return account.login;
		},
	},

	ingress: {
		mode: "webhook",
		// `X-Hub-Signature-256` is `sha256=` and the hex HMAC-SHA256 of the raw body with the webhook secret.
		// shortcut: GitHub signs no timestamp, so a captured delivery replays at will; the job id (`X-GitHub-Delivery`, kept by a
		// redelivery) drops a redelivery, not a replay. Keep the webhook secret per deployment; nothing better exists until GitHub signs a time.
		event(rawBody, headers, webhookSecret, _now, credentials) {
			const signature = headers.get("x-hub-signature-256");
			if (!signature) return undefined;
			const expected = Buffer.from(
				`sha256=${createHmac("sha256", webhookSecret).update(rawBody).digest("hex")}`,
			);
			const given = Buffer.from(signature);
			if (expected.length !== given.length || !timingSafeEqual(expected, given))
				return undefined;
			let payload: unknown;
			try {
				payload = JSON.parse(rawBody);
			} catch {
				return undefined;
			}
			const id = headers.get("x-github-delivery");
			const { slug, label: trigger, installationId } = credentials;
			const parsed = delivery.safeParse(payload);
			if (!id || !slug || !parsed.success) return null;
			const { action, issue, pull_request, comment, review, label } =
				parsed.data;
			const { installation, repository, sender } = parsed.data;
			// one App sends every installation's deliveries to the one webhook URL
			if (String(installation.id) !== installationId) return null;
			// people only: the app's own answers, or any bot's, never start another session
			if (
				sender.type !== "User" ||
				sender.login.toLowerCase() === `${slug}[bot]`.toLowerCase()
			)
				return null;
			const thread = issue ?? pull_request;
			const on = `${headers.get("x-github-event")}.${action}`;
			// what was newly written that may mention the app; never an edit, which would hand the same work in again
			const written =
				on === "issue_comment.created" ||
				on === "pull_request_review_comment.created"
					? comment?.body
					: on === "pull_request_review.submitted"
						? (review?.body ?? "")
						: on === "issues.opened" && thread
							? `${thread.title}\n${thread.body ?? ""}`
							: undefined;
			const labeled =
				on === "issues.labeled" &&
				!!trigger &&
				label?.name.toLowerCase() === trigger.toLowerCase();
			if (!thread || (written === undefined && !labeled)) return null;
			const said = sanitize(written ?? "");
			const at = mentionOf(slug);
			if (!labeled && !new RegExp(at, "i").test(said)) return null;
			const scope = repository.full_name;
			const asked = comment ?? review;
			return {
				// the core uses the id only as the job id, so it carries the path `accept` reacts at, after the delivery's own id
				id: `${id}/${comment ? `${issue ? "issues" : "pulls"}/comments/${comment.id}` : `issues/${thread.number}`}`,
				sessionId: `${scope}#${thread.number}`,
				// the core opens a session for a comment on an issue it has none for
				action: asked ? "prompted" : "created",
				from: { id: String(sender.id), name: sender.login },
				issue: {
					identifier: `${scope}#${thread.number}`,
					title: sanitize(thread.title),
					description: thread.body ? sanitize(thread.body) : null,
					url: thread.html_url,
				},
				scope,
				shared: true,
				// an opened or labeled issue's own body is the prompt, already its description
				text: asked
					? said.replace(new RegExp(`${at}[ \\t]*`, "gi"), "$1").trim()
					: null,
				stop: new RegExp(`${at}\\s+stop(?![\\w-])`, "i").test(said),
			} satisfies SessionEvent;
		},
	},

	// Only someone who may write to the repository hands the app work, as claude-code-action and OpenHands check. GitHub's
	// `permission` folds maintain into write and triage into read. No fallback to organization membership, which grants no write.
	async accept({ token }, { id, sessionId, from }, fetch) {
		const { repo } = sessionOf(sessionId);
		if (!from) return "No GitHub user handed this in.";
		const { permission } = z
			.object({ permission: z.string() })
			.parse(
				await rest(
					fetch,
					`Bearer ${token}`,
					`/repos/${repo}/collaborators/${encodeURIComponent(from.name)}/permission`,
				),
			);
		if (permission !== "admin" && permission !== "write")
			return `${from.name} needs write access to ${repo} to hand work to the app.`;
		// 👀 on the comment, else on the issue or pull request: a review takes no reaction
		await rest(
			fetch,
			`Bearer ${token}`,
			`/repos/${repo}/${id.slice(id.indexOf("/") + 1)}/reactions`,
			{ method: "POST", body: { content: "eyes" } },
		);
		return undefined;
	},

	proof: {
		mode: "oauth",
		authorizeUrl: "https://github.com/login/oauth/authorize",
		tokenUrl: "https://github.com/login/oauth/access_token",
		// a GitHub App's user authorization takes no scope: its token reaches what the app's permissions and the person's own allow
		scope: "",

		async account(accessToken, fetch) {
			const { id, login } = z
				.object({ id: z.number(), login: z.string() })
				.parse(await rest(fetch, `Bearer ${accessToken}`, "/user"));
			// the id a webhook's `sender` names them by
			return { id: String(id), name: login };
		},

		// ends this token only: the person's other tokens of the app, such as their GitHub MCP Connection's, stay
		async revoke(accessToken, client, fetch) {
			await rest(
				fetch,
				`Basic ${Buffer.from(`${client.id}:${client.secret}`).toString("base64")}`,
				`/applications/${encodeURIComponent(client.id)}/token`,
				{ method: "DELETE", body: { access_token: accessToken } },
			);
		},
	},

	// GitHub's own MCP Server takes the App's user token, which also signs git in to github.com in the person's Sandbox
	mcp: {
		url: "https://api.githubcopilot.com/mcp/",
		git: GIT,
	},

	// a shared Integration Session's Sandbox acts as the App for the session's repository only, with just what repository work needs
	async sessionGit({ credentials }, sessionId, fetch) {
		const { repo } = sessionOf(sessionId);
		const repository = repo.slice(
			repo.includes("/") ? repo.indexOf("/") + 1 : 0,
		);
		const { token, expires_at } = z
			.object({ token: z.string(), expires_at: z.string() })
			.parse(
				await rest(
					fetch,
					`Bearer ${appJwt(credentials)}`,
					`${installation(credentials)}/access_tokens`,
					{
						method: "POST",
						body: {
							repositories: [repository],
							permissions: {
								contents: "write",
								pull_requests: "write",
								issues: "read",
							},
						},
					},
				),
			);
		return { git: GIT, token, expiresAt: Date.parse(expires_at) };
	},

	async post({ token }, sessionId, { type, body }, fetch) {
		// GitHub has no status to show work under way, and a comment per thought buries the thread: `accept`'s 👀 says it heard
		if (type === "thought") return;
		const { repo, number } = sessionOf(sessionId);
		await rest(
			fetch,
			`Bearer ${token}`,
			`/repos/${repo}/issues/${number}/comments`,
			{
				method: "POST",
				body: {
					body:
						body.length <= MAX_BODY
							? body
							: // leaving no half of a surrogate pair at the cut
								body
									.slice(0, MAX_BODY - TRUNCATED.length)
									.replace(/[\uD800-\uDBFF]$/, "") + TRUNCATED,
				},
			},
		);
	},

	// its issue or pull request, the repository it works in, and the comment that asked
	firstMessage: (event) =>
		[
			event.issue &&
				`GitHub ${event.issue.identifier}: ${event.issue.title}\n${event.issue.url}`,
			`Repository: ${event.scope}`,
			event.issue?.description,
			event.text,
		]
			.filter(Boolean)
			.join("\n\n"),
};
