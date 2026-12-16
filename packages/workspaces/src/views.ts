import { db } from "@orqestra/db";
import {
	type IssuePriority,
	type IssueStatusType,
	issueStatus,
	issueType,
	type WorkspaceViewScope,
	workspace,
	workspaceView,
} from "@orqestra/db/schema";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { requireMember, WorkspaceError } from "./index.ts";

export type { WorkspaceViewScope } from "@orqestra/db/schema";

export type IssueViewMode = "list" | "board";
export type IssueGrouping = "status" | "priority" | "person";
export type IssueOrdering = "updated" | "created" | "priority";
export type IssuePersonFilter = "all" | "me" | "my-agents";
export type IssueDisplayProperty =
	| "status"
	| "priority"
	| "participants"
	| "links"
	| "updated";

/** The saved Issue view configuration: filters, layout and visible row properties. */
export type WorkspaceViewConfig = {
	view: IssueViewMode;
	group: IssueGrouping;
	order: IssueOrdering;
	typeId: string | null;
	statusId: string | null;
	statusTypes?: IssueStatusType[];
	priority: IssuePriority | null;
	person: IssuePersonFilter;
	q: string;
	display: IssueDisplayProperty[];
};

/** A saved Workspace Issue view as stored. */
export type WorkspaceView = Omit<
	typeof workspaceView.$inferSelect,
	"config"
> & {
	config: WorkspaceViewConfig;
};

export type CreateWorkspaceViewInput = {
	name: string;
	scope: WorkspaceViewScope;
	config: unknown;
	isDefault?: boolean;
};

export type UpdateWorkspaceViewInput = {
	name?: string;
	config?: unknown;
	position?: number;
	isDefault?: boolean;
};

const VIEWS = new Set<IssueViewMode>(["list", "board"]);
const GROUPINGS = new Set<IssueGrouping>(["status", "priority", "person"]);
const ORDERINGS = new Set<IssueOrdering>(["updated", "created", "priority"]);
const PEOPLE = new Set<IssuePersonFilter>(["all", "me", "my-agents"]);
const PRIORITIES = new Set<IssuePriority>(["low", "normal", "high", "urgent"]);
const STATUS_TYPES: IssueStatusType[] = ["todo", "active", "done", "canceled"];
const DISPLAY_PROPERTIES: IssueDisplayProperty[] = [
	"status",
	"priority",
	"participants",
	"links",
	"updated",
];
const CONFIG_KEYS = new Set([
	"view",
	"group",
	"order",
	"typeId",
	"statusId",
	"statusTypes",
	"priority",
	"person",
	"q",
	"display",
]);
const MAX_NAME = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidConfig(message: string): never {
	throw new WorkspaceError(message, "config", "invalid_config");
}

function viewName(raw: unknown): string {
	if (typeof raw !== "string")
		throw new WorkspaceError("The name is required", "name", "required");
	const name = raw.trim();
	if (!name)
		throw new WorkspaceError("The name is required", "name", "required");
	if (name.length > MAX_NAME)
		throw new WorkspaceError(
			`The name is at most ${MAX_NAME} characters`,
			"name",
			"too_long",
		);
	return name;
}

function viewScope(raw: unknown): WorkspaceViewScope {
	if (raw !== "shared" && raw !== "personal")
		throw new WorkspaceError(
			"The scope must be shared or personal",
			"scope",
			"invalid_scope",
		);
	return raw;
}

function optionalEnum<T extends string>(
	raw: unknown,
	values: Set<T>,
	fallback: T,
	message: string,
): T {
	if (raw === undefined) return fallback;
	if (typeof raw !== "string" || !values.has(raw as T)) invalidConfig(message);
	return raw as T;
}

function optionalNullable<T extends string>(
	raw: unknown,
	values: Set<T>,
	message: string,
): T | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== "string" || !values.has(raw as T)) invalidConfig(message);
	return raw as T;
}

