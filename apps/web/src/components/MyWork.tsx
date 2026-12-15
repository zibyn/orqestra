import { InboxIcon } from "lucide-react";
import { IssueListRow, issuePropertyLabels } from "#/components/IssueList";
import { Alert, AlertDescription } from "#/components/ui/alert";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "#/components/ui/empty";
import { Spinner } from "#/components/ui/spinner";
import {
	Table,
	TableBody,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/ui/tabs";
import {
	groupMyWork,
	isMyWorkTab,
	type MyWorkCounts,
	type MyWorkItem,
	type MyWorkTab,
	myWorkTabs,
} from "#/lib/collaboration";
import type { IssueDisplayProperty } from "#/lib/project-view";
import { m } from "#/paraglide/messages";

const emptyHints: Record<MyWorkTab, () => string> = {
	leading: m.my_work_empty_leading,
	participating: m.my_work_empty_participating,
	created: m.my_work_empty_created,
	sponsored: m.my_work_empty_sponsored,
};

const myWorkDisplay: IssueDisplayProperty[] = [
	"status",
	"priority",
	"participants",
	"updated",
];

/** The Issues the User leads, takes part in, created or a sponsored Agent works on, newest activity first. */
export function MyWorkView({
	items,
	counts,
	tab,
	onTab,
	hasMore,
	loadingMore,
	loadError,
	onLoadMore,
}: {
	items: MyWorkItem[];
	counts: MyWorkCounts;
	tab: MyWorkTab;
	onTab: (tab: MyWorkTab) => void;
	hasMore: boolean;
	loadingMore: boolean;
	loadError: string;
	onLoadMore: () => void;
}) {
	const groups = groupMyWork(items);
	const visible = groups[tab];

	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
				<header className="flex flex-col gap-1">
					<h1 className="text-2xl font-semibold tracking-tight">
						{m.my_work_page()}
					</h1>
					<p className="text-sm text-muted-foreground">{m.my_work_hint()}</p>
				</header>

				<Tabs
					value={tab}
					onValueChange={(value) => {
						if (isMyWorkTab(value)) onTab(value);
					}}
					className="gap-6"
				>
					<TabsList
						variant="line"
						aria-label={m.my_work_tabs()}
						className="w-full justify-start"
					>
						{myWorkTabs.map((item) => (
							<TabsTrigger key={item.value} value={item.value}>
								{item.label()}
								<Badge variant="secondary" className="tabular-nums">
									{counts[item.value]}
								</Badge>
							</TabsTrigger>
						))}
					</TabsList>

					<TabsContent value={tab} className="flex flex-col gap-6">
						{visible.length ? (
							<div className="overflow-x-auto rounded-xl border">
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>{m.issue_type()}</TableHead>
											<TableHead>{m.issue_title()}</TableHead>
											<TableHead>{m.my_work_project()}</TableHead>
											{myWorkDisplay.map((property) => (
												<TableHead
													key={property}
													className={
														property === "links" || property === "updated"
															? "text-right"
															: undefined
													}
												>
													{issuePropertyLabels[property]()}
												</TableHead>
											))}
										</TableRow>
									</TableHeader>
									<TableBody>
										{visible.map((item) => (
											<IssueListRow
												key={`${item.kind}:${item.id}`}
												projectId={item.projectId}
												issue={item}
												display={myWorkDisplay}
												projectName={item.projectName}
											/>
										))}
									</TableBody>
								</Table>
							</div>
						) : counts[tab] === 0 ? (
							<Empty className="border">
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<InboxIcon />
									</EmptyMedia>
									<EmptyTitle>{m.my_work_empty_title()}</EmptyTitle>
									<EmptyDescription>{emptyHints[tab]()}</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : null}

						{hasMore && (
							<div className="flex flex-col items-center gap-2">
								<Button
									variant="outline"
									disabled={loadingMore}
									onClick={onLoadMore}
								>
									{loadingMore && <Spinner data-icon="inline-start" />}
									{m.my_work_load_more()}
								</Button>
								{loadError && (
									<Alert variant="destructive" className="w-full max-w-md">
										<AlertDescription>{loadError}</AlertDescription>
									</Alert>
								)}
							</div>
						)}
					</TabsContent>
				</Tabs>
			</div>
		</div>
	);
}
