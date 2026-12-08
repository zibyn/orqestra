import { CopyIcon } from "lucide-react";
import { Button } from "#/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "#/components/ui/field";
import { Input } from "#/components/ui/input";
import { m } from "#/paraglide/messages";

/** A read-only value the Admin copies into the Integration's settings; unlabelled under the step that says where it goes. */
export function CopyField({
	id,
	label,
	value,
	hint,
}: {
	id: string;
	label?: string;
	value: string;
	hint?: string;
}) {
	return (
		<Field>
			{label && <FieldLabel htmlFor={id}>{label}</FieldLabel>}
			<div className="flex gap-2">
				<Input id={id} readOnly className="font-mono" value={value} />
				<Button
					type="button"
					size="icon"
					variant="outline"
					aria-label={m.copy()}
					onClick={() => navigator.clipboard.writeText(value).catch(() => {})}
				>
					<CopyIcon />
				</Button>
			</div>
			{hint && <FieldDescription>{hint}</FieldDescription>}
		</Field>
	);
}
