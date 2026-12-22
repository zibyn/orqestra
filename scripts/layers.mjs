// Fails when a workspace package depends against the layers below, web imports server code, or an app reads or writes tables.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A package depends only on packages of a lower layer; same-layer and upward
// dependencies fail, so a cycle (which needs one upward edge) fails too.
const LAYERS = {
	"@orqestra/db": 0,
	// a standalone service: the platform reaches it through its contract entry, never the other way
	"@orqestra/memory-service": 0,
	// the outside systems' clients, below every capability that uses them
	"@orqestra/integrations": 1,
	"@orqestra/mcp": 2,
	"@orqestra/memory": 2,
	"@orqestra/models": 2,
	"@orqestra/skills": 2,
	"@orqestra/tools": 2,
	"@orqestra/agents": 3,
	"@orqestra/workspaces": 3,
	"@orqestra/conversations": 4,
	"@orqestra/api": 5,
	"@orqestra/worker": 5,
};
const WEB = "@orqestra/web";
// standalone services: they depend on, and import, no @orqestra package
const SERVICES = ["@orqestra/memory-service"];
// where the workspace packages live
const DIRS = ["apps", "packages", "services"];
// the outside systems' clients: below every capability, reached only through its entries, one per adapter directory and one for the list of WorkSources
const INTEGRATIONS = "@orqestra/integrations";
// assembly only: their tables are read and written by the capability packages, so their runtime code needs no drizzle-orm
const APPS = ["@orqestra/api", "@orqestra/worker"];
// direct database access in an app's runtime source: raw SQL or a table query through `db`
const APP_DB_ACCESS = /\$client\b|\bdb\s*\./;

/**
 * deps: { [package]: workspace dependencies }, webImports: @orqestra specifiers imported by web,
 * apps: { [app]: { dependencies: its runtime dependencies, imports: specifiers its non-test source imports,
 *   sources: its non-test source files } },
 * imports: { [package]: @orqestra specifiers its source imports }
 */
function violations(deps, webImports, apps = {}, imports = {}) {
	const found = [];
	for (const [pkg, ds] of Object.entries(deps)) {
		if (pkg === WEB) continue;
		if (!(pkg in LAYERS)) {
			found.push(`${pkg} is not in the layer table of scripts/layers.mjs`);
			continue;
		}
		for (const d of ds) {
			if (SERVICES.includes(pkg))
				found.push(`${pkg} is a standalone service and may depend on no @orqestra package, not ${d}`);
			else if (pkg === INTEGRATIONS && d !== "@orqestra/db")
				found.push(`${INTEGRATIONS} may depend on no capability package, not ${d}`);
			else if (d === WEB || !(LAYERS[d] < LAYERS[pkg]))
				found.push(
					`${pkg} (L${LAYERS[pkg]}) may not depend on ${d} (L${LAYERS[d] ?? "?"})`,
				);
		}
	}
	for (const s of webImports) {
		if (s !== "@orqestra/api" && !/^@orqestra\/[^/]+\/shared$/.test(s))
			found.push(`${WEB} may import only @orqestra/api and /shared entries, not ${s}`);
	}
	for (const [pkg, specifiers] of Object.entries(imports))
		for (const s of specifiers)
			if (SERVICES.includes(pkg))
				found.push(`${pkg} is a standalone service and may import no @orqestra package, not ${s}`);
			else if (s.startsWith(`${INTEGRATIONS}/`) && s.split("/").length > 3)
				found.push(`${pkg} may import ${INTEGRATIONS} only through its entries, not ${s}`);
	for (const [app, { dependencies, imports, sources = [] }] of Object.entries(apps)) {
		if (dependencies.includes("drizzle-orm"))
			found.push(`${app} may list drizzle-orm only in devDependencies, for its tests`);
		for (const s of imports)
			if (s === "drizzle-orm" || s.startsWith("drizzle-orm/"))
				found.push(`${app}'s runtime source may not import ${s}: a capability package reads and writes its tables`);
		for (const { path, source } of sources)
			if (APP_DB_ACCESS.test(source))
				found.push(`${app}'s runtime source (${path}) may not use db.$client or read tables through db: a capability package reads and writes its tables`);
	}
	return found;
}

