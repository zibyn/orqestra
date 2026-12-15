/** Presentation helpers for an Issue's Links. */

import type { IssueLink } from "#/lib/issues";

/** Accepts a pasted URL with or without a scheme; only http and https are allowed. */
export function normalizeLinkUrl(raw: string): string | null {
	const value = raw.trim();
	if (!value) return null;
	const withScheme = /^[a-z][a-z\d+.-]*:/i.test(value)
		? value
		: `https://${value}`;
	try {
		const parsed = new URL(withScheme);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
			return null;
	} catch {
		return null;
	}
	return withScheme;
}

/** The text a Link row shows: its title when set, otherwise a readable label from its URL. */
export function linkLabel(link: Pick<IssueLink, "title" | "url">): string {
	const title = link.title.trim();
	if (title) return title;
	let parsed: URL;
	try {
		parsed = new URL(link.url);
	} catch {
		return link.url;
	}
	const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
	const segments = parsed.pathname.split("/").filter(Boolean);
	if (host === "github.com") {
		const [owner, repo, area, number] = segments;
		if (
			owner &&
			repo &&
			(area === "pull" || area === "issues") &&
			number &&
			/^\d+$/.test(number)
		)
			return `${owner}/${repo}#${number}`;
	}
	if (host === "gitlab.com") {
		const marker = segments.indexOf("-");
		const number = segments[marker + 2];
		if (
			marker > 0 &&
			segments[marker + 1] === "merge_requests" &&
			number &&
			/^\d+$/.test(number)
		)
			return `${segments.slice(0, marker).join("/")}!${number}`;
	}
	if (host === "bitbucket.org") {
		const [workspace, repo, area, number] = segments;
		if (
			workspace &&
			repo &&
			area === "pull-requests" &&
			number &&
			/^\d+$/.test(number)
		)
			return `${workspace}/${repo}#${number}`;
	}
	const path = parsed.pathname.replace(/\/+$/, "");
	return path ? `${host}${path}` : host;
}
