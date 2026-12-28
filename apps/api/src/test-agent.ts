import type { Db } from "@orqestra/db";

/** The `general` Agent the baseline migration seeds: a test that clears `agent` puts it back for the files after it. */
export const seedGeneralAgent = (db: Db) =>
	db.$client.query(
		`insert into agent (id, definition) values ('general', $1::jsonb)
		 on conflict (id) do update set definition = excluded.definition`,
		[
			JSON.stringify({
				name: "General",
				description:
					"A general-purpose assistant for everyday questions and tasks.",
				instructions:
					"You are a helpful, honest assistant. Answer clearly and concisely, ask a short\nclarifying question when a request is ambiguous, and say so when you are not sure.",
				thinking: "low",
				toolPolicy: {
					builtin: "all",
					mcp: "all",
					skills: [],
					personal: false,
				},
				pickable: true,
				default: true,
			}),
		],
	);
