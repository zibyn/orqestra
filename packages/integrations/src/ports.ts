// What each kind of outside system offers Orqestra, which the capability packages type against; each adapter directory
// implements one of these for its system. Clients only: no capability's rules.

import type { IntegrationKind } from "@orqestra/db/schema";

export type { IntegrationKind };

export type Fetch = (
	input: string | URL,
	init?: RequestInit,
) => Promise<Response>;

export interface SearchResult {
	title: string;
	url: string;
	snippet: string;
}

/** A Search Provider (tavily, firecrawl, deepseek): only the parameters all of them share. */
export interface SearchClient {
	search(
		query: string,
		count: number,
		signal?: AbortSignal,
	): Promise<SearchResult[]>;
	/** One page as Markdown; throws when it has none. */
	scrape(url: string, signal?: AbortSignal): Promise<string>;
}

/** A Document Parser (mineru): a document turned into Markdown. */
export interface ParserClient {
	/** The file's Markdown, polling until the parser is done or `signal` aborts; `pages` like "1-10" or "2,4-6", all by default. */
	parse(
		file: { name: string; bytes: Uint8Array<ArrayBuffer>; pages?: string },
		signal: AbortSignal,
	): Promise<string>;
}

export type SandboxState =
	| "pending"
	| "provisioning"
	| "ready"
	| "stopping"
	| "stopped"
	| "deleting"
	| "deleted"
	| "failed";

/** A Sandbox's caller-chosen egress mode; non-open modes need a node enforcing egress. */
export type SandboxEgress =
	| { mode: "open" }
	| { mode: "none" }
	| { mode: "allowlist"; allow: string[] };

/** The fields Orqestra reads; orrery sends more. */
export interface Sandbox {
	id: string;
	state: SandboxState;
	/** Why it stopped or failed, e.g. `quota_exceeded`, `runtime_lost`. */
	cause: string | null;
	labels?: Record<string, string>;
	egress?: SandboxEgress;
	/** RFC 3339 creation time when the Provider reports it. */
	createdAt?: string;
}

export interface CreateSandbox {
	name?: string;
	labels?: Record<string, string>;
	/** A Template name or TemplateVersion id; omitted: orrery's default Platform Template. */
	template?: string;
	cpu: number;
	memory: number;
	/** Seconds idle before orrery stops it; 0 never. orrery's default is 900. */
	idle_stop?: number;
	/** Omitted means open; a non-open mode is placed only on a node enforcing egress. */
	egress?: SandboxEgress;
}

export interface SandboxListQuery {
	/** `key=value` of a label the Sandboxes carry. */
	label?: string;
	state?: SandboxState;
	cursor?: string;
	limit?: number;
}

export interface ExecRequest {
	/** Not run through a shell. */
	argv: string[];
	env?: Record<string, string>;
	/** ENV_NAME to the name of a Secret of the Sandbox's owner; orrery resolves it, so the value is never sent here. */
	secrets?: Record<string, string>;
	/** Relative to /workspace. */
	cwd?: string;
	/** Seconds; omitted means no limit. */
	timeout?: number;
	/** Written once, then closed. */
	stdin?: string;
}

export interface Exec {
	id: string;
	state: "pending" | "running" | "canceling" | "finished";
	/** Set once finished; `cause` is `exited`, `canceled`, `timed_out`, `oom_killed`, `start_failed`, … */
	result: { cause: string; exit_code?: number; signal?: number } | null;
	log_truncated: boolean;
}

/** One frame of an Exec's output; `data` is base64 when `encoding` says so (invalid UTF-8). */
export interface Frame {
	seq: number;
	stream: "stdout" | "stderr" | "truncated";
	data: string;
	encoding?: "base64";
}

type Opts = { signal?: AbortSignal };

/** The Sandbox Provider (orrery, docs/spec/api.md §3–§5): Sandboxes, the commands run in them, and their Workspace files. */
export interface SandboxClient {
	/** The User the API Token belongs to. */
	me(o?: Opts): Promise<{ id: string; name: string }>;
	/** Creates or overwrites a Secret of the API Token's User; orrery never gives its value back. */
	putSecret(name: string, value: string, o?: Opts): Promise<void>;
	/** Deletes a Secret of the API Token's User; `not_found` when it does not exist. */
	deleteSecret(name: string, o?: Opts): Promise<void>;

