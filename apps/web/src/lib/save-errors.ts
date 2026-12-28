import type { SaveError, SaveErrors } from "@orqestra/api";
import { m } from "#/paraglide/messages";

// `revoke_failed` comes from the 502 of a personal MCP save or delete whose local change already applied.
type Code = SaveError["code"] | "revoke_failed";
const texts: {
	[C in Code]: (error: SaveError & { code: C }) => string;
} = {
	api_key_required: () => m.api_key_required(),
	token_required: () => m.sandbox_token_required(),
	secret_required: () => m.secret_required(),
	not_in_catalog: () => m.save_not_in_catalog(),
	model_not_enabled: () => m.save_model_not_enabled(),
	not_found: () => m.save_not_found(),
	id_invalid: () => m.save_id_invalid(),
	id_taken: () => m.save_id_taken(),
	default_required: () => m.save_default_required(),
	default_not_pickable: () => m.save_default_not_pickable(),
	invalid: (e) => m.save_invalid({ detail: e.detail }),
	header_invalid: (e) => m.mcp_header_invalid({ header: e.header }),
	header_twice: (e) => m.mcp_header_twice({ header: e.header }),
	header_value_missing: (e) => m.mcp_header_value_missing({ header: e.header }),
	header_reserved: (e) => m.mcp_header_reserved({ header: e.header }),
	token_env_taken: (e) => m.mcp_token_env_taken({ server: e.server }),
	skill_zip_invalid: () => m.skill_zip_invalid(),
	skill_md_missing: () => m.skill_md_missing(),
	skill_frontmatter_invalid: () => m.skill_frontmatter_invalid(),
	skill_name_invalid: () => m.skill_name_invalid(),
	skill_name_mismatch: (e) =>
		m.skill_name_mismatch({ name: e.name, folder: e.folder }),
	skill_description_invalid: () => m.skill_description_invalid(),
	skill_too_large: () => m.skill_too_large(),
	skill_too_many_files: () => m.skill_too_many_files(),
	skill_path_unsafe: (e) => m.skill_path_unsafe({ path: e.path }),
	skill_symlink: (e) => m.skill_symlink({ path: e.path }),
	skill_path_duplicate: (e) => m.skill_path_duplicate({ path: e.path }),
	skill_md_nested: (e) => m.skill_md_nested({ path: e.path }),
	skill_file_binary: (e) => m.skill_file_binary({ path: e.path }),
	skill_exists: () => m.skill_exists(),
	server_disabled: () => m.connections_server_disabled(),
	connection_exists: () => m.connections_exists(),
	oauth_client_required: () => m.connections_client_required(),
	oauth_unavailable: (e) => m.connections_unavailable({ detail: e.detail }),
	required: () => m.save_required(),
	credentials_refused: (e) => m.credentials_refused({ detail: e.detail }),
	link_invalid: () => m.link_invalid(),
	managed: () => m.save_managed(),
	url_invalid: () => m.save_url_invalid(),
	url_forbidden: () => m.save_url_forbidden(),
	rate_limited: () => m.save_rate_limited(),
	operations_invalid: () => m.save_operations_invalid(),
	not_connected: () => m.save_not_connected(),
	revoke_failed: () => m.save_revoke_failed(),
};

/** A field error of a /console save, in the User's language. */
export const saveErrorText = (
	error: SaveError | { code: "revoke_failed" },
): string =>
	// the map is keyed by code, so its entry takes this error
	(
		texts[error.code] as (
			error: SaveError | { code: "revoke_failed" },
		) => string
	)(error);

/** Every field error of a save, translated, by field. */
export const saveErrorTexts = (errors: SaveErrors) =>
	Object.fromEntries(
		Object.entries(errors).map(([field, e]) => [field, saveErrorText(e)]),
	);

/** The first field error of a save, translated; undefined when it was saved. */
export const firstError = (result: { errors: SaveErrors }) =>
	Object.values(saveErrorTexts(result.errors))[0];

type Response<T> =
	| { data: T; error: null }
	| { data: null; error: { status: unknown; value: unknown } };

/** A save's result, its field errors empty when it was saved: the api answers 422 with them. */
export async function saved<T extends { errors: SaveErrors }>(
	response: Promise<Response<T>>,
) {
	const { data, error } = await response;
	if (error?.status === 422) return error.value as T;
	if (error) throw error;
	return data as T;
}

const fieldErrors = (value: unknown) => {
	const body = (value as { value?: unknown } | null)?.value ?? value;
	return (body as { errors?: SaveErrors } | null)?.errors;
};

/** Whether an api error or save result says a local change applied but the service did not confirm revoking access. */
export function isRevokeFailed(error: unknown) {
	const errors = fieldErrors(error);
	return (
		!!errors &&
		Object.values(errors).some(
			(field) => (field as { code?: unknown }).code === "revoke_failed",
		)
	);
}

/** What to show for a failed request: the first field error of an api error's body, when it has a known code. */
export function errorText(error: unknown) {
	const errors = fieldErrors(error);
	const first = errors && Object.values(errors)[0];
	if (first)
		return first.code in texts ? saveErrorText(first) : m.request_failed();
	return error instanceof Error ? error.message : m.request_failed();
}
