import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryService } from "@orqestra/memory-service/app";
import { memoryService } from "./index.ts";

/**
 * A Memory Service running in this process on a temporary directory, and its client (`service`); `cleanup` deletes the directory.
 * Each User's Memories start empty.
 */
export async function testMemoryService() {
	const dir = await mkdtemp(join(tmpdir(), "memory-service-"));
	const secret = "test-memory-secret";
	const app = createMemoryService({ dataDir: dir, secret });
	return {
		service: memoryService({
			url: "http://memory.test",
			secret,
			fetch: (request) => app.handle(request),
		}),
		dir,
		cleanup: () => rm(dir, { recursive: true, force: true }),
	};
}
