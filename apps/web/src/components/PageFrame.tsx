import type { ReactNode } from "react";

/** A global page: the shared scroll gutter, centered column, and header with actions. */
export function PageFrame({
	title,
	description,
	actions,
	children,
}: {
	title: string;
	description: string;
	actions?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-10">
			<div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
				<header className="flex flex-wrap items-end justify-between gap-4">
					<div className="flex min-w-0 flex-col gap-1">
						<h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
						<p className="text-sm text-muted-foreground">{description}</p>
					</div>
					{actions && (
						<div className="flex flex-wrap items-center gap-2">{actions}</div>
					)}
				</header>
				{children}
			</div>
		</div>
	);
}
