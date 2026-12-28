// Trusted policies for Personal MCP operations, stable operation digests and parameter constraints. Service annotations,
// operation names and a User's own claim of read-only behaviour are never consulted: only deployment policy, the selected
// operation's recorded definition and (for OAuth) the granted read-only scope decide automatic execution.
import { createHash } from "node:crypto";
import type { PersonalMcpTool } from "@orqestra/db/schema";
import { z } from "zod";

/** One operation rule in a trusted service policy. Unknown operations are never automatic. */
export type PersonalMcpOperationRule =
	| { mode: "forbidden" }
	| {
			mode: "automatic";
			/** JSON Schema subset every call argument must satisfy. */
			parameters?: Record<string, unknown>;
			/** An OAuth scope the trusted authorization server must have granted (read-only permission verified service-side). */
			readOnlyScope?: string;
	  };

export type PersonalMcpServicePolicy = {
	url: string;
	operations: Record<string, PersonalMcpOperationRule>;
};

export type PersonalMcpPolicy = {
	services: PersonalMcpServicePolicy[];
};

const policySchema = z.object({
	services: z
		.array(
			z.object({
				url: z.string().trim().min(1),
				operations: z.record(
					z.string(),
					z.discriminatedUnion("mode", [
						z.object({ mode: z.literal("forbidden") }),
						z.object({
							mode: z.literal("automatic"),
							parameters: z.record(z.string(), z.unknown()).optional(),
							readOnlyScope: z.string().trim().min(1).optional(),
						}),
					]),
				),
			}),
		)
		.default([]),
});

/** Reads the trusted personal MCP policy from JSON; empty or omitted is no trusted services. */
export function parsePersonalMcpPolicy(value?: string): PersonalMcpPolicy {
	if (!value?.trim()) return { services: [] };
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		throw new Error("ORQESTRA_PERSONAL_MCP_POLICY is not valid JSON");
	}
	const result = policySchema.safeParse(parsed);
	if (!result.success)
		throw new Error(
			`Invalid ORQESTRA_PERSONAL_MCP_POLICY: ${z.prettifyError(result.error)}`,
		);
	for (const service of result.data.services) {
		try {
			normalizePersonalServiceUrl(service.url);
		} catch {
			throw new Error(
				`Invalid ORQESTRA_PERSONAL_MCP_POLICY: service URL "${service.url}" is not a URL`,
			);
		}
	}
	return result.data;
}

/** The trusted policy configured for this process, from ORQESTRA_PERSONAL_MCP_POLICY. */
export function loadPersonalMcpPolicy(
	value = process.env.ORQESTRA_PERSONAL_MCP_POLICY,
): PersonalMcpPolicy {
	return parsePersonalMcpPolicy(value);
}

/** One service URL as policy and stored service addresses compare: normalized, no trailing path slash or hash. */
export function normalizePersonalServiceUrl(raw: string): string {
	const url = new URL(raw);
	url.hash = "";
	if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
	return url.href;
}

/** Deterministic JSON: object keys sorted recursively, undefined object entries omitted. */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object")
		return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, v]) => v !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return `{${entries
		.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
		.join(",")}}`;
}

/** Stable digest of an operation's description and parameter structure. */
export function personalOperationDigest(
	tool: Pick<PersonalMcpTool, "description" | "inputSchema">,
): string {
	return createHash("sha256")
		.update(
			canonicalJson({
				description: tool.description ?? "",
				inputSchema: tool.inputSchema ?? null,
			}),
		)
		.digest("hex");
}

const SCHEMA_KEYS = new Set([
	"type",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"enum",
	"const",
	"minLength",
	"maxLength",
	"pattern",
	"minimum",
	"maximum",
	"minItems",
	"maxItems",
	"minProperties",
	"maxProperties",
]);

const TYPE_CHECKS: Record<string, (value: unknown) => boolean> = {
	object: (v) => !!v && typeof v === "object" && !Array.isArray(v),
	array: Array.isArray,
	string: (v) => typeof v === "string",
	number: (v) => typeof v === "number" && Number.isFinite(v),
	integer: (v) => typeof v === "number" && Number.isInteger(v),
	boolean: (v) => typeof v === "boolean",
	null: (v) => v === null,
};

