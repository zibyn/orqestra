import type { IssueDisplayProperty } from "#/lib/project-view";
import { m } from "#/paraglide/messages";

export type ProjectUpdateHealth = "on_track" | "at_risk" | "off_track";

export const roleLabels: Record<"owner" | "editor" | "viewer", () => string> = {
	owner: m.project_role_owner,
	editor: m.project_role_editor,
	viewer: m.project_role_viewer,
};

export const healthLabels: Record<ProjectUpdateHealth, () => string> = {
	on_track: m.project_update_health_on_track,
	at_risk: m.project_update_health_at_risk,
	off_track: m.project_update_health_off_track,
};

export const healthClasses: Record<ProjectUpdateHealth, string> = {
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
