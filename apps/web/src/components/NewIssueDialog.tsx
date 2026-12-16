import { XIcon } from "lucide-react";
import { IssueForm } from "#/components/IssueForm";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import type {
	IssueTemplate,
	IssueType,
	TypeFields,
	WorkspaceMember,
	WorkspaceStatus,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

/** The compact centered Create issue modal: borderless title, Markdown description, property pills and Fields. */
export function NewIssueDialog({
	open,
	onOpenChange,
	workspaceId,
	types,
	statuses,
	typeFields,
	members,
	currentUserId,
	templates = [],
	onCreated,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workspaceId: string;
	types: IssueType[];
	statuses: WorkspaceStatus[];
	typeFields: TypeFields;
	members: WorkspaceMember[];
	currentUserId: string;
	templates?: IssueTemplate[];
	onCreated: (issueId: string) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				initialFocus={() => document.getElementById("new-issue-title")}
				showCloseButton={false}
				className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto overscroll-contain p-4 sm:max-w-[42rem]"
			>
				<DialogHeader className="flex-row items-center justify-between gap-2">
					<DialogTitle className="text-sm font-medium text-muted-foreground">
						{m.issue_new()}
					</DialogTitle>
					<DialogDescription className="sr-only">
						{m.issue_create_hint()}
					</DialogDescription>
					<DialogClose
						render={
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label={m.close()}
							/>
						}
					>
						<XIcon />
					</DialogClose>
				</DialogHeader>
				<IssueForm
					workspaceId={workspaceId}
					types={types}
					statuses={statuses}
					typeFields={typeFields}
					members={members}
					currentUserId={currentUserId}
					templates={templates}
					onCreated={onCreated}
				/>
			</DialogContent>
		</Dialog>
	);
}
