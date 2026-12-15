import type { SaveError, SaveErrors } from "@orqestra/api";
import { m } from "#/paraglide/messages";
import { saveErrorText } from "./save-errors";

/** A form error message as shadcn `FieldError` reads it. */
export type FormError = { message: string };

/** Field errors and an optional form-level error for `form.setErrorMap({ onSubmit })`. */
export type FormErrors = {
	form?: FormError;
	fields: Record<string, FormError>;
};

/** One error's message; an unknown code falls back like `errorText`. */
function saveMessage(error: SaveError): string {
	try {
		return saveErrorText(error);
	} catch {
		return m.request_failed();
	}
}

export function formErrors(errors: SaveErrors): FormErrors {
	const fields: Record<string, FormError> = {};
	let form: FormError | undefined;
	for (const [field, error] of Object.entries(errors)) {
		const errorMessage = { message: saveMessage(error) };
		if (field === "") form = errorMessage;
		else fields[field] = errorMessage;
	}
	return form ? { form, fields } : { fields };
}

/** The message of a form-level error from `form.state.errorMap.onSubmit`, when it has one. */
export function formErrorMessage(error: unknown): string | undefined {
	return typeof error === "object" &&
		error !== null &&
		"message" in error &&
		typeof error.message === "string"
		? error.message
		: undefined;
}
