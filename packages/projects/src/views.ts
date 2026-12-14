import { db } from "@orqestra/db";
import {
	type IssuePriority,
	type IssueStatusType,
	issueStatus,
	issueType,
	type ProjectViewScope,
	project,
	projectView,
} from "@orqestra/db/schema";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { ProjectError, requireMember } from "./index.ts";

export type { ProjectViewScope } from "@orqestra/db/schema";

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
export type ProjectViewConfig = {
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

/** A saved Project Issue view as stored. */
export type ProjectView = Omit<typeof projectView.$inferSelect, "config"> & {
	config: ProjectViewConfig;
};

export type CreateProjectViewInput = {
	name: string;
	scope: ProjectViewScope;
	config: unknown;
	isDefault?: boolean;
};

export type UpdateProjectViewInput = {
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
	throw new ProjectError(message, "config", "invalid_config");
}

function viewName(raw: unknown): string {
	if (typeof raw !== "string")
		throw new ProjectError("The name is required", "name", "required");
	const name = raw.trim();
	if (!name) throw new ProjectError("The name is required", "name", "required");
	if (name.length > MAX_NAME)
		throw new ProjectError(
			`The name is at most ${MAX_NAME} characters`,
			"name",
			"too_long",
		);
	return name;
}

function viewScope(raw: unknown): ProjectViewScope {
	if (raw !== "shared" && raw !== "personal")
		throw new ProjectError(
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

/** Validates and normalizes a view config, rejecting unknown keys and references outside the Project. */
async function viewConfig(
	projectId: string,
	raw: unknown,
): Promise<ProjectViewConfig> {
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
				and(eq(issueType.id, input.typeId), eq(issueType.projectId, projectId)),
			);
		if (!found)
			throw new ProjectError(
				"The Type is not in this Project",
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
					eq(issueStatus.projectId, projectId),
				),
			);
		if (!found)
			throw new ProjectError(
				"The Status is not in this Project",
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

function asProjectView(row: typeof projectView.$inferSelect): ProjectView {
	return { ...row, config: row.config as unknown as ProjectViewConfig };
}

/** Refuses writes to a Project that is not active; requireMember already hides one being purged. */
async function requireActiveProject(projectId: string) {
	const [row] = await db
		.select({ state: project.state })
		.from(project)
		.where(eq(project.id, projectId));
	if (row?.state !== "active")
		throw new ProjectError(
			"This Project is archived and read-only",
			"project",
			"archived",
		);
}

/** Refuses unless the caller may change this view, returning it; personal views of others read as missing. */
async function requireViewWriter(
	userId: string,
	projectId: string,
	viewId: string,
): Promise<typeof projectView.$inferSelect> {
	const role = await requireMember("user", userId, projectId);
	const [current] = await db
		.select()
		.from(projectView)
		.where(
			and(eq(projectView.id, viewId), eq(projectView.projectId, projectId)),
		);
	if (!current) throw new ProjectError("View not found", "viewId", "not_found");
	if (current.scope === "shared") {
		if (role === "viewer")
			throw new ProjectError(
				"Only the Owner or an Editor may change shared views",
				"project",
				"forbidden",
			);
	} else if (current.ownerUserId !== userId)
		throw new ProjectError("View not found", "viewId", "not_found");
	await requireActiveProject(projectId);
	return current;
}

/** Clears the default of every other view in the same scope and owner list. */
async function clearOtherDefault(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
	current: Pick<
		typeof projectView.$inferSelect,
		"projectId" | "scope" | "ownerUserId" | "id"
	>,
) {
	await tx
		.update(projectView)
		.set({ isDefault: false })
		.where(
			and(
				eq(projectView.projectId, current.projectId),
				eq(projectView.scope, current.scope),
				current.ownerUserId === null
					? isNull(projectView.ownerUserId)
					: eq(projectView.ownerUserId, current.ownerUserId),
				sql`${projectView.id} <> ${current.id}`,
				eq(projectView.isDefault, true),
			),
		);
}

/** The Project's shared views plus the caller's personal ones, in display order; any Member may read them. */
export async function listProjectViews(
	userId: string,
	projectId: string,
): Promise<ProjectView[]> {
	await requireMember("user", userId, projectId);
	const rows = await db
		.select()
		.from(projectView)
		.where(
			and(
				eq(projectView.projectId, projectId),
				or(
					eq(projectView.scope, "shared"),
					and(
						eq(projectView.scope, "personal"),
						eq(projectView.ownerUserId, userId),
					),
				),
			),
		)
		.orderBy(
			sql`case when ${projectView.scope} = 'shared' then 0 else 1 end`,
			asc(projectView.position),
			asc(projectView.createdAt),
		);
	return rows.map(asProjectView);
}

/** Saves a new shared or personal view at the end of its list. */
export async function createProjectView(
	userId: string,
	projectId: string,
	input: CreateProjectViewInput,
): Promise<ProjectView> {
	const role = await requireMember("user", userId, projectId);
	const scope = viewScope(input.scope);
	if (scope === "shared" && role === "viewer")
		throw new ProjectError(
			"Only the Owner or an Editor may change shared views",
			"project",
			"forbidden",
		);
	await requireActiveProject(projectId);
	const name = viewName(input.name);
	const config = await viewConfig(projectId, input.config);
	const ownerUserId = scope === "personal" ? userId : null;
	const isDefault = input.isDefault ?? false;
	if (typeof isDefault !== "boolean")
		throw new ProjectError(
			"isDefault must be a boolean",
			"isDefault",
			"invalid_default",
		);
	return db.transaction(async (tx) => {
		const [{ next }] = await tx
			.select({
				next: sql<number>`coalesce(max(${projectView.position}), -1) + 1`,
			})
			.from(projectView)
			.where(
				and(
					eq(projectView.projectId, projectId),
					eq(projectView.scope, scope),
					ownerUserId === null
						? isNull(projectView.ownerUserId)
						: eq(projectView.ownerUserId, ownerUserId),
				),
			);
		if (isDefault)
			await tx
				.update(projectView)
				.set({ isDefault: false })
				.where(
					and(
						eq(projectView.projectId, projectId),
						eq(projectView.scope, scope),
						ownerUserId === null
							? isNull(projectView.ownerUserId)
							: eq(projectView.ownerUserId, ownerUserId),
						eq(projectView.isDefault, true),
					),
				);
		const [created] = await tx
			.insert(projectView)
			.values({
				projectId,
				name,
				scope,
				ownerUserId,
				config: config as unknown as Record<string, unknown>,
				position: next,
				isDefault,
				createdByUserId: userId,
			})
			.returning();
		return asProjectView(created);
	});
}

/** Renames, reconfigures, reorders or re-defaults a view; setting one default clears the old one in its list. */
export async function updateProjectView(
	userId: string,
	projectId: string,
	viewId: string,
	input: UpdateProjectViewInput,
): Promise<ProjectView> {
	const current = await requireViewWriter(userId, projectId, viewId);
	const changes: Partial<typeof projectView.$inferInsert> = {};
	if (input.name !== undefined) changes.name = viewName(input.name);
	if (input.config !== undefined)
		changes.config = (await viewConfig(
			projectId,
			input.config,
		)) as unknown as Record<string, unknown>;
	if (input.position !== undefined) {
		if (
			typeof input.position !== "number" ||
			!Number.isInteger(input.position) ||
			input.position < 0
		)
			throw new ProjectError(
				"The position must be a non-negative integer",
				"position",
				"invalid_position",
			);
		changes.position = input.position;
	}
	if (input.isDefault !== undefined) {
		if (typeof input.isDefault !== "boolean")
			throw new ProjectError(
				"isDefault must be a boolean",
				"isDefault",
				"invalid_default",
			);
		changes.isDefault = input.isDefault;
	}
	if (!Object.keys(changes).length) return asProjectView(current);
	return db.transaction(async (tx) => {
		if (changes.isDefault === true) await clearOtherDefault(tx, current);
		const [saved] = await tx
			.update(projectView)
			.set({ ...changes, updatedAt: new Date() })
			.where(
				and(eq(projectView.id, viewId), eq(projectView.projectId, projectId)),
			)
			.returning();
		return asProjectView(saved);
	});
}

/** Deletes a view the caller may change. */
export async function deleteProjectView(
	userId: string,
	projectId: string,
	viewId: string,
): Promise<void> {
	await requireViewWriter(userId, projectId, viewId);
	await db
		.delete(projectView)
		.where(
			and(eq(projectView.id, viewId), eq(projectView.projectId, projectId)),
		);
}
