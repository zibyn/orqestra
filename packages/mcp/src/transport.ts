// The outbound path for personal MCP Servers: HTTPS only, public addresses only, resolved and pinned per connection,
// redirects re-validated, credentials never forwarded across origins, and response sizes bounded.
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import type { Fetch } from "./index.ts";

export type HostAddress = { address: string; family: 4 | 6 };

/** Per-User bounds on how often and how many personal MCP probes may run at once. */
export type PersonalMcpLimits = {
	maxProbesPerMinute?: number;
	maxConcurrent?: number;
};

/** Resolves a hostname to every address it has now; tests pass a fake. */
export type AddressResolver = (hostname: string) => Promise<HostAddress[]>;

/** Why an outbound request was refused before reaching the network, or failed by policy. */
export class McpOutboundError extends Error {
	constructor(
		readonly reason:
			| "url_invalid"
			| "url_forbidden"
			| "redirect_blocked"
			| "response_too_large"
			| "unreachable",
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "McpOutboundError";
	}
}

const blocked4 = new BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const)
	blocked4.addSubnet(network, prefix, "ipv4");

const blocked6 = new BlockList();
for (const [network, prefix] of [
	["::", 128],
	["::1", 128],
	["64:ff9b::", 96],
	["64:ff9b:1::", 48],
	["100::", 64],
	["2001::", 32],
	["2001:2::", 48],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
	["fc00::", 7],
	["fe80::", 10],
	["ff00::", 8],
] as const)
	blocked6.addSubnet(network, prefix, "ipv6");

/** The IPv4 address an IPv4-mapped IPv6 address carries, when it is one. */
function mapped4(address: string): string | undefined {
	const lower = address.toLowerCase();
	if (!lower.startsWith("::ffff:")) return undefined;
	const rest = lower.slice("::ffff:".length);
	if (isIP(rest) === 4) return rest;
	const parts = rest.split(":");
	if (parts.length !== 2) return undefined;
	const group = (s: string) => Number.parseInt(s, 16);
	const a = group(parts[0] ?? "");
	const b = group(parts[1] ?? "");
	if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
	return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}

/** Whether an address is public unicast: never loopback, private, link-local, metadata, multicast or reserved. */
export function isPublicAddress(raw: string): boolean {
	const address = raw.split("%")[0] ?? raw;
	const v = isIP(address);
	if (v === 4) return !blocked4.check(address, "ipv4");
	if (v === 6) {
		const v4 = mapped4(address);
		if (v4) return !blocked4.check(v4, "ipv4");
		const first = Number.parseInt(address.split(":")[0] || "0", 16);
		// only global unicast 2000::/3 is reachable
		if (!(first >= 0x2000 && first <= 0x3fff)) return false;
		return !blocked6.check(address, "ipv6");
	}
	return false;
}

const hostnameOf = (url: URL) =>
	url.hostname.replace(/^\[|\]$/g, "").toLowerCase();

const reservedHostname = (hostname: string) => {
	const host = hostname.replace(/\.$/, "");
	return (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "metadata.google.internal" ||
		host === "metadata.goog" ||
		host.endsWith(".internal") ||
		host.endsWith(".local")
	);
};

/** Checks a URL without resolving DNS: HTTPS, no userinfo, and no obviously public address or reserved name. */
export function personalUrlProblem(
	raw: string,
): "url_invalid" | "url_forbidden" | undefined {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "url_invalid";
	}
	if (url.protocol !== "https:" || url.username || url.password)
		return "url_invalid";
	const host = hostnameOf(url);
	if (!host) return "url_invalid";
	if (reservedHostname(host)) return "url_forbidden";
	const version = isIP(host);
	if (version && !isPublicAddress(host)) return "url_forbidden";
	return undefined;
}

export const defaultResolver: AddressResolver = async (hostname) =>
	(await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => ({
		address: a.address,
		family: (a.family === 6 ? 6 : 4) as 4 | 6,
	}));

/**
 * Wraps a fetch so the given signal bounds it even when the underlying implementation ignores signals: the returned
 * promise rejects as soon as the signal aborts, and each request carries the combined signal.
 */
