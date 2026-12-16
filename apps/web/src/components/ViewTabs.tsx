import { Tabs, TabsList, TabsTrigger } from "#/components/ui/tabs";
import {
	builtInViewId,
	builtInViews,
	type IssueView,
} from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

/**
 * The Issues page's built-in view tabs: All, Active, My items and My agents. Selecting one applies its
 * local presentation settings to the URL; custom filters appear on the Add filter toolbar instead.
 */
export function ViewTabs({
	view,
	onSelectView,
}: {
	view: IssueView;
	onSelectView: (view: IssueView) => void;
}) {
	const activeBuiltIn = builtInViewId(view);

	function selectTab(value: unknown) {
		if (typeof value !== "string") return;
		const item = builtInViews.find((candidate) => candidate.id === value);
		if (!item) return;
		onSelectView({
			...item.view,
			...(item.view.statusTypes === undefined
				? {}
				: { statusTypes: [...item.view.statusTypes] }),
			display: [...item.view.display],
			preset: item.id,
		});
	}

	return (
		<div className="flex flex-wrap items-center gap-1 border-b">
			<Tabs value={activeBuiltIn} onValueChange={selectTab} className="gap-0">
				<TabsList
					variant="line"
					aria-label={m.workspace_tab_issues()}
					className="flex-wrap"
				>
					{builtInViews.map((item) => (
						<TabsTrigger key={item.id} type="button" value={item.id}>
							{item.label()}
						</TabsTrigger>
					))}
				</TabsList>
			</Tabs>
		</div>
	);
}