	/** Returns it `pending`; with no `workspace` orrery makes a temporary one, deleted with it. */
	createSandbox(request: CreateSandbox, o?: Opts): Promise<Sandbox>;
	/** Sandboxes of the Provider's User, optionally filtered; pages by `nextCursor`. */
	listSandboxes(
		query?: SandboxListQuery,
		o?: Opts,
	): Promise<{ items: Sandbox[]; nextCursor?: string }>;
	/** `waitFor` long-polls up to 60 seconds, then answers the current state. */
	getSandbox(
		sandbox: string,
		o?: Opts & { waitFor?: SandboxState },
	): Promise<Sandbox>;
	/** Back to `pending`; its Workspace files are kept. */
	startSandbox(sandbox: string, o?: Opts): Promise<Sandbox>;
	/** Cancels its Execs, then deletes it with its temporary Workspace. */
	deleteSandbox(sandbox: string, o?: Opts): Promise<Sandbox>;

	/** Fails with `conflict` unless the Sandbox is `ready`. */
	createExec(sandbox: string, request: ExecRequest, o?: Opts): Promise<Exec>;
	getExec(exec: string, o?: Opts): Promise<Exec>;
	cancelExec(exec: string, o?: Opts): Promise<Exec>;
	/** One page of output past `after` (0: from the start; next: `frameEnd` of the last frame); empty once caught up. */
	execOutput(exec: string, after?: number, o?: Opts): Promise<Frame[]>;

	// Workspace files: `path` is relative to /workspace; the Sandbox must be `ready`
	/** A directory's entries; `not_found` when it does not exist. */
	listFiles(
		sandbox: string,
		path: string,
		o?: Opts,
	): Promise<{ name: string; type: string }[]>;
	readFile(
		sandbox: string,
		path: string,
		o?: Opts,
	): Promise<Uint8Array<ArrayBuffer>>;
	/** A file's bytes as they arrive, and its size when orrery sends one: for files too large to hold in memory. */
	openFile(
		sandbox: string,
		path: string,
		o?: Opts,
	): Promise<{ body: ReadableStream<Uint8Array>; size: number | undefined }>;
	/** Written to a temporary file, then renamed over `path`; one that fails midway leaves nothing. `data` is bytes, or a stream sent as it is read. */
	writeFile(
		sandbox: string,
		path: string,
		data: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>,
		o?: Opts,
	): Promise<void>;
	/** Unpacks a tar into `path`. */
	uploadArchive(
		sandbox: string,
		path: string,
		tar: Uint8Array<ArrayBuffer>,
		o?: Opts,
	): Promise<void>;
}

/**
 * Where in the Integration the work was handed in, when `scope` alone cannot say it: a document comment names the document its
 * token belongs to and the comment thread it continues, so the Agent can read and write the document with the Integration's tools.
 */
export type SurfaceContext = {
	kind: "doc-comment";
	/** The document's token, which the Integration's document tools take. */
	docToken: string;
	/** The root comment the reply belongs to; a whole-document comment is its own root. */
	commentId: string;
	/** True for a whole-document comment, which has no reply thread. */
	whole: boolean;
};

/** An Integration Session started (`created`: the app was delegated an issue, mentioned or written to), prompted again, or asked to start afresh (`reset`, a chat's `/new`), as the worker acts on it. */
export type SessionEvent = {
	/** One per session start or prompt: a redelivery is the same job. */
	id: string;
	/** Everything `post` needs to answer into the session, such as a chat's id; stable for the session's life. */
	sessionId: string;
	action: "created" | "prompted" | "reset";
	/** Who started the session, or wrote the prompt, by the Integration's own user id (their Integration Account); null for a session no person started. */
	from: { id: string; name: string } | null;
	issue: {
		identifier: string;
		title: string;
		description: string | null;
		url: string;
	} | null;
	/** Where in the Integration the work was handed in (a Linear team's key, a repository, a chat, a document), which the Admin maps to a repository; null when nowhere. */
	scope: string | null;
	/** The shape of that place, when the source can say more than `scope` does. */
	context?: SurfaceContext;
	/** People other than the sender read what is posted into the session: an issue, a group chat. */
	shared: boolean;
	/** The comment that mentioned the app, the message, or the prompt. */
	text: string | null;
	/** The prompt asks the agent to stop. */
	stop: boolean;
};

/**
 * What the app posts into a session as itself, its body Markdown: a thought, shown as the agent at work; a response, which completes
 * the turn; an elicitation, which waits for the person's answer; or an error. A source shows each as it can, or not at all.
 */
