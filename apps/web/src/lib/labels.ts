import type { IssueDisplayProperty } from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

export type WorkspaceUpdateHealth = "on_track" | "at_risk" | "off_track";

export const roleLabels: Record<"owner" | "editor" | "viewer", () => string> = {
	owner: m.workspace_role_owner,
	editor: m.workspace_role_editor,
	viewer: m.workspace_role_viewer,
};

export const healthLabels: Record<WorkspaceUpdateHealth, () => string> = {
	on_track: m.workspace_update_health_on_track,
	at_risk: m.workspace_update_health_at_risk,
	off_track: m.workspace_update_health_off_track,
};

export const healthClasses: Record<WorkspaceUpdateHealth, string> = {
	on_track: "border-success/40 text-success",
	at_risk: "border-warning/40 text-warning",
	off_track: "",
};

export const issuePropertyLabels: Record<IssueDisplayProperty, () => string> = {
	status: m.issue_status,
	priority: m.issue_priority,
	participants: m.issue_participants,
	links: m.board_links,
	updated: m.board_updated,
};
