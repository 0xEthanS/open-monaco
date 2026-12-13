// @/services/harness/flows/progress.ts
//
// What the coding agent is doing while it works: a short list of plain
// events (its words, the tools it calls, what was refused, when it is done)
// that a page polls every second or two while it waits for a run. Read-only:
// it never wakes or creates a sandbox, never takes the run lock and never
// touches the run.

import "server-only";

import { agentHasProgress, readRunProgress } from "../steps/agent";
import { getRunningSandbox } from "../steps/sandbox";
import type { RunProgress } from "../types";






// ============================================
// Run progress: what has the agent done so far?
// ============================================
// chatId: the chat whose run to follow (the chatId given to runAgent; each
// chat has its own agent session). Without it: the run that started last.
// after: the `next` of the previous poll. Without it: from the start of the
// session's latest run (or, if that session has not run yet, from where its
// next run will start).
//
// Consecutive runs in one chat continue one session, and their output goes
// one after the other into one file, so polling on with `next` carries on
// from one run into the next: each run ends with a "done" event, and the
// next run's events follow it. A caller that starts several runs in a row
// keeps polling until its own call to runAgent has returned.
//
// Never throws: no running sandbox, no run yet or an agent whose progress
// can't be read is { available: false, reason }.
export async function getRunProgress(repoName: string, { chatId, after }: { chatId?: string; after?: number } = {}): Promise<RunProgress> {


	const next = after !== undefined && Number.isSafeInteger(after) && after >= 0 ? after : 0;


	// opencode (the default agent): nothing to read (see steps/agent.ts).
	if (!agentHasProgress()) {
		return { available: false, reason: "Progress is not available for this agent (opencode).", running: false, events: [], next };
	}


	// Only a running sandbox, as getRunStatus: nothing can be running in a
	// stopped one, and asking must not start it.
	const running = await getRunningSandbox(repoName).catch(() => null);
	if (!running) {
		return { available: false, reason: "The dev environment is not running.", running: false, events: [], next };
	}


	return await readRunProgress(running.sandbox, { chatId, after });


}
