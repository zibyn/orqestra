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

type FieldErrorLike =
	| { value?: { errors?: Record<string, { code?: string }> } }
	| null
	| undefined;

/** The code of the first field error Eden returns. */
export function firstErrorCode(error: unknown): string | undefined {
	const errors = (error as FieldErrorLike)?.value?.errors;
	return errors && Object.values(errors)[0]?.code;
}

/** The first field error's translated text, or the fallback when there is none. */
export function firstFieldErrorText(
	error: unknown,
	texts: Record<string, () => string>,
	fallback: () => string,
): string {
	const code = firstErrorCode(error);
	return (code && texts[code]?.()) || fallback();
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
