/** Where My Tools sends the User back after managing Personal Tools. */
export const TOOLS_RETURN_KEY = "orqestra-tools-return";

export type ToolsReturnTarget = { conversationId?: string; new?: boolean };

/** Remembers the Conversation a draft belongs to, so returning from My Tools restores it. */
export function rememberToolsReturn(target: ToolsReturnTarget) {
	try {
		sessionStorage.setItem(TOOLS_RETURN_KEY, JSON.stringify(target));
	} catch {
		// private mode: the link still works without remembering
	}
}

export function readToolsReturn(): ToolsReturnTarget | undefined {
	try {
		const raw = sessionStorage.getItem(TOOLS_RETURN_KEY);
		if (!raw) return undefined;
		const target = JSON.parse(raw) as ToolsReturnTarget;
		return target.conversationId || target.new ? target : undefined;
	} catch {
		return undefined;
	}
}

export function clearToolsReturn() {
	try {
		sessionStorage.removeItem(TOOLS_RETURN_KEY);
	} catch {
		// nothing to clear
	}
}
