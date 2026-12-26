/** The normalized arguments a one-time Personal MCP approval shows, in full and without truncation. */
export const formatPersonalMcpApprovalArguments = (
	args: Record<string, unknown>,
) => JSON.stringify(args, null, 2) ?? "{}";

/** Whether the Owner can approve this request: the server marked it showable in full and the User may write. */
export const canApprovePersonalMcpApproval = (
	approval: { approvable: boolean },
	canWrite: boolean,
) => canWrite && approval.approvable;