export type Activity = {
	type: "thought" | "response" | "elicitation" | "error";
	body: string;
	/** A private Conversation link, constructed by the worker from its configured URL, never from model content. */
	conversationUrl?: string;
	/**
	 * Why the session could not act for its sender, when no Conversation was opened or the sender does not own it: a source posting to
	 * a shared place says so plainly instead of implying a question waits in a Conversation that does not exist.
	 */
	gate?: "account" | "owner";
};

/** An installation's own secrets and settings, by the names its source's `fields` give. */
export type Credentials = Record<string, string>;

/** What a source acts as the app with: its access token (empty when it has none) and the installation's Credentials ({} for OAuth). */
export type Auth = { token: string; credentials: Credentials };

/** An OAuth client's id and secret: the installation's own, or for a credentials install the fields its `oauthClient` names. */
export type OAuthClient = { id: string; secret: string };

/** The app installs by the workspace admin approving it through OAuth as the app (Linear). */
export type OAuthInstall = {
	mode: "oauth";
	/** Its OAuth authorization endpoint, with the scope and any further parameters it asks for. */
	authorize: { url: string; scope: string; params?: Record<string, string> };
	/** Its OAuth token endpoint, which takes a form (RFC 6749) and answers JSON. */
	tokenUrl: string;
	/** The name of the workspace an access token is for. */
	workspace(accessToken: string, fetch: Fetch): Promise<string>;
};

/** The app installs by the Admin entering what the Integration gave them (an app id and secret, a mailbox's account). */
export type CredentialsInstall = {
	mode: "credentials";
	/**
	 * What the Admin enters, in order, labelled and hinted at in English (the web translates them by key); a secret one is never sent back
	 * to the browser, an optional one may be left blank.
	 */
	fields: {
		name: string;
		label: string;
		hint?: string;
		secret: boolean;
		optional?: boolean;
		/** A text area rather than a one-line field, for a value that spans lines such as a PEM key. */
		multiline?: boolean;
	}[];
	/** The fields that are the app's OAuth client, which people authorize as themselves through; omitted: `clientId` and `clientSecret`. */
	oauthClient?: { id: string; secret: string };
	/**
	 * The credentials field the app's installation is kept in (GitHub's `installationId`), which the Admin does not enter: the
	 * Integration reports it to its setup callback (`registration`). Until it is set the other fields are saved but the app is not
	 * installed, and saving different values for `appFields` forgets it, so the new app registers its installation in turn.
	 */
	installationField?: string;
	/** What the Integration's setup callback reports for `installationField`: its value, or undefined for a callback it does not take. */
	registration?(query: Pick<URLSearchParams, "get">): string | undefined;
	/** Fields that identify the app (GitHub: `appId`): a save that changes one forgets the installation `registration` recorded. */
	appFields?: readonly string[];
	/** An access token traded for the credentials, cached until `expiresAt` (ms since the epoch); none for a source that needs no token. */
	token?(
		credentials: Credentials,
		fetch: Fetch,
	): Promise<{ accessToken: string; expiresAt: number }>;
	/** The workspace's name, checking the credentials work; throws when they do not. */
	workspace(auth: Auth, fetch: Fetch): Promise<string>;
};

/** The Integration pushes events to Orqestra's webhook, signed with the installation's webhook secret (Linear, GitHub). */
export type WebhookIngress = {
	mode: "webhook";
	/**
	 * A webhook request's event, when the webhook secret signed it and it is fresh at `now`: undefined otherwise, null for a genuine one
	 * Orqestra does not act on. `credentials` are the installation's ({} for OAuth), such as the app's own name to tell a mention by.
	 */
	event(
		rawBody: string,
		headers: Headers,
		webhookSecret: string,
		now: number,
		credentials: Credentials,
	): SessionEvent | null | undefined;
};

/** Orqestra holds a connection open to the Integration, which pushes events down it (Feishu's and WeCom's long connections, IMAP IDLE). */
export type StreamIngress = {
	mode: "stream";
	/** The Integration allows one connection per installation (WeCom), or each costs (an IMAP mailbox): only the worker holding the installation's lock connects. */
	exclusive: boolean;
	/**
	 * Connects as the app and calls `onEvent` with each event, the connection's next only once it resolves; reconnects by itself and
	 * resolves once `signal` aborts. Throws when the credentials are refused. Each worker holds one, unless `exclusive`: the queue's job
	 * id drops an event two of them got.
	 */
	connect(
		auth: () => Promise<Auth>,
		onEvent: (event: SessionEvent) => Promise<void>,
		signal: AbortSignal,
		/** What the connection last got to (an IMAP cursor), kept with the installation; null until first saved. */
		state: {
			load(): Promise<string | null>;
			save(value: string): Promise<void>;
		},
	): Promise<void>;
};

