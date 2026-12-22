// No Node imports: browser code can use this module (as @orqestra/db/shared)

/** Whether a person keeps an Issue open for work or has closed it; execution progress is separate. */
export const ISSUE_STATUSES = ["open", "closed"] as const;

/** An Issue's status. */
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

/** Why a User was put in their Inbox. */
export const ATTENTION_REASONS = [
	"mention",
	"reply",
	"assigned",
	"question",
	"delivery",
	"run_failed",
] as const;

/** An Attention reason. */
export type AttentionReason = (typeof ATTENTION_REASONS)[number];

/** Every kind of work an Issue shows on the Workbench, My Work and Inbox. */
export const WORK_KINDS = [
	"question",
	"run_failed",
	"delivery",
	"execution",
	"mention",
	"reply",
	"assigned",
	"draft",
] as const;

/** A kind of work item. */
export type WorkKind = (typeof WORK_KINDS)[number];

/** Every Work kind filter, including `review` for unreviewed deliveries. */
export const WORK_KIND_FILTERS = [...WORK_KINDS, "review"] as const;

/** A Work kind filter. */
export type WorkKindFilter = (typeof WORK_KIND_FILTERS)[number];

/** Where a Work item appears on the Workbench: waiting on a person, running, or recently delivered. */
export const WORK_CATEGORIES = ["needs_me", "in_progress", "delivery"] as const;

/** A Work category. */
export type WorkCategory = (typeof WORK_CATEGORIES)[number];
