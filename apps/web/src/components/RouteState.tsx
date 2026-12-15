import type { ErrorComponentProps } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Spinner } from "#/components/ui/spinner";
import { m } from "#/paraglide/messages";

export function RoutePending() {
	return (
		<div className="flex min-h-48 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
			<Spinner aria-label={m.route_loading()} />
			{m.route_loading()}
		</div>
	);
}

export function RouteError({ reset }: ErrorComponentProps) {
	return (
		<div className="flex min-h-48 flex-1 flex-col items-center justify-center px-4 py-10">
			<Alert variant="destructive" className="max-w-md">
				<AlertTitle>{m.route_error_title()}</AlertTitle>
				<AlertDescription className="flex flex-col items-start gap-3">
					<span>{m.route_error_hint()}</span>
					<Button variant="outline" size="sm" onClick={() => reset()}>
						<RefreshCwIcon data-icon="inline-start" />
						{m.retry()}
					</Button>
				</AlertDescription>
			</Alert>
		</div>
	);
}
