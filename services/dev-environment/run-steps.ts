// @/services/dev-environment/run-steps.ts
//
// A run's slowest step, for the run record (the admin's "Agent runs" table).
//
// Why it exists: on 2026-12-02 a user's first change took 170 seconds, where
// 25 is usual. Working out that 130 of them were one trivial command (the
// agent's own process had frozen) took reading opencode's database inside
// the site's sandbox. With the slowest step on the record, the next slow run
// says where its time went without anyone opening a sandbox.
//
// opencode keeps, for every tool call, when it started and ended. After a
// run its messages are listed (GET /session/<id>/message, the same list the
// run's cost is read from) and the longest tool call among the messages the
// run added is kept. Plain data in, plain data out
// (tests/unit/run-steps.test.ts).




export type RunStep = {
	// The agent's tool: "bash", "read", "edit", "grep", ...
	tool: string;
	// How long that one call took.
	seconds: number;
	// What it was asked to do, shortened: a command, a file, a pattern.
	what: string;
	// How many tool calls the run made, and what they took together.
	steps: number;
	toolSeconds: number;
};


// A run whose slowest step took at least this long is worth a second look:
// an ordinary step is under five seconds.
export const SLOW_STEP_SECONDS = 30;

const WHAT_MOST = 300;


// What opencode's message list holds, as far as this reads it.
type SessionMessage = {
	info?: { id?: string; role?: string };
	parts?: {
		type?: string;
		tool?: string;
		state?: { input?: unknown; time?: { start?: number; end?: number } };
	}[];
};


// What a tool call was asked to do, in a line.
function whatOf(input: unknown): string {
	if (!input || typeof input !== "object") {
		return "";
	}
	const from = input as Record<string, unknown>;
	const first = [from.command, from.filePath, from.pattern, from.path].find((value) => typeof value === "string" && value);
	const text = typeof first === "string" ? first : Object.keys(from).length > 0 ? JSON.stringify(from) : "";
	return text.replace(/\s+/g, " ").trim().slice(0, WHAT_MOST);
}




// The longest tool call among the messages a run added. `before` holds the
// ids of the messages the session already had (a chat keeps one session, so
// an earlier run's steps are in the list too). Null when the run called no
// tool, or the list is not one.
export function slowestStep(messages: unknown, before: ReadonlySet<string> | ReadonlyMap<string, unknown>): RunStep | null {


	if (!Array.isArray(messages)) {
		return null;
	}


	let slowest: { tool: string; seconds: number; what: string } | null = null;
	let steps = 0;
	let toolSeconds = 0;


	for (const message of messages as SessionMessage[]) {
		const id = message?.info?.id;
		if (!id || before.has(id) || !Array.isArray(message.parts)) {
			continue;
		}
		for (const part of message.parts) {
			const start = part?.state?.time?.start;
			const end = part?.state?.time?.end;
			if (part?.type !== "tool" || typeof part.tool !== "string" || typeof start !== "number" || typeof end !== "number" || end < start) {
				continue;
			}
			const seconds = Math.round((end - start) / 100) / 10;
			steps += 1;
			toolSeconds += seconds;
			if (!slowest || seconds > slowest.seconds) {
				slowest = { tool: part.tool.slice(0, 40), seconds, what: whatOf(part.state?.input) };
			}
		}
	}


	return slowest ? { ...slowest, steps, toolSeconds: Math.round(toolSeconds * 10) / 10 } : null;


}


// The same, read back from the database (a json column): checked, since it
// is shown.
export function readRunStep(raw: unknown): RunStep | null {
	if (!raw || typeof raw !== "object") {
		return null;
	}
	const from = raw as Record<string, unknown>;
	if (typeof from.tool !== "string" || typeof from.seconds !== "number" || !Number.isFinite(from.seconds)) {
		return null;
	}
	return {
		tool: from.tool.slice(0, 40),
		seconds: from.seconds,
		what: typeof from.what === "string" ? from.what.slice(0, WHAT_MOST) : "",
		steps: typeof from.steps === "number" && Number.isFinite(from.steps) ? from.steps : 1,
		toolSeconds: typeof from.toolSeconds === "number" && Number.isFinite(from.toolSeconds) ? from.toolSeconds : from.seconds,
	};
}