/** A person proves who they are by authorizing as themselves through the app's OAuth client (Linear, GitHub). */
export type OAuthProof = {
	mode: "oauth";
	authorizeUrl: string;
	tokenUrl: string;
	/** The scope a person authorizes as themselves with, so Orqestra learns which of the tool's users they are, and the Tools of its MCP Server work. */
	scope: string;
	/** Its token revocation endpoint (RFC 7009), which revokes a Connection to its MCP Server; none: it has none. */
	revocationUrl?: string;
	/** The user an access token a person authorized is for, by the id the tool's events name them with. */
	account(
		accessToken: string,
		fetch: Fetch,
	): Promise<{ id: string; name: string }>;
	/** Revokes an access token: one only authorized to learn its account, once that is known, or an ended Connection's. */
	revoke(accessToken: string, client: OAuthClient, fetch: Fetch): Promise<void>;
};

/** A person proves who they are by opening a link the app sent where only they read it (a direct message, a reply mail). */
export type PrivateLinkProof = {
	mode: "private-link";
	/** Sends `body` to the person alone, as the app. */
	tell(
		auth: Auth,
		person: { id: string; name: string },
		body: string,
		fetch: Fetch,
	): Promise<void>;
};

/** A Git Host: git signs in to `host` as `username` with the token in `tokenEnv`, which `gh` and other tools read too. */
export type GitHost = { host: string; username: string; tokenEnv: string };

/** A scoped Git credential an Integration mints as itself for a shared Integration Session, and when it expires (ms since the epoch). */
export type SessionGit = { git: GitHost; token: string; expiresAt: number };

/**
 * An MCP Server of the Integration's own, which its app's OAuth client authorizes a person for: Orqestra keeps it as the `mcp_server`
 * row of id = kind, signed in to through `proof`, so the person's one Connection to it is also their Integration Account's proof.
 */
export type SourceMcp = {
	url: string;
	/** Sent by every User, beside their token. */
	headers?: Record<string, string>;
	/** The header a person's token goes in, bare; omitted: `Authorization: Bearer`. */
	tokenHeader?: string;
	/** A Git Host: git signs in to `host` as `username` with the person's token, which their Sandbox commands find in `tokenEnv`. */
	git?: GitHost;
};

/**
 * One step of what the Admin does in the Integration to set Orqestra's app up, in English (the web translates it by key): a page of the
 * Integration's to do it on, and what to paste there, a path starting with `/` being Orqestra's own, sent as its absolute URL.
 */
export type SetupStep = { text: string; url?: string; copy?: string[] };

/**
 * A system where people hand work to Orqestra's app: it installs the app, pushes sessions in, and takes the app's activities back.
 * Each kind's directory implements it; the Integration Installation and Integration Session are generic.
 */
export interface WorkSource {
	kind: IntegrationKind;
	/** The tool's name, as messages and logs say it. */
	name: string;
	install: OAuthInstall | CredentialsInstall;
	/** What the Admin does in the Integration, in order, before entering what `install` asks for and enabling it. */
	setup: SetupStep[];
	ingress: WebhookIngress | StreamIngress;
	proof: OAuthProof | PrivateLinkProof;
	/** Its MCP Server, when it has one that `proof`'s OAuth signs in to: then a person links their account by connecting it. */
	mcp?: SourceMcp;
	/**
	 * Checks, as the app, that the Integration lets the sender hand this work in (GitHub: write access to the repository) and
	 * acknowledges it where it was asked (a 👀 reaction); a refusal's reason, posted as the session's error, else undefined.
	 */
	accept?(
		auth: Auth,
		event: SessionEvent,
		fetch: Fetch,
	): Promise<string | undefined>;
	/** Posts an activity into a session as the app, its body cut to what the tool takes. */
	post(
		auth: Auth,
		sessionId: string,
		activity: Activity,
		fetch: Fetch,
	): Promise<void>;
	/**
	 * Mints a Git credential for a shared Integration Session as the app, scoped to the session's source repository: which Git Host it
	 * signs in to, the token, and when it expires (ms since the epoch).
	 */
	sessionGit?(auth: Auth, sessionId: string, fetch: Fetch): Promise<SessionGit>;
	/** The first message of the Conversation a session opens. */
	firstMessage(event: SessionEvent): string;
}
