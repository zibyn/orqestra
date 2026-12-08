import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
// the service exports only its contract: its app is reached by path, for tests alone
import { createMemoryService } from "../../../services/memory/src/app.ts";
import { memoryService } from "./index.ts";

// The service runs on Bun; under Node (vitest) two of its runtime's ways are lent to it: spawning git (`Bun.spawn`), from
// node:child_process, and answering 204 with Elysia's empty body, which Node's Response refuses for a status without one.
const global = globalThis as Record<string, unknown>;
if (!global.Bun) {
	global.Bun = {
		spawn(
			[command, ...args]: string[],
			{
				cwd,
				env,
				stdin,
			}: { cwd: string; env: NodeJS.ProcessEnv; stdin: "ignore" | Buffer },
		) {
			const child = spawn(command, args, {
				cwd,
				env,
				stdio: [stdin === "ignore" ? "ignore" : "pipe", "pipe", "pipe"],
			});
			if (stdin !== "ignore") child.stdin?.end(stdin);
			return {
				stdout: Readable.toWeb(child.stdout as Readable),
				stderr: Readable.toWeb(child.stderr as Readable),
				exited: new Promise<number>((resolve, reject) => {
					child.on("error", reject);
					child.on("close", (code) => resolve(code ?? 1));
				}),
			};
		},
	};
	const NO_BODY = [101, 103, 204, 205, 304];
	globalThis.Response = new Proxy(Response, {
		construct: (target, [body, init]: [unknown, ResponseInit?], newTarget) =>
			Reflect.construct(
				target,
				[NO_BODY.includes(init?.status ?? 200) ? null : body, init],
				newTarget,
			),
	});
}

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
