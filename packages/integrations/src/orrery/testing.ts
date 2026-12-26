// An orrery client kept in memory, for testing what uses Sandboxes without an orrery.

import type {
	CreateSandbox,
	Exec,
	ExecRequest,
	Frame,
	SandboxClient,
	SandboxState,
} from "../ports.ts";
import { OrreryError } from "./index.ts";

type Ran = {
	stdout?: string;
	stderr?: string;
	exit_code?: number;
	cause?: string;
	/** Keeps running until canceled. */
	running?: boolean;
};

/**
 * Sandboxes become ready on the first wait, keep their files across a stop and start (`stop` plays Idle Stop),
 * and unpack uploaded tars into their files. Commands answer what `exec` says, given their `env` with their `secrets` read from
 * `secrets` (an Exec naming one it lacks is refused, as orrery does); `execs` lists the requests. Polling a command with an aborted
 * signal throws, as fetch does. `down` makes every call fail as an unreachable orrery does. `calls` lists the calls made, as `method id…`.
 */
export function memoryOrrery({
	exec = () => ({}),
}: {
	exec?: (
		command: string,
		files: Map<string, Uint8Array<ArrayBuffer>>,
		env: Record<string, string>,
	) => Ran;
} = {}) {
	const sandboxes = new Map<
		string,
		{
			state: SandboxState;
			cause: string | null;
			files: Map<string, Uint8Array<ArrayBuffer>>;
			labels: Record<string, string>;
			egress: NonNullable<CreateSandbox["egress"]>;
			createdAt: string;
		}
	>();
	const execs = new Map<string, { exec: Exec; frames: Frame[] }>();
	const requests: ExecRequest[] = [];
	const secrets = new Map<string, string>();
	const calls: string[] = [];
	let down = false;
	let n = 0;

	const find = (id: string) => {
		const s = sandboxes.get(id);
		if (!s) throw new OrreryError(404, "not_found", "no such sandbox");
		return s;
	};
	const ready = (id: string) => {
		const s = find(id);
		if (s.state !== "ready")
			throw new OrreryError(409, "conflict", `sandbox is ${s.state}`);
		return s;
	};
	const view = (id: string) => {
		const { state, cause, labels, egress, createdAt } = find(id);
		return { id, state, cause, labels, egress, createdAt };
	};
	const call = (name: string, ...args: unknown[]) => {
		calls.push([name, ...args].join(" "));
		if (down)
			throw new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") });
	};

	const client: SandboxClient = {
		me: async () => {
			call("me");
			return { id: "u1", name: "orqestra" };
		},
		putSecret: async (name, value) => {
			call("putSecret", name);
			secrets.set(name, value);
		},
		deleteSecret: async (name, o) => {
			o?.signal?.throwIfAborted();
			call("deleteSecret", name);
			if (!secrets.delete(name))
				throw new OrreryError(404, "not_found", `no such Secret: ${name}`);
		},
		createSandbox: async (request) => {
			call("createSandbox", JSON.stringify(request));
			const id = `sb${++n}`;
			sandboxes.set(id, {
				state: "pending",
				cause: null,
				files: new Map(),
				labels: request.labels ?? {},
				egress: request.egress ?? { mode: "open" },
				createdAt: new Date().toISOString(),
			});
			return view(id);
		},
		listSandboxes: async (query = {}) => {
			call(
				"listSandboxes",
				...(query.label ? [query.label] : []),
				...(query.state ? [query.state] : []),
			);
			const [key, value] = query.label?.split("=") ?? [];
			const items = [...sandboxes.entries()]
				.filter(
					([, s]) =>
						(!query.state || s.state === query.state) &&
						(!key || s.labels[key] === value),
				)
				.map(([id]) => view(id));
			return { items };
		},
		getSandbox: async (id, o = {}) => {
			call("getSandbox", id, ...(o.waitFor ? [o.waitFor] : []));
			const s = find(id);
			if (o.waitFor && s.state === "pending") s.state = "ready";
			if (o.waitFor && s.state === "stopping") s.state = "stopped";
			return view(id);
		},
		startSandbox: async (id) => {
			call("startSandbox", id);
			const s = find(id);
			if (s.state === "stopped") s.state = "pending";
			return view(id);
		},
		deleteSandbox: async (id) => {
			call("deleteSandbox", id);
			find(id).state = "deleted";
			return view(id);
		},
		createExec: async (id, request) => {
			call("createExec", id, request.argv.at(-1));
			const s = ready(id);
			requests.push(structuredClone(request));
			const env = { ...request.env };
			for (const [name, secret] of Object.entries(request.secrets ?? {})) {
				const value = secrets.get(secret);
				if (value === undefined)
					throw new OrreryError(
						400,
						"invalid_request",
						`no such Secret: ${secret}`,
					);
				env[name] = value;
			}
			const ran = exec(request.argv.at(-1) ?? "", s.files, env);
			const frames: Frame[] = [];
			let seq = 0;
			for (const stream of ["stdout", "stderr"] as const) {
				const data = ran[stream];
				if (!data) continue;
				frames.push({ seq, stream, data });
				seq += 5 + Buffer.byteLength(data);
			}
			const e: Exec = {
				id: `ex${++n}`,
				state: ran.running ? "running" : "finished",
				result: ran.running
					? null
					: {
							cause: ran.cause ?? "exited",
							exit_code: ran.cause ? undefined : (ran.exit_code ?? 0),
						},
				log_truncated: false,
			};
			execs.set(e.id, { exec: e, frames });
			return { ...e, state: "running", result: null };
		},
		getExec: async (id, o) => {
			call("getExec", id);
			o?.signal?.throwIfAborted();
			return execs.get(id)?.exec as Exec;
		},
		cancelExec: async (id) => {
			call("cancelExec", id);
			const e = execs.get(id)?.exec as Exec;
			if (e.state === "running")
				Object.assign(e, { state: "finished", result: { cause: "canceled" } });
			return e;
		},
		execOutput: async (id, after = 0) => {
			call("execOutput", id, after);
			return (execs.get(id)?.frames ?? []).filter((f) => f.seq >= after);
		},
		readFile: async (id, path) => {
			call("readFile", id, path);
			const file = ready(id).files.get(path);
			if (!file)
				throw new OrreryError(404, "not_found", `no such file: ${path}`);
			return file;
		},
		listFiles: async (id, path) => {
			call("listFiles", id, path);
			// "" and "." both name the Sandbox root, as orrery's Files API does
			const base = path === "." ? "" : path.replace(/^\/+|\/+$/g, "");
			const prefix = base ? `${base}/` : "";
			const entries = new Map<string, "file" | "dir">();
			for (const p of ready(id).files.keys()) {
				if (!p.startsWith(prefix)) continue;
				const rest = p.slice(prefix.length);
				if (!rest) continue;
				const [name, ...more] = rest.split("/");
				entries.set(name, more.length ? "dir" : (entries.get(name) ?? "file"));
			}
			if (!entries.size)
				throw new OrreryError(404, "not_found", `no such directory: ${path}`);
			return [...entries]
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([name, type]) => ({ name, type }));
		},
		openFile: async (id, path) => {
			call("openFile", id, path);
			const file = ready(id).files.get(path);
			if (!file)
				throw new OrreryError(404, "not_found", `no such file: ${path}`);
			return {
				body: new Response(file).body as ReadableStream<Uint8Array>,
				size: file.length,
			};
		},
		writeFile: async (id, path, data) => {
			call("writeFile", id, path);
			const files = ready(id).files;
			// a stream that fails midway writes nothing, as orrery's temporary file does
			files.set(
				path,
				data instanceof ReadableStream
					? new Uint8Array(await new Response(data).arrayBuffer())
					: data,
			);
		},
		uploadArchive: async (id, path, tar) => {
			call("uploadArchive", id, path);
			const files = ready(id).files;
			for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
				const field = (from: number, len: number) =>
					Buffer.from(tar.subarray(at + from, at + from + len))
						.toString()
						.replace(/\0.*$/s, "");
				const name = [field(345, 155), field(0, 100)].filter(Boolean).join("/");
				const size = Number.parseInt(field(124, 12), 8);
				files.set(`${path}/${name}`, tar.slice(at + 512, at + 512 + size));
				at += 512 + Math.ceil(size / 512) * 512;
			}
		},
	};
	return {
		client,
		calls,
		/** Every Exec request, as sent. */
		execs: requests,
		/** The Secrets' values, by name: delete one to play it being deleted. */
		secrets,
		/** Files by path relative to /workspace. */
		files: (id: string) => find(id).files,
		state: (id: string) => find(id).state,
		/** Idle Stop. */
		stop: (id: string) => {
			find(id).state = "stopped";
		},
		/** Fails it, as a lost Workspace does. */
		fail: (id: string) => {
			Object.assign(find(id), { state: "failed", cause: "workspace_lost" });
		},
		set down(value: boolean) {
			down = value;
		},
	};
}
