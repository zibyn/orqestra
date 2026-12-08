/** Characters of a Memory's path. */
export const MAX_MEMORY_PATH = 100;

/** Why `path` is not a Memory's path, or undefined when it is one. */
export function pathError(path: string): string | undefined {
	if (!path.trim()) return "The path must not be empty.";
	// each Memory is one line of the Memory Index
	if (/[\r\n]/.test(path))
		return "The path and the description must each be one line.";
	if (path.length > MAX_MEMORY_PATH)
		return `The path has ${path.length} characters; at most ${MAX_MEMORY_PATH} are allowed.`;
	for (const part of path.split("/")) {
		if (!part || part.startsWith(".") || /[\0\\]/.test(part))
			return "Each part of the path, between slashes, must not be empty, start with a dot, or contain a backslash.";
		// the file of path `a` is a.md, which a directory `a.md` would collide with
		if (part.endsWith(".md"))
			return "Leave .md off the path: it is added for you.";
	}
}

/** The file, relative to the User's repository, holding the Memory at `path`. */
export const fileOf = (path: string) => `${path}.md`;
