import { describe, expect, it } from "vitest";
import { deleteFile, type LibraryClient } from "./library";

/** A client that records the params it was called with, and answers like Eden. */
function stub(result: { data: unknown; error: unknown }) {
	const calls: { id: string }[] = [];
	const client: LibraryClient = {
		api: {
			files: (params) => {
				calls.push(params);
				return { delete: async () => result };
			},
		},
	};
	return { calls, client };
}

describe("deleteFile", () => {
	it("passes the File's id, so the request is on the file and not the collection", async () => {
		const id = "0f8a9a2e-1c4b-4f4e-9f0d-1d2c3b4a5e6f";
		const { calls, client } = stub({ data: undefined, error: null });

		await deleteFile(client, id);

		expect(calls).toEqual([{ id }]);
	});

	it("throws the api's error and returns its data", async () => {
		const error = { status: 502, value: { errors: {} } };
		const failed = stub({ data: null, error });
		await expect(deleteFile(failed.client, "id")).rejects.toBe(error);

		const data = { ok: true };
		const saved = stub({ data, error: null });
		await expect(deleteFile(saved.client, "id")).resolves.toBe(data);
	});
});
