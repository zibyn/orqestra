import { createFileRoute } from "@tanstack/react-router";
import { PageFrame } from "#/components/PageFrame";
import { UsageReport } from "#/components/UsageReport";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_app/usage")({
	component: UsagePage,
});

/** The signed-in User's own Usage over a range, by Agent or by Model; read-only. */
function UsagePage() {
	return (
		<PageFrame title={m.usage_page()} description={m.usage_page_hint()}>
			<UsageReport mine />
		</PageFrame>
	);
}