function selfCheck() {
	const ok = {
		"@orqestra/db": [],
		"@orqestra/tools": ["@orqestra/db"],
		"@orqestra/api": ["@orqestra/conversations", "@orqestra/db"],
	};
	const okApp = {
		"@orqestra/worker": {
			dependencies: ["@orqestra/db"],
			imports: ["@orqestra/db", "bullmq"],
			sources: [{ path: "src/index.ts", source: "const config = createCapabilities(db, store);" }],
		},
	};
	const okImports = {
		"@orqestra/tools": [INTEGRATIONS, `${INTEGRATIONS}/orrery`, `${INTEGRATIONS}/testing`, `${INTEGRATIONS}/sources`],
	};
	assert.deepEqual(
		violations(
			{ ...ok, [INTEGRATIONS]: ["@orqestra/db"] },
			["@orqestra/api", "@orqestra/tools/shared", `${INTEGRATIONS}/shared`],
			okApp,
			okImports,
		),
		[],
	);
	const bad = {
		reverse: [{ "@orqestra/db": ["@orqestra/tools"] }, []],
		sameLayer: [{ "@orqestra/api": ["@orqestra/worker"] }, []],
		cycle: [
			{
				"@orqestra/tools": ["@orqestra/agents"],
				"@orqestra/agents": ["@orqestra/tools"],
			},
			[],
		],
		onWeb: [{ "@orqestra/api": [WEB] }, []],
		unlisted: [{ "@orqestra/nope": [] }, []],
		webServerEntry: [{}, ["@orqestra/conversations"]],
		webDeepEntry: [{}, ["@orqestra/agents/live"]],
		appImportsDrizzle: [{}, [], { "@orqestra/worker": { dependencies: [], imports: ["drizzle-orm"] } }],
		appImportsDrizzleEntry: [{}, [], { "@orqestra/api": { dependencies: [], imports: ["drizzle-orm/pg-core"] } }],
		appDependsOnDrizzle: [{}, [], { "@orqestra/worker": { dependencies: ["drizzle-orm"], imports: [] } }],
		appUsesClient: [
			{},
			[],
			{
				"@orqestra/api": {
					dependencies: [],
					imports: [],
					sources: [
						{
							path: "src/inbox.ts",
							source: "await db.$client.query('select 1')",
						},
					],
				},
			},
		],
		appReadsTable: [
			{},
			[],
			{
				"@orqestra/worker": {
					dependencies: [],
					imports: [],
					sources: [
						{
							path: "src/index.ts",
							source: "await db.select().from(issue)",
						},
					],
				},
			},
		],
	};
	const badImports = {
		intoAdapterDir: { "@orqestra/tools": [`${INTEGRATIONS}/orrery/client.ts`] },
		intoSource: { "@orqestra/worker": [`${INTEGRATIONS}/src/installation.ts`] },
		serviceImports: { "@orqestra/memory-service": ["@orqestra/db"] },
	};
	for (const [name, imports] of Object.entries(badImports))
		bad[name] = [{}, [], {}, imports];
	// its own rule, not only the layers: it holds were a capability package ever put at L0
	assert.ok(
		violations({ [INTEGRATIONS]: ["@orqestra/tools"] }, []).some((v) =>
			v.includes("may depend on no capability package"),
		),
		"integrationsOnCapability should fail",
	);
	assert.ok(
		violations({ "@orqestra/memory-service": ["@orqestra/db"] }, []).some((v) =>
			v.includes("standalone service"),
		),
		"serviceOnPackage should fail",
	);
	for (const [name, [deps, imports, apps, pkgImports]] of Object.entries(bad))
		assert.notDeepEqual(
			violations(deps, imports, apps, pkgImports),
			[],
			`${name} should fail`,
		);
}

/** Each workspace package's @orqestra imports, by package name. */
function workspaceImports(root) {
	const found = {};
	for (const dir of DIRS)
		for (const name of readdirSync(join(root, dir))) {
			const p = JSON.parse(readFileSync(join(root, dir, name, "package.json"), "utf8"));
			found[p.name] = importsIn(join(root, dir, name)).filter((s) =>
				s.startsWith("@orqestra/"),
			);
		}
	return found;
}

function workspace(root) {
	const deps = {};
	for (const dir of DIRS)
		for (const name of readdirSync(join(root, dir))) {
			const p = JSON.parse(
				readFileSync(join(root, dir, name, "package.json"), "utf8"),
			);
			deps[p.name] = Object.keys({
				...p.dependencies,
				...p.devDependencies,
				...p.peerDependencies,
			}).filter((d) => d.startsWith("@orqestra/"));
		}
	return deps;
}

/** The source files under `dir`, skipping files `skip` matches, with paths relative to `base`. */
function sourcesIn(dir, skip = /^$/, base = dir) {
	const found = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name === "node_modules" || e.name.startsWith(".")) continue;
		const path = join(dir, e.name);
		if (e.isDirectory()) found.push(...sourcesIn(path, skip, base));
		else if (/\.[cm]?[jt]sx?$/.test(e.name) && !skip.test(e.name))
			found.push({
				path: path.slice(base.length + 1),
				source: readFileSync(path, "utf8"),
			});
	}
	return found;
}

/** The bare specifiers imported under `dir`, skipping files `skip` matches. */
function importsIn(dir, skip = /^$/) {
	const found = [];
	for (const { source } of sourcesIn(dir, skip))
		for (const m of source.matchAll(
			/(?:from|import)\s*\(?\s*["']([^."'/][^"']*)["']/g,
		))
			found.push(m[1]);
	return found;
}

// what each app's runtime loads: test files and the test-only env and agent helpers excluded
const TEST_FILE = /\.test\.[cm]?[jt]sx?$|^test-(?:env|agent)\.ts$/;
function apps(root) {
	const found = {};
	for (const name of readdirSync(join(root, "apps"))) {
		const p = JSON.parse(readFileSync(join(root, "apps", name, "package.json"), "utf8"));
		if (APPS.includes(p.name)) {
			const src = join(root, "apps", name, "src");
			found[p.name] = {
				dependencies: Object.keys({ ...p.dependencies, ...p.peerDependencies }),
				imports: importsIn(src, TEST_FILE),
				sources: sourcesIn(src, TEST_FILE),
			};
		}
	}
	return found;
}

selfCheck();
const root = join(import.meta.dirname, "..");
const found = violations(
	workspace(root),
	importsIn(join(root, "apps/web")).filter((s) => s.startsWith("@orqestra/")),
	apps(root),
	workspaceImports(root),
);
if (found.length) {
	console.error(found.join("\n"));
	process.exit(1);
}
