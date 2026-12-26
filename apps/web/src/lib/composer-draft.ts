export type ComposerDraftStorage = Pick<
	Storage,
	"getItem" | "setItem" | "removeItem"
>;

function sessionDraftStorage(): ComposerDraftStorage | undefined {
	try {
		return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
	} catch {
		return undefined;
	}
}

/** The sessionStorage key for a Composer draft, scoped to the signed-in User and the Conversation or new Agent. */
export function composerDraftKey({
	userId,
	agentId,
	conversationId,
}: {
	userId: string;
	agentId: string;
	conversationId?: string;
}): string {
	return conversationId
		? `orqestra-draft:${userId}:${conversationId}`
		: `orqestra-draft:${userId}:new:${agentId}`;
}

/** The saved draft for `key`, empty when there is none or sessionStorage is unavailable. */
export function readComposerDraft(
	key: string,
	storage: ComposerDraftStorage | undefined = sessionDraftStorage(),
): string {
	try {
		return storage?.getItem(key) ?? "";
	} catch {
		return "";
	}
}

/** Writes `text` as the draft for `key`, or removes the key when `text` is empty. */
export function writeComposerDraft(
	key: string,
	text: string,
	storage: ComposerDraftStorage | undefined = sessionDraftStorage(),
): void {
	try {
		if (text) storage?.setItem(key, text);
		else storage?.removeItem(key);
	} catch {
		// unavailable: nothing to keep
	}
}

/** The draft state after switching to `key`: only that key's saved text, never text from the key left behind. */
export function switchedComposerDraft(
	key: string,
	storage: ComposerDraftStorage | undefined = sessionDraftStorage(),
): { loadedKey: string; text: string } {
	return { loadedKey: key, text: readComposerDraft(key, storage) };
}

/** Whether the current text belongs to `key` and may be written back to it. */
export function canWriteComposerDraft(
	loadedKey: string | undefined,
	key: string,
): boolean {
	return loadedKey === key;
}
