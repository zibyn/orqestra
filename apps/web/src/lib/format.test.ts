import { describe, expect, it } from "vitest";
import { fileSize } from "./format";

describe("fileSize", () => {
	it("shows binary sizes, as the 50 MiB upload limit is written", () => {
		expect(fileSize(0, "en")).toBe("0 B");
		expect(fileSize(500, "en")).toBe("500 B");
		expect(fileSize(1024, "en")).toBe("1 KiB");
		expect(fileSize(1024 ** 2, "en")).toBe("1 MiB");
		expect(fileSize(50 * 1024 ** 2, "en")).toBe("50 MiB");
		expect(fileSize(1.5 * 1024 ** 3, "en")).toBe("1.5 GiB");
	});
});
