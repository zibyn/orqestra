import type { SaveError } from "@orqestra/api";
import { describe, expect, it } from "vitest";
import { m } from "#/paraglide/messages";
import { formErrorMessage, formErrors } from "./form-errors";

describe("formErrors", () => {
	it("maps a single field error to its translated message", () => {
		expect(formErrors({ name: { code: "required" } })).toEqual({
			fields: { name: { message: m.save_required() } },
		});
	});

	it("maps the empty key to a form-level error", () => {
		expect(
			formErrors({ "": { code: "invalid", detail: "Too long." } }),
		).toEqual({
			form: { message: "Too long." },
			fields: {},
		});
	});

	it("falls back to the request failed text for an unknown code", () => {
		expect(
			formErrors({
				name: { code: "unknown_code" } as unknown as SaveError,
			}),
		).toEqual({ fields: { name: { message: m.request_failed() } } });
	});

	it("maps no errors to no messages", () => {
		expect(formErrors({})).toEqual({ fields: {} });
	});

	it("maps several fields and a form-level error together", () => {
		expect(
			formErrors({
				name: { code: "required" },
				id: { code: "id_taken" },
				"": { code: "invalid", detail: "Fix this." },
			}),
		).toEqual({
			form: { message: "Fix this." },
			fields: {
				name: { message: m.save_required() },
				id: { message: m.save_id_taken() },
			},
		});
	});

	it("keeps nested field paths as they are", () => {
		expect(
			formErrors({
				"fields.notes": { code: "invalid", detail: "Bad value." },
			}),
		).toEqual({
			fields: { "fields.notes": { message: "Bad value." } },
		});
	});
});

describe("formErrorMessage", () => {
	it("reads the message of a form-level error", () => {
		expect(formErrorMessage({ message: "Fix this." })).toBe("Fix this.");
	});

	it("ignores anything that is not a single message", () => {
		expect(formErrorMessage(undefined)).toBeUndefined();
		expect(
			formErrorMessage({ name: [{ message: "Fix this." }] }),
		).toBeUndefined();
	});
});