/** Whether a policy parameter schema uses only the constraints Orqestra enforces. */
function schemaSupported(schema: unknown): boolean {
	if (typeof schema === "boolean") return true;
	if (!schema || typeof schema !== "object" || Array.isArray(schema))
		return false;
	const s = schema as Record<string, unknown>;
	if (Object.keys(s).some((k) => !SCHEMA_KEYS.has(k))) return false;
	if (s.type !== undefined) {
		const types = Array.isArray(s.type) ? s.type : [s.type];
		if (
			!types.length ||
			!types.every(
				(t): t is string => typeof t === "string" && t in TYPE_CHECKS,
			)
		)
			return false;
	}
	if (s.enum !== undefined && !Array.isArray(s.enum)) return false;
	if (s.required !== undefined) {
		if (
			!Array.isArray(s.required) ||
			!s.required.every((v) => typeof v === "string")
		)
			return false;
	}
	if (s.properties !== undefined) {
		if (
			!s.properties ||
			typeof s.properties !== "object" ||
			Array.isArray(s.properties)
		)
			return false;
		if (
			!Object.values(s.properties as Record<string, unknown>).every(
				schemaSupported,
			)
		)
			return false;
	}
	if (s.additionalProperties !== undefined) {
		if (
			typeof s.additionalProperties !== "boolean" &&
			!schemaSupported(s.additionalProperties)
		)
			return false;
	}
	if (s.items !== undefined && !schemaSupported(s.items)) return false;
	if (s.pattern !== undefined) {
		if (typeof s.pattern !== "string") return false;
		try {
			new RegExp(s.pattern);
		} catch {
			return false;
		}
	}
	for (const key of [
		"minLength",
		"maxLength",
		"minimum",
		"maximum",
		"minItems",
		"maxItems",
		"minProperties",
		"maxProperties",
	] as const) {
		if (s[key] !== undefined && typeof s[key] !== "number") return false;
	}
	return true;
}

/** Whether `value` satisfies the supported JSON Schema subset of a trusted parameter rule. */
export function personalParametersMatch(
	schema: unknown,
	value: unknown,
): boolean {
	if (schema === true || schema === undefined) return true;
	if (schema === false) return false;
	if (!schema || typeof schema !== "object" || Array.isArray(schema))
		return false;
	const s = schema as Record<string, unknown>;
	if (Object.keys(s).some((k) => !SCHEMA_KEYS.has(k))) return false;
	if (s.type !== undefined) {
		const types = Array.isArray(s.type) ? s.type : [s.type];
		if (
			!types.some(
				(t) =>
					typeof t === "string" &&
					TYPE_CHECKS[t] !== undefined &&
					TYPE_CHECKS[t](value),
			)
		)
			return false;
	}
	if (s.const !== undefined && canonicalJson(value) !== canonicalJson(s.const))
		return false;
	if (
		Array.isArray(s.enum) &&
		!s.enum.some((v) => canonicalJson(v) === canonicalJson(value))
	)
		return false;
	if (typeof value === "string") {
		const length = [...value].length;
		if (typeof s.minLength === "number" && length < s.minLength) return false;
		if (typeof s.maxLength === "number" && length > s.maxLength) return false;
		if (typeof s.pattern === "string" && !new RegExp(s.pattern).test(value))
			return false;
	}
	if (typeof value === "number" && Number.isFinite(value)) {
		if (typeof s.minimum === "number" && value < s.minimum) return false;
		if (typeof s.maximum === "number" && value > s.maximum) return false;
	}
	if (Array.isArray(value)) {
		if (typeof s.minItems === "number" && value.length < s.minItems)
			return false;
		if (typeof s.maxItems === "number" && value.length > s.maxItems)
			return false;
		if (
			s.items !== undefined &&
			!value.every((v) => personalParametersMatch(s.items, v))
		)
			return false;
	}
	if (value && typeof value === "object" && !Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		const properties =
			s.properties &&
			typeof s.properties === "object" &&
			!Array.isArray(s.properties)
				? (s.properties as Record<string, unknown>)
				: undefined;
		if (Array.isArray(s.required)) {
			if (
				!s.required.every((k) => typeof k === "string" && Object.hasOwn(obj, k))
			)
				return false;
		}
		if (properties) {
			for (const [key, propertySchema] of Object.entries(properties))
				if (
					Object.hasOwn(obj, key) &&
					!personalParametersMatch(propertySchema, obj[key])
				)
					return false;
		}
		if (s.additionalProperties !== undefined) {
			const extra = Object.keys(obj).filter(
				(k) => !(properties && Object.hasOwn(properties, k)),
			);
			if (s.additionalProperties === false && extra.length) return false;
			if (
				typeof s.additionalProperties === "object" &&
				!extra.every((k) =>
					personalParametersMatch(s.additionalProperties, obj[k]),
				)
			)
				return false;
		}
		if (
			typeof s.minProperties === "number" &&
			Object.keys(obj).length < s.minProperties
		)
			return false;
		if (
			typeof s.maxProperties === "number" &&
			Object.keys(obj).length > s.maxProperties
		)
			return false;
	}
	return true;
}