export function boundedFetch(fetch: Fetch, signal: AbortSignal): Fetch {
	return (input, init) => {
		const combined = init?.signal
			? AbortSignal.any([init.signal, signal])
			: signal;
		if (combined.aborted) return Promise.reject(combined.reason);
		return new Promise((resolve, reject) => {
			const onAbort = () => reject(combined.reason);
			combined.addEventListener("abort", onAbort, { once: true });
			fetch(input, { ...init, signal: combined }).then(
				(response) => {
					combined.removeEventListener("abort", onAbort);
					resolve(response);
				},
				(error) => {
					combined.removeEventListener("abort", onAbort);
					reject(error);
				},
			);
		});
	};
}

async function resolveTarget(url: URL, resolver: AddressResolver) {
	const host = hostnameOf(url);
	const literal = isIP(host);
	if (literal) {
		if (!isPublicAddress(host))
			throw new McpOutboundError(
				"url_forbidden",
				"This address is not public.",
			);
		return {
			address: host,
			family: (literal === 6 ? 6 : 4) as 4 | 6,
		};
	}
	let addresses: HostAddress[];
	try {
		addresses = await resolver(host);
	} catch (error) {
		throw new McpOutboundError("unreachable", "Could not resolve the host.", {
			cause: error,
		});
	}
	if (!addresses.length)
		throw new McpOutboundError("unreachable", "The host has no address.");
	// every address must be public: a mixed answer could otherwise pin the public one and still be re-resolved
	if (addresses.some((a) => !isPublicAddress(a.address)))
		throw new McpOutboundError(
			"url_forbidden",
			"The host resolves to a non-public address.",
		);
	const first = addresses[0];
	return { address: first.address, family: first.family };
}

const isRedirect = (status: number) =>
	status === 301 ||
	status === 302 ||
	status === 303 ||
	status === 307 ||
	status === 308;

function carriesCredential(headers: Headers) {
	return (
		headers.has("authorization") ||
		headers.has("proxy-authorization") ||
		headers.has("cookie")
	);
}

/** Washes a response's body into one that fails once it exceeds `maxBytes`. */
function boundResponse(response: Response, maxBytes: number): Response {
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) {
		void response.body?.cancel().catch(() => {});
		throw new McpOutboundError(
			"response_too_large",
			"The response is too large.",
		);
	}
	if (!response.body || response.status === 204 || response.status === 304)
		return response;
	const reader = response.body.getReader();
	let total = 0;
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) {
				controller.close();
				return;
			}
			total += value.byteLength;
			if (total > maxBytes) {
				controller.error(
					new McpOutboundError(
						"response_too_large",
						"The response is too large.",
					),
				);
				await reader.cancel().catch(() => {});
				return;
			}
			controller.enqueue(value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
	return new Response(stream, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
}

/** Sends one request over TLS to the validated address, pinning DNS and checking the connected peer. */
function nodeRequest(
	url: URL,
	init: RequestInit,
	pinned: HostAddress,
): Promise<Response> {
	return new Promise((resolve, reject) => {
		const headers = new Headers(init.headers);
		const host = hostnameOf(url);
		const request = httpsRequest(
			url,
			{
				method: init.method ?? "GET",
				headers: Object.fromEntries(headers.entries()),
				signal: init.signal ?? undefined,
				// the address was validated above; never resolve again for this connection
				lookup: (_host, options, callback) => {
					if (options.all)
						callback(null, [
							{ address: pinned.address, family: pinned.family },
						]);
					else callback(null, pinned.address, pinned.family);
				},
				...(isIP(host) ? {} : { servername: host }),
			},
			(response) => {
				const remote = response.socket.remoteAddress;
				if (!remote || !isPublicAddress(remote)) {
					response.destroy();
					reject(
						new McpOutboundError(
							"url_forbidden",
							"The connection did not reach a public address.",
						),
					);
					return;
				}
				const responseHeaders = new Headers();
				for (const [name, value] of Object.entries(response.headers)) {
					if (value === undefined) continue;
					if (Array.isArray(value))
						for (const v of value) responseHeaders.append(name, v);
					else responseHeaders.set(name, value);
				}
				const noBody =
					response.statusCode === 204 ||
					response.statusCode === 304 ||
					(init.method ?? "GET").toUpperCase() === "HEAD";
				const body = noBody
					? null
					: (Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>);
				resolve(
					new Response(body, {
						status: response.statusCode ?? 502,
						statusText: response.statusMessage,
						headers: responseHeaders,
					}),
				);
			},
		);
		request.on("socket", (socket) => {
			socket.on("secureConnect", () => {
				const remote = socket.remoteAddress;
				if (!remote || !isPublicAddress(remote)) {
					request.destroy(
						new McpOutboundError(
							"url_forbidden",
							"The connection did not reach a public address.",
						),
					);
				}
			});
		});
		request.on("error", reject);
		const body = init.body;
		if (body === null || body === undefined) request.end();
		else if (typeof body === "string" || body instanceof Uint8Array)
			request.end(body);
		else if (body instanceof ArrayBuffer) request.end(Buffer.from(body));
		else if (body instanceof URLSearchParams) request.end(body.toString());
		else if (body instanceof ReadableStream) {
			const reader = body.getReader();
			const pump = async () => {
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						request.write(value);
					}
					request.end();
				} catch (error) {
					request.destroy(error as Error);
				}
			};
			void pump();
		} else request.end();
	});
}

