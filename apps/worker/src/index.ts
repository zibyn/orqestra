import { db } from "@orqestra/db";
import { s3Store } from "@orqestra/integrations/s3";
import { sources } from "@orqestra/integrations/sources";
import { connectionStore } from "@orqestra/mcp";
import { memoryService } from "@orqestra/memory";
import { backfillSkillFiles } from "@orqestra/skills";
import { createCapabilities } from "./capabilities.ts";
import { tracing } from "./tracing.ts";
import { startAgentWorker } from "./worker.ts";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
// throws on missing S3_* variables
const store = s3Store();

// Skill files kept in Postgres before object storage, moved before a Run reads them; the api does the same, whichever starts first
const moved = await backfillSkillFiles(db, store);
if (moved) console.log(`moved ${moved} Skill file(s) to object storage`);

const config = createCapabilities(db, store);
// throws on a missing ORQESTRA_ENCRYPTION_KEY or invalid stored config so the worker never starts with it
const loaded = await config.current();
console.log(
	`loaded ${loaded.agents.length} agent(s), default "${loaded.defaultAgent.id}"`,
);

const count = (name: string) => {
	const value = process.env[name];
	if (value === undefined) return undefined;
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1)
		throw new Error(`${name} must be a positive integer`);
	return n;
};
const traces = tracing(process.env);
const { MEMORY_URL, MEMORY_SECRET } = process.env;
// without both, memory is unavailable: Runs go without it
if (!MEMORY_URL || !MEMORY_SECRET)
	console.warn("MEMORY_URL or MEMORY_SECRET is not set: Runs have no memory");
const close = await startAgentWorker(config, {
	concurrency: count("WORKER_CONCURRENCY"),
	subagentConcurrency: count("SUBAGENT_CONCURRENCY"),
	providerConcurrency: count("PROVIDER_CONCURRENCY"),
	store,
	connections: connectionStore,
	memoryService:
		MEMORY_URL && MEMORY_SECRET
			? memoryService({ url: MEMORY_URL, secret: MEMORY_SECRET })
			: undefined,
	telemetry: traces.telemetry,
	captureContent: traces.captureContent,
	orqestraUrl: process.env.ORQESTRA_URL,
});

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, async () => {
		// close() can wait forever if the database is unreachable
		// shortcut: 10s also cuts off active runs (they then fail and can be retried), revisit if that loses too much
		setTimeout(() => process.exit(1), 10_000).unref();
		await close();
		// spans still queued go before the exit; an unreachable backend only loses them
		await traces.shutdown().catch(() => {});
		await config.close();
		process.exit(0);
	});
}

const queues = sources.flatMap((s) => [
	`${s.kind}-events`,
	...(s.install.mode === "oauth" ? [`${s.kind}-tokens`] : []),
]);
const held = sources.filter((s) => s.ingress.mode === "stream");
console.log(
	`worker listening on queues agent-runs, subagent-runs, timers, firings, ${queues.join(", ")}${held.length ? `; holding the connections of ${held.map((s) => s.name).join(", ")}` : ""}`,
);
