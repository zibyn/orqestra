import { ListFilterIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "#/components/ui/input-group";
import {
	type IssueType,
	issueStatuses,
	statusLabels,
	typeLabel,
} from "#/lib/issues";
import type { IssueView } from "#/lib/workspace-view";
import { m } from "#/paraglide/messages";

/**
 * The List/Board toolbar's filters: a visible, debounced search plus Add filter for Type, fixed Status and
 * person. The active filters show as removable chips, and every change goes to the URL through `onChange`.
 */
export function IssueFilters({
	view,
	types,
	onChange,
}: {
	view: IssueView;
	types: IssueType[];
	onChange: (patch: Partial<IssueView>) => void;
}) {
	const [text, setText] = useState(view.q);
	const emitted = useRef(view.q);
	const [previousViewQ, setPreviousViewQ] = useState(view.q);

	// a URL change such as Back updates the box; our own debounced write does not clobber typing
	if (view.q !== previousViewQ) {
		setPreviousViewQ(view.q);
		if (view.q !== emitted.current) {
			emitted.current = view.q;
			setText(view.q);
		}
	}

	useEffect(() => {
		if (text === view.q) return;
		const timer = setTimeout(() => {
			emitted.current = text;
			onChange({ q: text });
		}, 300);
		return () => clearTimeout(timer);
	}, [text, view.q, onChange]);

	const typeName = types.find((type) => type.id === view.type)?.name;
	const personLabel =
		view.person === "me"
			? m.issue_filter_mine()
			: view.person === "my-agents"
				? m.issue_filter_my_agents()
				: "";

	const chips: { key: string; label: string; clear: () => void }[] = [];
	if (view.type)
		chips.push({
			key: "type",
			label: typeName ?? view.type,
			clear: () => onChange({ type: null }),
		});
	if (view.statuses !== undefined)
		chips.push({
			key: "statuses",
			label: view.statuses.length
				? view.statuses.map((status) => statusLabels[status]()).join(", ")
				: m.issue_filter_statuses(),
			clear: () => onChange({ statuses: undefined }),
		});
	if (view.person !== "all")
		chips.push({
			key: "person",
			label: personLabel,
			clear: () => onChange({ person: "all" }),
		});

	return (
		<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
			<InputGroup className="min-w-48 flex-1 sm:max-w-sm">
				<InputGroupAddon>
					<SearchIcon />
				</InputGroupAddon>
				<InputGroupInput
					type="search"
					aria-label={m.issue_search()}
					placeholder={m.issue_search()}
					value={text}
					onChange={(event) => setText(event.currentTarget.value)}
				/>
			</InputGroup>
			<DropdownMenu>
				<DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
					<ListFilterIcon data-icon="inline-start" />
					{m.issue_add_filter()}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start">
					<DropdownMenuGroup>
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								{m.issue_filter_type()}
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent>
								<DropdownMenuGroup>
									<DropdownMenuItem onClick={() => onChange({ type: null })}>
										{m.issue_filter_all_types()}
									</DropdownMenuItem>
									{types.map((type) => (
										<DropdownMenuItem
											key={type.id}
											onClick={() => onChange({ type: type.id })}
										>
											{typeLabel(type)}
										</DropdownMenuItem>
									))}
								</DropdownMenuGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								{m.issue_status()}
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent>
								<DropdownMenuGroup>
									<DropdownMenuItem
										onClick={() => onChange({ statuses: undefined })}
									>
										{m.issue_filter_all_statuses()}
									</DropdownMenuItem>
									{issueStatuses.map((status) => {
										const picked =
											view.statuses === undefined ||
											view.statuses.includes(status);
										return (
											<DropdownMenuCheckboxItem
												key={status}
												checked={picked}
												closeOnClick={false}
												onCheckedChange={(checked) => {
													const current = view.statuses ?? issueStatuses;
													const next = issueStatuses.filter((item) =>
														item === status
															? checked === true
															: current.includes(item),
													);
													onChange({
														statuses:
															next.length === issueStatuses.length
																? undefined
																: next,
													});
												}}
											>
												{statusLabels[status]()}
											</DropdownMenuCheckboxItem>
										);
									})}
								</DropdownMenuGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								{m.issue_filter_person()}
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent>
								<DropdownMenuGroup>
									<DropdownMenuItem onClick={() => onChange({ person: "all" })}>
										{m.issue_filter_all_people()}
									</DropdownMenuItem>
									<DropdownMenuItem onClick={() => onChange({ person: "me" })}>
										{m.issue_filter_mine()}
									</DropdownMenuItem>
									<DropdownMenuItem
										onClick={() => onChange({ person: "my-agents" })}
									>
										{m.issue_filter_my_agents()}
									</DropdownMenuItem>
								</DropdownMenuGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			{chips.map((chip) => (
				<Badge key={chip.key} variant="outline" className="gap-1 pr-0.5">
					{chip.label}
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={m.issue_filter_remove({ name: chip.label })}
						onClick={chip.clear}
					>
						<XIcon />
					</Button>
				</Badge>
			))}
		</div>
	);
}