/** Validates and normalizes a view config, rejecting unknown keys and references outside the Workspace. */
async function viewConfig(
	workspaceId: string,
	raw: unknown,
): Promise<WorkspaceViewConfig> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		invalidConfig("The view config must be an object");
	const input = raw as Record<string, unknown>;
	for (const key of Object.keys(input))
		if (!CONFIG_KEYS.has(key))
			invalidConfig(`Unknown view config field: ${key}`);

	const view = optionalEnum(
		input.view,
		VIEWS,
		"board",
		"The view must be list or board",
	);
	const group = optionalEnum(
		input.group,
		GROUPINGS,
		"status",
		"The group must be status, priority or person",
	);
	const order = optionalEnum(
		input.order,
		ORDERINGS,
		"updated",
		"The order must be updated, created or priority",
	);
	const priority = optionalNullable(
		input.priority,
		PRIORITIES,
		"The priority must be low, normal, high or urgent",
	);
	const person = optionalEnum(
		input.person,
		PEOPLE,
		"all",
		"The person filter must be all, me or my-agents",
	);
	if (input.q !== undefined && typeof input.q !== "string")
		invalidConfig("The search text must be a string");
	const q = typeof input.q === "string" ? input.q.trim() : "";

	let display = [...DISPLAY_PROPERTIES];
	if (input.display !== undefined) {
		if (!Array.isArray(input.display))
			invalidConfig("The display properties must be a list");
		for (const property of input.display)
			if (
				typeof property !== "string" ||
				!DISPLAY_PROPERTIES.includes(property as IssueDisplayProperty)
			)
				invalidConfig(`Unknown display property: ${String(property)}`);
		const requested = new Set(input.display as string[]);
		display = DISPLAY_PROPERTIES.filter((property) => requested.has(property));
	}

	let statusTypes: IssueStatusType[] | undefined;
	if (input.statusTypes !== undefined) {
		if (!Array.isArray(input.statusTypes))
			invalidConfig("statusTypes must be a list");
		for (const type of input.statusTypes)
			if (
				typeof type !== "string" ||
				!STATUS_TYPES.includes(type as IssueStatusType)
			)
				invalidConfig(`Unknown Status type: ${String(type)}`);
		const requested = new Set(input.statusTypes as string[]);
		statusTypes = STATUS_TYPES.filter((type) => requested.has(type));
	}

	let typeId: string | null = null;
	if (input.typeId !== undefined && input.typeId !== null) {
		if (typeof input.typeId !== "string" || !UUID.test(input.typeId))
			invalidConfig("typeId must be a UUID or null");
		const [found] = await db
			.select({ id: issueType.id })
			.from(issueType)
			.where(
				and(
					eq(issueType.id, input.typeId),
					eq(issueType.workspaceId, workspaceId),
				),
			);
		if (!found)
			throw new WorkspaceError(
				"The Type is not in this Workspace",
				"config",
				"invalid_reference",
			);
		typeId = input.typeId;
	}

	let statusId: string | null = null;
	if (input.statusId !== undefined && input.statusId !== null) {
		if (typeof input.statusId !== "string" || !UUID.test(input.statusId))
			invalidConfig("statusId must be a UUID or null");
		const [found] = await db
			.select({ id: issueStatus.id })
			.from(issueStatus)
			.where(
				and(
					eq(issueStatus.id, input.statusId),
					eq(issueStatus.workspaceId, workspaceId),
				),
			);
		if (!found)
			throw new WorkspaceError(
				"The Status is not in this Workspace",
				"config",
				"invalid_reference",
			);
		statusId = input.statusId;
	}

	return {
		view,
		group,
		order,
		typeId,
		statusId,
		...(statusTypes === undefined ? {} : { statusTypes }),
		priority,
		person,
		q,
		display,
	};
}

function asWorkspaceView(
	row: typeof workspaceView.$inferSelect,
): WorkspaceView {
	return { ...row, config: row.config as unknown as WorkspaceViewConfig };
}

/** Refuses writes to a Workspace that is not active; requireMember already hides one being purged. */
async function requireActiveWorkspace(workspaceId: string) {
	const [row] = await db
		.select({ state: workspace.state })
		.from(workspace)
		.where(eq(workspace.id, workspaceId));
	if (row?.state !== "active")
		throw new WorkspaceError(
			"This Workspace is archived and read-only",
			"workspace",
			"archived",
		);
}

/** Refuses unless the caller may change this view, returning it; personal views of others read as missing. */
async function requireViewWriter(
	userId: string,
	workspaceId: string,
	viewId: string,
): Promise<typeof workspaceView.$inferSelect> {
	const role = await requireMember("user", userId, workspaceId);
	const [current] = await db
		.select()
		.from(workspaceView)
		.where(
			and(
				eq(workspaceView.id, viewId),
				eq(workspaceView.workspaceId, workspaceId),
			),
		);
	if (!current)
		throw new WorkspaceError("View not found", "viewId", "not_found");
	if (current.scope === "shared") {
		if (role === "viewer")
			throw new WorkspaceError(
				"Only the Owner or an Editor may change shared views",
				"workspace",
				"forbidden",
			);
	} else if (current.ownerUserId !== userId)
		throw new WorkspaceError("View not found", "viewId", "not_found");
	await requireActiveWorkspace(workspaceId);
	return current;
}

/** Clears the default of every other view in the same scope and owner list. */
async function clearOtherDefault(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
	current: Pick<
		typeof workspaceView.$inferSelect,
		"workspaceId" | "scope" | "ownerUserId" | "id"
	>,
) {
	await tx
		.update(workspaceView)
		.set({ isDefault: false })
		.where(
			and(
				eq(workspaceView.workspaceId, current.workspaceId),
				eq(workspaceView.scope, current.scope),
				current.ownerUserId === null
					? isNull(workspaceView.ownerUserId)
					: eq(workspaceView.ownerUserId, current.ownerUserId),
				sql`${workspaceView.id} <> ${current.id}`,
				eq(workspaceView.isDefault, true),
			),
		);
}

