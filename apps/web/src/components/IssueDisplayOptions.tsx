import { SlidersHorizontalIcon, XIcon } from "lucide-react";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "#/components/ui/dialog";
import {
	Field,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
	FieldTitle,
} from "#/components/ui/field";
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
		<Dialog>
			<DialogTrigger render={<Button variant="outline" size="sm" />}>
				<SlidersHorizontalIcon data-icon="inline-start" />
				{m.issue_display_options()}
			</DialogTrigger>
			<DialogContent
				showCloseButton={false}
				className="flex flex-col gap-4 p-4 sm:max-w-[28rem]"
			>
				<DialogHeader className="flex-row items-center justify-between gap-2">
					<DialogTitle>{m.issue_display_options()}</DialogTitle>
					<DialogClose
						render={
							<Button variant="ghost" size="icon-sm" aria-label={m.close()} />
						}
					>
						<XIcon />
					</DialogClose>
				</DialogHeader>
				<Field className="gap-2">
					<FieldTitle id="display-view">{m.issue_display_view()}</FieldTitle>
					<ToggleGroup
						aria-labelledby="display-view"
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
				</Field>
				<Field className="gap-2">
					<FieldTitle id="display-grouping">
						{m.issue_display_grouping()}
					</FieldTitle>
					<ToggleGroup
						aria-labelledby="display-grouping"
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
				</Field>
				<Field className="gap-2">
					<FieldTitle id="display-ordering">
						{m.issue_display_ordering()}
					</FieldTitle>
					<ToggleGroup
						aria-labelledby="display-ordering"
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
				</Field>
				<FieldSet className="gap-2">
					<FieldLegend variant="label">
						{m.issue_display_properties()}
					</FieldLegend>
					<FieldGroup className="gap-2">
						{issueDisplayProperties.map((property) => (
							<Field key={property} orientation="horizontal">
								<Checkbox
									id={`display-property-${property}`}
									checked={view.display.includes(property)}
									onCheckedChange={(checked) => setDisplay(property, checked)}
								/>
								<FieldLabel
									htmlFor={`display-property-${property}`}
									className="font-normal"
								>
									{propertyLabels[property]()}
								</FieldLabel>
							</Field>
						))}
					</FieldGroup>
				</FieldSet>
			</DialogContent>
		</Dialog>
	);
}
