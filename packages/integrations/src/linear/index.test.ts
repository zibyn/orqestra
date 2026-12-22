import { describe, expect, it } from "vitest";
import { linear } from "./index.ts";
import { agentSessionEvent, fakeLinear, signed } from "./testing.ts";

const secret = "hook-s3cret";
const ingress = linear.ingress;
if (ingress.mode !== "webhook") throw new Error("Linear is a webhook ingress");

async function event(payload: ReturnType<typeof agentSessionEvent>) {
	const { body, signature } = signed(payload, secret);
	return ingress.event(
		body,
		new Headers({ "linear-signature": signature }),
		secret,
		Date.now(),
	);
}

describe("linear adapter", () => {
	it("turns a delegated Issue into one stable created event for the session owner", async () => {
		const payload = agentSessionEvent({ sessionId: "session-1" });
		const first = await event(payload);
		expect(first).toEqual({
			id: "created-session-1",
			sessionId: "session-1",
			action: "created",
			from: { id: "lin-user-1", name: "Uma" },
			issue: {
				identifier: "ENG-7",
				title: "Fix the login button",
				description: "It does nothing on Safari.",
				url: "https://linear.app/acme/issue/ENG-7",
			},
			scope: "ENG",
			shared: true,
			text: null,
			stop: false,
		});
		// Linear redelivers the same callback: the event id is the same so the session stays one Conversation
		expect(await event(payload)).toEqual(first);
	});

	it("turns a follow-up prompt and a stop signal into prompted events on the same session", async () => {
		const prompted = await event(
			agentSessionEvent({
				sessionId: "session-1",
				prompt: "Also check Firefox.",
			}),
		);
		expect(prompted).toMatchObject({
			sessionId: "session-1",
			action: "prompted",
			from: { id: "lin-user-1", name: "Uma" },
			issue: {
				identifier: "ENG-7",
				title: "Fix the login button",
			},
			scope: "ENG",
			shared: true,
			text: "Also check Firefox.",
			stop: false,
		});
		expect(prompted?.id).toMatch(/^prompted-/);
		const stop = await event(
			agentSessionEvent({
				sessionId: "session-1",
				prompt: "Stop",
				signal: "stop",
			}),
		);
		expect(stop).toMatchObject({
			sessionId: "session-1",
			action: "prompted",
			from: { id: "lin-user-1", name: "Uma" },
			text: "Stop",
			stop: true,
		});
	});

	it("drops a forged, stale or unrelated callback", async () => {
		const payload = agentSessionEvent({ sessionId: "session-1" });
		const forged = signed(payload, "another-secret");
		expect(
			await ingress.event(
				forged.body,
				new Headers({ "linear-signature": forged.signature }),
				secret,
				Date.now(),
			),
		).toBeUndefined();
		expect(
			await ingress.event(
				signed(payload, secret).body,
				new Headers({ "linear-signature": signed(payload, secret).signature }),
				secret,
				Date.now() + 61_000,
			),
		).toBeUndefined();
		const unrelated = signed(
			{ type: "Issue", action: "update", webhookTimestamp: Date.now() },
			secret,
		);
		expect(
			await ingress.event(
				unrelated.body,
				new Headers({ "linear-signature": unrelated.signature }),
				secret,
				Date.now(),
			),
		).toBeNull();
	});

	it("posts an activity back to the same session and says who and where the first message came from", async () => {
		const fake = fakeLinear();
		fake.accessTokens.add("access-1");
		await linear.post(
			{ token: "access-1", credentials: {} },
			"session-1",
			{ type: "response", body: "Fixed the login button." },
			fake.fetch,
		);
		expect(fake.activities).toEqual([
			{
				agentSessionId: "session-1",
				content: { type: "response", body: "Fixed the login button." },
			},
		]);
		const delegated = await event(
			agentSessionEvent({ sessionId: "session-1" }),
		);
		if (!delegated) throw new Error("delegation ignored");
		expect(linear.firstMessage(delegated)).toBe(
			"Linear issue ENG-7: Fix the login button\nhttps://linear.app/acme/issue/ENG-7\n\nIt does nothing on Safari.",
		);
	});
});