export type ControlledFetchOptions = {
	/** Tests stand in for the TLS request; validation still runs before it is called. */
	fetch?: Fetch;
	lookup?: AddressResolver;
	/** Requests carrying a credential may only go to this origin. */
	credentialOrigin?: string;
	maxResponseBytes?: number;
	maxRedirects?: number;
};

/**
 * The controlled outbound fetch personal MCP Servers use: every hop is HTTPS to a validated public address, DNS is
 * resolved per hop and pinned for the connection, redirects are re-validated (credentials never cross origins), and
 * response bodies are size-bounded.
 */
export function controlledFetch({
	fetch,
	lookup = defaultResolver,
	credentialOrigin,
	maxResponseBytes = 2 * 1024 * 1024,
	maxRedirects = 3,
}: ControlledFetchOptions = {}): Fetch {
	const send = async (
		raw: string | URL,
		init: RequestInit,
		redirects: number,
	): Promise<Response> => {
		let url: URL;
		try {
			url = new URL(String(raw));
		} catch {
			throw new McpOutboundError("url_invalid", "The URL is not valid.");
		}
		const problem = personalUrlProblem(url.href);
		if (problem)
			throw new McpOutboundError(
				problem,
				problem === "url_invalid"
					? "Only HTTPS URLs without credentials are allowed."
					: "This URL is not allowed.",
			);
		const headers = new Headers(init.headers);
		// the TLS sender does not transparently decompress: ask for no compression
		headers.delete("accept-encoding");
		if (
			credentialOrigin &&
			carriesCredential(headers) &&
			url.origin !== credentialOrigin
		)
			throw new McpOutboundError(
				"redirect_blocked",
				"Credentials are not sent to another origin.",
			);
		const pinned = await resolveTarget(url, lookup);
		const nextInit: RequestInit = { ...init, headers, redirect: "manual" };
		const response = fetch
			? await fetch(url.href, nextInit)
			: await nodeRequest(url, nextInit, pinned);
		if (isRedirect(response.status) && response.headers.get("location")) {
			const location = response.headers.get("location") as string;
			if (redirects >= maxRedirects) {
				void response.body?.cancel().catch(() => {});
				throw new McpOutboundError("redirect_blocked", "Too many redirects.");
			}
			let next: URL;
			try {
				next = new URL(location, url);
			} catch {
				void response.body?.cancel().catch(() => {});
				throw new McpOutboundError(
					"redirect_blocked",
					"The redirect URL is not valid.",
				);
			}
			const method = (init.method ?? "GET").toUpperCase();
			if (
				next.origin !== url.origin &&
				(carriesCredential(headers) ||
					(method !== "GET" && method !== "HEAD") ||
					(init.body !== undefined && init.body !== null))
			) {
				void response.body?.cancel().catch(() => {});
				throw new McpOutboundError(
					"redirect_blocked",
					"Credentials and request bodies are not forwarded to another origin.",
				);
			}
			void response.body?.cancel().catch(() => {});
			const switchToGet =
				response.status === 303 ||
				((response.status === 301 || response.status === 302) &&
					method === "POST");
			const redirectInit: RequestInit = switchToGet
				? {
						...init,
						method: "GET",
						body: undefined,
						headers: (() => {
							const h = new Headers(headers);
							h.delete("content-length");
							h.delete("content-type");
							return h;
						})(),
					}
				: { ...init, headers };
			return send(next, redirectInit, redirects + 1);
		}
		return boundResponse(response, maxResponseBytes);
	};
	return (input, init = {}) => send(input, init, 0);
}
