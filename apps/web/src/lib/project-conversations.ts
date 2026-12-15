import { m } from "#/paraglide/messages";

/** The kind of thing a private Project Conversation's message references. */
export type ReferenceKind = "issue" | "file";

/** An Issue or Project File a message references, as its JSON carries it for the chips. */
export type Reference = {
	subjectKind: ReferenceKind;
	subjectId: string;
	title: string;
};

/** The references a message's JSON carries, ignoring anything that is not a chip. */
export function messageReferences(message: unknown): Reference[] {
	const references = (message as { references?: unknown }).references;
	if (!Array.isArray(references)) return [];
	return references.filter(
		(reference): reference is Reference =>
			!!reference &&
			typeof reference === "object" &&
			((reference as Reference).subjectKind === "issue" ||
				(reference as Reference).subjectKind === "file") &&
			typeof (reference as Reference).subjectId === "string" &&
			typeof (reference as Reference).title === "string",
	);
}

/** A reference chip's label. */
export const referenceLabel = (reference: Reference) =>
	reference.subjectKind === "issue"
		? m.reference_issue({ title: reference.title })
		: m.reference_file({ title: reference.title });
