import type { IssueDisplayProperty } from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

export const roleLabels: Record<"owner" | "editor" | "viewer", () => string> = {
	owner: m.workspace_role_owner,
	editor: m.workspace_role_editor,
	viewer: m.workspace_role_viewer,
};

export const issuePropertyLabels: Record<IssueDisplayProperty, () => string> = {
	status: m.issue_status,
	participants: m.issue_participants,
	links: m.issue_property_links,
	updated: m.issue_property_updated,
};
