// Acceptance-only api for the personal-tools two-User drill. It is apps/api/src/index.ts with the Polaris Session
// replaced by three distinct local identities (an Admin and two ordinary Users), chosen by an acceptance-only
// `/auth/acceptance?as=admin|alice|bob&next=/path` route that sets a cookie. Production code and authentication are
// untouched; everything behind the session (routes, capabilities, Conversations, S3, the `user` table) is real code.
import { createCapabilities } from "../../../apps/api/src/capabilities.ts";
import { createApp, type Session, type User } from "../../../apps/api/src/app.ts";
import { rememberUsers } from "../../../apps/api/src/users.ts";
import { createConversations } from "../../../packages/conversations/src/index.ts";
import { db } from "../../../packages/db/src/index.ts";
import { s3Store } from "../../../packages/integrations/src/s3/index.ts";
import { connectionStore } from "../../../packages/mcp/src/index.ts";

const identities: Record<string, User> = {
	admin: {
		id: "acceptance-admin",
		name: "验收管理员",
		email: "acceptance-admin@example.test",
		admin: true,
	},
	alice: {
		id: "acceptance-alice",
		name: "验收甲",
		email: "acceptance-alice@example.test",
		admin: false,
	},
	bob: {
		id: "acceptance-bob",
		name: "验收乙",
		email: "acceptance-bob@example.test",
		admin: false,
	},
};
const COOKIE = "orqestra-acceptance-user";

function chosen(request: Request): keyof typeof identities {
	const cookie = request.headers.get("cookie") ?? "";
	for (const part of cookie.split(";")) {
		const [name, ...value] = part.trim().split("=");
		if (name === COOKIE) {
			const key = decodeURIComponent(value.join("="));
			if (key in identities) return key;
		}
	}
	return "admin";
}

const session: Session = async (request) => ({
	user: identities[chosen(request)],
	cookies: [],
});

const auth = (request: Request) => {
	const url = new URL(request.url);
	if (url.pathname === "/auth/acceptance") {
		const as = url.searchParams.get("as") ?? "admin";
		if (!(as in identities))
			return new Response("unknown acceptance user", { status: 400 });
		const next = url.searchParams.get("next") ?? "/";
		if (!next.startsWith("/") || next.startsWith("//"))
			return new Response("invalid next", { status: 400 });
		return new Response(null, {
			status: 302,
			headers: {
				location: next,
				"set-cookie": `${COOKIE}=${encodeURIComponent(as)}; Path=/; SameSite=Lax`,
			},
		});
	}
	return new Response(
		"Acceptance instance: use /auth/acceptance?as=admin|alice|bob&next=/path",
		{ status: 404 },
	);
};

const store = s3Store();
const config = createCapabilities(db, store);
await config.current();
const conversations = createConversations({
	capabilities: config,
	store,
	connections: connectionStore,
});

createApp({
	session: rememberUsers(session),
	auth,
	orqestraUrl: process.env.ORQESTRA_URL ?? "http://localhost:3000",
	config,
	conversations,
	// loopback only; this acceptance api fakes sign-in for three local identities
}).listen({ port: 3001, hostname: "127.0.0.1" });
console.log("acceptance api listening on 127.0.0.1:3001");
