import { Dialog } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { IssueForm } from "#/components/IssueForm";
import { Button } from "#/components/ui/button";
import type {
	IssueType,
	ProjectMember,
	ProjectStatus,
	TypeFields,
} from "#/lib/issues";
import { m } from "#/paraglide/messages";

const CreateIssueContext = createContext<(() => void) | null>(null);

/**
 * Exposes the Project's create action to every surface inside it, so the command menu can open the
 * same modal without owning its state.
 */
export function CreateIssueProvider({
	openCreateIssue,
	children,
}: {
	openCreateIssue: () => void;
	children: ReactNode;
}) {
	return (
		<CreateIssueContext.Provider value={openCreateIssue}>
			{children}
		</CreateIssueContext.Provider>
	);
}

export function useCreateIssue() {
	const openCreateIssue = useContext(CreateIssueContext);
	if (!openCreateIssue)
		throw new Error("useCreateIssue must be used inside a Project");
	return openCreateIssue;
}

/** The centered Create issue modal: the shared Issue form, with the title focused and no destination tabs. */
export function NewIssueDialog({
	open,
	onOpenChange,
	projectId,
	types,
	statuses,
	typeFields,
	members,
	currentUserId,
	onCreated,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	projectId: string;
	types: IssueType[];
	statuses: ProjectStatus[];
	typeFields: TypeFields;
	members: ProjectMember[];
	currentUserId: string;
	onCreated: (issueId: string) => void;
}) {
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-black/10 backdrop-blur-xs" />
				<Dialog.Popup
					initialFocus={() => document.getElementById("new-issue-title")}
					className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg"
				>
					<div className="flex items-center justify-between gap-2">
						<Dialog.Title className="font-medium">{m.issue_new()}</Dialog.Title>
						<Dialog.Close
							render={
								<Button variant="ghost" size="icon-sm" aria-label={m.close()} />
							}
						>
							<XIcon />
						</Dialog.Close>
					</div>
					<IssueForm
						dialog
						projectId={projectId}
						types={types}
						statuses={statuses}
						typeFields={typeFields}
						members={members}
						currentUserId={currentUserId}
						onCreated={onCreated}
					/>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
