// @/services/dev-environment/sandbox-events.ts
//
// Sandbox events: things that went wrong in or around a site's sandbox,
// kept for the admin dashboard's "Sandbox events" table.
//
// Why: the harness already notices most of these and carries on, on purpose
// (a copy that could not be recorded, a restore that failed, a run with a
// two-minute step), but all it did was write a line to the server's log,
// which is kept for a day and has to be searched for. Working out why one
// user's first change was slow (2026-12-02) took an hour of reading logs in
// three places. An event is the same line, kept and counted where the admin
// looks.
//
// This file is the plain part: what an event is and how repeats of one are
// recognised. It has no database and no server-only imports, so the admin
// table (a client component) and the tests can use it. Saving one is
// report-sandbox-event.ts.
//
// Built so far (steps 1 and 2 of the plan): what the harness itself notices.
// Still to come: process exits, the dev server's and the agent's own errors,
// read from the logs inside the sandbox by a collector helper.




// What kind of thing happened:
//   setup    opening a sandbox did not go as it should
//   copy     saving or restoring the site's files (recorded copies, the
//            checkpoint a run can be undone to)
//   agent    the coding agent: a step that stalled, a guard that did not run
//   publish  the check before a publish, or what it has to clean up
//   harness  anything else the harness logged and carried on from
export const SANDBOX_EVENT_KINDS = ["setup", "copy", "agent", "publish", "harness"] as const;
export type SandboxEventKind = (typeof SANDBOX_EVENT_KINDS)[number];

export const SANDBOX_EVENT_KIND_LABELS: Record<SandboxEventKind, string> = {
	setup: "Setup",
	copy: "Saved copy",
	agent: "Agent",
	publish: "Publish",
	harness: "Harness",
};


// How long an event is kept after it was last seen.
export const SANDBOX_EVENT_KEEP_DAYS = 90;

const MESSAGE_MOST = 600;


export type SandboxEvent = {
	repoName: string;
	kind: SandboxEventKind;
	// What happened, in the harness's own words: "Copy not recorded".
	source: string;
	// The detail: the error's text, or the values that go with it.
	message: string;
};




// Whatever was caught or logged, as text. An Error's message (not its
// stack: the admin reads this, and the stack is in the server's log).
export function eventMessage(detail: unknown): string {
	let text: string;
	if (detail instanceof Error) {
		text = detail.message || detail.name;
	} else if (typeof detail === "string") {
		text = detail;
	} else if (detail === undefined || detail === null) {
		text = "";
	} else {
		try {
			text = JSON.stringify(detail);
		} catch {
			text = String(detail);
		}
	}
	return text.replace(/\s+/g, " ").trim().slice(0, MESSAGE_MOST);
}


// The same event again must be recognised as the same, though the text
// differs each time in the parts that are names of the moment: ids, counts,
// times, addresses. Those are levelled out; what is left is what is hashed.
export function eventSignature(event: Pick<SandboxEvent, "kind" | "source" | "message">): string {
	const message = event.message
		.toLowerCase()
		// Modal's ids (im-01M8..., sb-..., ta-...) and uuids.
		.replace(/\b[a-z]{2}-[0-9a-z]{8,}\b/g, "<id>")
		.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>")
		// Dates and times, then long hex, then any number.
		.replace(/\b\d{4}-\d{2}-\d{2}t[\d:.]+z?\b/g, "<time>")
		.replace(/\b[0-9a-f]{12,}\b/g, "<id>")
		.replace(/\d+(\.\d+)?/g, "<n>")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 300);
	return `${event.kind}|${event.source.toLowerCase()}|${message}`;
}


// The site a sandbox belongs to, from the sandbox's name ("dev-<site>").
export function siteOfSandboxName(name: string | null | undefined): string {
	return typeof name === "string" && name ? name.replace(/^dev-/, "") : "(unknown site)";
}
