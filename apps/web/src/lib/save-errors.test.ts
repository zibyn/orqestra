import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import { errorText, isRevokeFailed } from "./save-errors";

/** An error as Eden throws it for a refused api call. */
const eden = (status: number, errors: unknown) =>
	Object.assign(new Error(String(errors)), { status, value: { errors } });

describe("errorText", () => {
	it("translates the first field error of an api error", () => {
		expect(errorText(eden(404, { path: { code: "not_found" } }))).toBe(
			m.save_not_found(),
		);
		expect(
			errorText(eden(422, { "": { code: "invalid", detail: "Too long." } })),
		).toBe("Too long.");
	});

	it("falls back to a generic text for a code it does not know", () => {
		expect(errorText(eden(401, { session: { code: "unauthorized" } }))).toBe(
			m.request_failed(),
		);
	});

	it("shows a plain Error's message", () => {
		expect(errorText(new Error("Offline"))).toBe("Offline");
	});

	it("explains a local save or delete whose remote revocation was not confirmed", () => {
		const revokeFailed = eden(502, { server: { code: "revoke_failed" } });
		expect(errorText(revokeFailed)).toBe(m.save_revoke_failed());
		expect(isRevokeFailed(revokeFailed)).toBe(true);
		expect(
			isRevokeFailed({ errors: { server: { code: "revoke_failed" } } }),
		).toBe(true);
		expect(isRevokeFailed(eden(422, { server: { code: "not_found" } }))).toBe(
			false,
		);
	});
});