export type PersonalMcpDecision =
	| "automatic"
	| "pending_confirmation"
	| "forbidden";

export type PersonalMcpDecisionReason =
	| "unknown_service"
	| "unknown_operation"
	| "parameters_not_allowed"
	| "read_only_scope_missing"
	| "policy_forbidden";

export type PersonalMcpOperationAccess =
	| { decision: "automatic" }
	| {
			decision: "pending_confirmation";
			reason:
				| "unknown_service"
				| "unknown_operation"
				| "parameters_not_allowed"
				| "read_only_scope_missing";
	  }
	| { decision: "forbidden"; reason: "policy_forbidden" };

/**
 * The platform decision for a selected operation: automatic only when a trusted rule names this exact service and raw
 * operation, the connection carries any required read-only scope, and (when checking a call) the arguments satisfy
 * its parameter constraints. Everything else waits for one-time confirmation; explicitly forbidden stays forbidden.
 */
export function personalOperationAccess({
	url,
	policy,
	tool,
	grantedScope,
	args,
	checkArgs = false,
}: {
	url: string;
	policy: PersonalMcpPolicy;
	tool: Pick<PersonalMcpTool, "name" | "description" | "inputSchema">;
	grantedScope?: string | null;
	args?: Record<string, unknown>;
	checkArgs?: boolean;
}): PersonalMcpOperationAccess {
	let normalized: string;
	try {
		normalized = normalizePersonalServiceUrl(url);
	} catch {
		return { decision: "pending_confirmation", reason: "unknown_service" };
	}
	const services = policy.services.filter((service) => {
		try {
			return normalizePersonalServiceUrl(service.url) === normalized;
		} catch {
			return false;
		}
	});
	if (!services.length)
		return { decision: "pending_confirmation", reason: "unknown_service" };
	const rule = services
		.map((service) =>
			Object.hasOwn(service.operations, tool.name)
				? service.operations[tool.name]
				: undefined,
		)
		.find((rule) => rule !== undefined);
	if (!rule)
		return { decision: "pending_confirmation", reason: "unknown_operation" };
	if (rule.mode === "forbidden")
		return { decision: "forbidden", reason: "policy_forbidden" };
	if (rule.readOnlyScope) {
		const scopes = (grantedScope ?? "").split(/\s+/).filter(Boolean);
		if (!scopes.includes(rule.readOnlyScope))
			return {
				decision: "pending_confirmation",
				reason: "read_only_scope_missing",
			};
	}
	if (rule.parameters !== undefined) {
		if (
			!schemaSupported(rule.parameters) ||
			(checkArgs && !personalParametersMatch(rule.parameters, args ?? {}))
		)
			return {
				decision: "pending_confirmation",
				reason: "parameters_not_allowed",
			};
	}
	return { decision: "automatic" };
}
