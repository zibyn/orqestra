import { expect, test } from "bun:test";
import { allows, type Claims, signToken, verifyToken } from "./contract.ts";

const secret = "s3cret";
const later = () => Math.floor(Date.now() / 1000) + 60;

test("a token signed with the secret verifies to its claims", async () => {
	const claims: Claims = {
		sub: "u1",
		scope: "write",
		conv: "c1",
		exp: later(),
	};
	expect(await verifyToken(secret, await signToken(secret, claims))).toEqual(
		claims,
	);
});

test("a token is refused when expired, signed with another secret, tampered with, or not HS256", async () => {
	const ok: Claims = { sub: "u1", scope: "read", exp: later() };
	const token = await signToken(secret, ok);
	expect(
		await verifyToken(
			secret,
			await signToken(secret, {
				...ok,
				exp: Math.floor(Date.now() / 1000) - 1,
			}),
		),
	).toBeUndefined();
	expect(await verifyToken("other", token)).toBeUndefined();
	const [h, , s] = token.split(".");
	const forged = btoa(JSON.stringify({ ...ok, scope: "manage" })).replace(
		/=+$/,
		"",
	);
	expect(await verifyToken(secret, `${h}.${forged}.${s}`)).toBeUndefined();
	const none = btoa(JSON.stringify({ alg: "none" })).replace(/=+$/, "");
	expect(
		await verifyToken(secret, `${none}.${token.split(".")[1]}.`),
	).toBeUndefined();
	expect(await verifyToken(secret, "not a token")).toBeUndefined();
});

test("a token is refused when its claims are malformed: a bad user id, an unknown scope, write without a Conversation", async () => {
	for (const claims of [
		{ sub: "../u1", scope: "read", exp: later() },
		{ sub: "u1", scope: "admin", exp: later() },
		{ sub: "u1", scope: "write", exp: later() },
		{ sub: "u1", scope: "read" },
	])
		expect(
			await verifyToken(secret, await signToken(secret, claims as Claims)),
		).toBeUndefined();
});

test("each scope includes the ones below it", () => {
	expect(allows("manage", "write")).toBe(true);
	expect(allows("write", "read")).toBe(true);
	expect(allows("read", "write")).toBe(false);
	expect(allows("write", "manage")).toBe(false);
});
