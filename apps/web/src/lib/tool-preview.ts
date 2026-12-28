/**
 * The times a Tool preview shows: when the preview was generated, and each personal MCP Server's own last real
 * check. A Server never shows the preview's generation time as its check time.
 */
export function toolPreviewTimes(
	preview: {
		checkedAt: string;
		personalMcp: readonly { id: string; checkedAt: string | null }[];
	},
	format: (iso: string) => string,
) {
	return {
		generated: format(preview.checkedAt),
		servers: new Map(
			preview.personalMcp.map((server) => [
				server.id,
				server.checkedAt === null ? null : format(server.checkedAt),
			]),
		),
	};
}
