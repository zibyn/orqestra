import { describe, expect, it } from "vitest";
import {
	canWriteComposerDraft,
	composerDraftKey,
	readComposerDraft,
	switchedComposerDraft,
	writeComposerDraft,
} from "./composer-draft";

function memoryStorage() {
	const entries = new Map<string, string>();
	return {
		entries,
		getItem: (key: string) => entries.get(key) ?? null,
		setItem: (key: string, text: string) => void entries.set(key, text),
		removeItem: (key: string) => void entries.delete(key),
	};
}

describe("composer draft keys", () => {
	it("include the signed-in User for new and existing Conversations", () => {
		const ada = composerDraftKey({ userId: "ada", agentId: "agent-1" });
		const bob = composerDraftKey({ userId: "bob", agentId: "agent-1" });
		const otherAgent = composerDraftKey({ userId: "ada", agentId: "agent-2" });
		const conversation = composerDraftKey({
			userId: "ada",
			agentId: "agent-1",
			conversationId: "conversation-1",
		});

		expect(ada).toBe("orqestra-draft:ada:new:agent-1");
		expect(conversation).toBe("orqestra-draft:ada:conversation-1");
		expect(bob).not.toBe(ada);
		expect(otherAgent).not.toBe(ada);
	});
});

describe("switching composer drafts", () => {
	it("loads only the new key's draft and never carries the previous User's text across", () => {
		const storage = memoryStorage();
		const adaKey = composerDraftKey({ userId: "ada", agentId: "agent-1" });
		const bobKey = composerDraftKey({ userId: "bob", agentId: "agent-1" });
		writeComposerDraft(adaKey, "ada's private draft", storage);

		const before = switchedComposerDraft(adaKey, storage);
		expect(before).toEqual({
			loadedKey: adaKey,
			text: "ada's private draft",
		});
		expect(canWriteComposerDraft(before.loadedKey, bobKey)).toBe(false);

		const after = switchedComposerDraft(bobKey, storage);
		expect(after).toEqual({ loadedKey: bobKey, text: "" });
		expect(canWriteComposerDraft(after.loadedKey, bobKey)).toBe(true);
		expect(readComposerDraft(adaKey, storage)).toBe("ada's private draft");
	});

	it("keeps separate drafts per Agent and restores the Agent's own draft", () => {
		const storage = memoryStorage();
		const firstKey = composerDraftKey({ userId: "ada", agentId: "agent-1" });
		const secondKey = composerDraftKey({ userId: "ada", agentId: "agent-2" });
		writeComposerDraft(firstKey, "for the first agent", storage);
		writeComposerDraft(secondKey, "for the second agent", storage);

		expect(switchedComposerDraft(secondKey, storage)).toEqual({
			loadedKey: secondKey,
			text: "for the second agent",
		});
		expect(switchedComposerDraft(firstKey, storage)).toEqual({
			loadedKey: firstKey,
			text: "for the first agent",
		});
	});

	it("clears the stored draft when its text is emptied", () => {
		const storage = memoryStorage();
		const key = composerDraftKey({ userId: "ada", agentId: "agent-1" });
		writeComposerDraft(key, "draft", storage);
		writeComposerDraft(key, "", storage);

		expect(storage.entries.has(key)).toBe(false);
		expect(readComposerDraft(key, storage)).toBe("");
	});
});
