import { Dialog } from "@base-ui/react/dialog";
import { SlidersHorizontalIcon, XIcon } from "lucide-react";
import { Button } from "#/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group";
import {
	type IssueDisplayProperty,
	type IssueGrouping,
	type IssueOrdering,
	type IssueView,
	type IssueViewMode,
	issueDisplayProperties,
} from "#/lib/project-view";
import { m } from "#/paraglide/messages";

const views: { value: IssueViewMode; label: () => string }[] = [
	{ value: "list", label: m.board_list },
	{ value: "board", label: m.board_board },
];

const groupings: { value: IssueGrouping; label: () => string }[] = [
	{ value: "status", label: m.issue_group_status },
	{ value: "priority", label: m.issue_group_priority },
	{ value: "person", label: m.issue_group_person },
];

const orderings: { value: IssueOrdering; label: () => string }[] = [
	{ value: "updated", label: m.issue_order_updated },
	{ value: "created", label: m.issue_order_created },
	{ value: "priority", label: m.issue_order_priority },
];

const propertyLabels: Record<IssueDisplayProperty, () => string> = {
	status: m.issue_status,
	priority: m.issue_priority,
	participants: m.issue_participants,
	links: m.board_links,
	updated: m.board_updated,
};

/** The Display options dialog: layout, grouping, ordering and which row properties show. */
export function IssueDisplayOptions({
	view,
	onChange,
}: {
	view: IssueView;
	onChange: (patch: Partial<IssueView>) => void;
}) {
	const setDisplay = (property: IssueDisplayProperty, shown: boolean) => {
		onChange({
			display: issueDisplayProperties.filter((item) =>
				item === property ? shown : view.display.includes(item),
			),
		});
	};

	return (
		<Dialog.Root>
			<Dialog.Trigger render={<Button variant="outline" size="sm" />}>
				<SlidersHorizontalIcon data-icon="inline-start" />
				{m.issue_display_options()}
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/10 backdrop-blur-xs" />
				<Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg">
					<div className="flex items-center justify-between gap-2">
						<Dialog.Title className="font-medium">
							{m.issue_display_options()}
						</Dialog.Title>
						<Dialog.Close
							render={
								<Button variant="ghost" size="icon-sm" aria-label={m.close()} />
							}
						>
							<XIcon />
						</Dialog.Close>
					</div>
					<section className="flex flex-col gap-2">
						<h3 className="text-sm font-medium">{m.issue_display_view()}</h3>
						<ToggleGroup
							variant="outline"
							size="sm"
							spacing={0}
							value={[view.view]}
							onValueChange={([value]) =>
								value && onChange({ view: value as IssueViewMode })
							}
						>
							{views.map((item) => (
								<ToggleGroupItem key={item.value} value={item.value}>
									{item.label()}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					</section>
					<section className="flex flex-col gap-2">
						<h3 className="text-sm font-medium">
							{m.issue_display_grouping()}
						</h3>
						<ToggleGroup
							variant="outline"
							size="sm"
							spacing={0}
							value={[view.group]}
							onValueChange={([value]) =>
								value && onChange({ group: value as IssueGrouping })
							}
						>
							{groupings.map((item) => (
								<ToggleGroupItem key={item.value} value={item.value}>
									{item.label()}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					</section>
					<section className="flex flex-col gap-2">
						<h3 className="text-sm font-medium">
							{m.issue_display_ordering()}
						</h3>
						<ToggleGroup
							variant="outline"
							size="sm"
							spacing={0}
							value={[view.order]}
							onValueChange={([value]) =>
								value && onChange({ order: value as IssueOrdering })
							}
						>
							{orderings.map((item) => (
								<ToggleGroupItem key={item.value} value={item.value}>
									{item.label()}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					</section>
					<section className="flex flex-col gap-2">
						<h3 className="text-sm font-medium">
							{m.issue_display_properties()}
						</h3>
						<div className="flex flex-col gap-2">
							{issueDisplayProperties.map((property) => (
								<label
									key={property}
									className="flex items-center gap-2 text-sm"
								>
									<input
										type="checkbox"
										className="size-4 accent-foreground"
										checked={view.display.includes(property)}
										onChange={(event) =>
											setDisplay(property, event.currentTarget.checked)
										}
									/>
									{propertyLabels[property]()}
								</label>
							))}
						</div>
					</section>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