/** The Workspace's shared views plus the caller's personal ones, in display order; any Member may read them. */
export async function listWorkspaceViews(
	userId: string,
	workspaceId: string,
): Promise<WorkspaceView[]> {
	await requireMember("user", userId, workspaceId);
	const rows = await db
		.select()
		.from(workspaceView)
		.where(
			and(
				eq(workspaceView.workspaceId, workspaceId),
				or(
					eq(workspaceView.scope, "shared"),
					and(
						eq(workspaceView.scope, "personal"),
						eq(workspaceView.ownerUserId, userId),
					),
				),
			),
		)
		.orderBy(
			sql`case when ${workspaceView.scope} = 'shared' then 0 else 1 end`,
			asc(workspaceView.position),
			asc(workspaceView.createdAt),
		);
	return rows.map(asWorkspaceView);
}

/** Saves a new shared or personal view at the end of its list. */
export async function createWorkspaceView(
	userId: string,
	workspaceId: string,
	input: CreateWorkspaceViewInput,
): Promise<WorkspaceView> {
	const role = await requireMember("user", userId, workspaceId);
	const scope = viewScope(input.scope);
	if (scope === "shared" && role === "viewer")
		throw new WorkspaceError(
			"Only the Owner or an Editor may change shared views",
			"workspace",
			"forbidden",
		);
	await requireActiveWorkspace(workspaceId);
	const name = viewName(input.name);
	const config = await viewConfig(workspaceId, input.config);
	const ownerUserId = scope === "personal" ? userId : null;
	const isDefault = input.isDefault ?? false;
	if (typeof isDefault !== "boolean")
		throw new WorkspaceError(
			"isDefault must be a boolean",
			"isDefault",
			"invalid_default",
		);
	return db.transaction(async (tx) => {
		const [{ next }] = await tx
			.select({
				next: sql<number>`coalesce(max(${workspaceView.position}), -1) + 1`,
			})
			.from(workspaceView)
			.where(
				and(
					eq(workspaceView.workspaceId, workspaceId),
					eq(workspaceView.scope, scope),
					ownerUserId === null
						? isNull(workspaceView.ownerUserId)
						: eq(workspaceView.ownerUserId, ownerUserId),
				),
			);
		if (isDefault)
			await tx
				.update(workspaceView)
				.set({ isDefault: false })
				.where(
					and(
						eq(workspaceView.workspaceId, workspaceId),
						eq(workspaceView.scope, scope),
						ownerUserId === null
							? isNull(workspaceView.ownerUserId)
							: eq(workspaceView.ownerUserId, ownerUserId),
						eq(workspaceView.isDefault, true),
					),
				);
		const [created] = await tx
			.insert(workspaceView)
			.values({
				workspaceId,
				name,
				scope,
				ownerUserId,
				config: config as unknown as Record<string, unknown>,
				position: next,
				isDefault,
				createdByUserId: userId,
			})
			.returning();
		return asWorkspaceView(created);
	});
}

/** Renames, reconfigures, reorders or re-defaults a view; setting one default clears the old one in its list. */
export async function updateWorkspaceView(
	userId: string,
	workspaceId: string,
	viewId: string,
	input: UpdateWorkspaceViewInput,
): Promise<WorkspaceView> {
	const current = await requireViewWriter(userId, workspaceId, viewId);
	const changes: Partial<typeof workspaceView.$inferInsert> = {};
	if (input.name !== undefined) changes.name = viewName(input.name);
	if (input.config !== undefined)
		changes.config = (await viewConfig(
			workspaceId,
			input.config,
		)) as unknown as Record<string, unknown>;
	if (input.position !== undefined) {
		if (
			typeof input.position !== "number" ||
			!Number.isInteger(input.position) ||
			input.position < 0
		)
			throw new WorkspaceError(
				"The position must be a non-negative integer",
				"position",
				"invalid_position",
			);
		changes.position = input.position;
	}
	if (input.isDefault !== undefined) {
		if (typeof input.isDefault !== "boolean")
			throw new WorkspaceError(
				"isDefault must be a boolean",
				"isDefault",
				"invalid_default",
			);
		changes.isDefault = input.isDefault;
	}
	if (!Object.keys(changes).length) return asWorkspaceView(current);
	return db.transaction(async (tx) => {
		if (changes.isDefault === true) await clearOtherDefault(tx, current);
		const [saved] = await tx
			.update(workspaceView)
			.set({ ...changes, updatedAt: new Date() })
			.where(
				and(
					eq(workspaceView.id, viewId),
					eq(workspaceView.workspaceId, workspaceId),
				),
			)
			.returning();
		return asWorkspaceView(saved);
	});
}

/** Deletes a view the caller may change. */
export async function deleteWorkspaceView(
	userId: string,
	workspaceId: string,
	viewId: string,
): Promise<void> {
	await requireViewWriter(userId, workspaceId, viewId);
	await db
		.delete(workspaceView)
		.where(
			and(
				eq(workspaceView.id, viewId),
				eq(workspaceView.workspaceId, workspaceId),
			),
		);
}
