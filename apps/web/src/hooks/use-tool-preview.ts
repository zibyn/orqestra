import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { type Api, api, ok } from "#/lib/api";

const app = getRouteApi("/_app");

export type ToolPreview = NonNullable<
	Awaited<ReturnType<Api["api"]["tool-preview"]["get"]>>["data"]
>;

/**
 * What a Conversation, or a new Conversation's picked Agent, can use now. The query key includes the signed-in User,
 * the Agent or Conversation and its Incognito choice, so switching identity, Agent or reconnecting refreshes it
 * without touching the Composer's draft or picks.
 */
export function useToolPreview({
	conversationId,
	agentId,
	incognito,
}: {
	conversationId?: string;
	agentId?: string;
	incognito?: boolean;
}) {
	const { user } = app.useRouteContext();
	return useQuery({
		queryKey: [
			"tool-preview",
			user.id,
			conversationId ?? null,
			agentId ?? null,
			!!incognito,
		],
		queryFn: () =>
			ok(
				api().api["tool-preview"].get({
					query: conversationId
						? { conversationId }
						: {
								agentId,
								...(incognito ? { incognito: "true" as const } : {}),
							},
				}),
			),
		enabled: !!conversationId || !!agentId,
		staleTime: 0,
		refetchOnMount: "always",
		refetchOnWindowFocus: true,
	});
}
