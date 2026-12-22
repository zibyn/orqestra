import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { Route } from "./my-work";

describe("/my-work", () => {
	it("redirects to the Workbench preserving the query", () => {
		let thrown: unknown;
		try {
			Route.options.beforeLoad?.({} as never);
		} catch (error) {
			thrown = error;
		}
		expect(isRedirect(thrown)).toBe(true);
		if (isRedirect(thrown))
			expect(thrown.options).toMatchObject({ to: "/", search: true });
	});
});
