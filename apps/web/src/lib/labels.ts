import type { ActivityEvent } from "#/lib/threads";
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

/** How each Workspace Activity kind reads; `Record` makes a new server kind a type error. */
export const activityKindLabels: Record<ActivityEvent["kind"], () => string> = {
	issue_created: m.activity_issue_created,
	issue_deleted: m.activity_issue_deleted,
	status_changed: m.activity_status_changed,
	issue_participant_added: m.activity_issue_participant_added,
	issue_participant_removed: m.activity_issue_participant_removed,
	link_added: m.activity_link_added,
	link_removed: m.activity_link_removed,
	run_started: m.activity_run_started,
	run_ended: m.activity_run_ended,
	member_added: m.activity_member_added,
	member_removed: m.activity_member_removed,
	member_role_changed: m.activity_member_role_changed,
	agent_config_changed: m.activity_agent_config_changed,
};

export const activityKindLabel = (kind: ActivityEvent["kind"]) =>
	activityKindLabels[kind]();
