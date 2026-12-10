// @/services/harness/steps/run-record.ts
//
// Writing an agent run's record to the store, without ever failing the run:
// opened once the run holds the lock, filled in as the run goes, and
// closed however it ended.

import "server-only";

import { store } from "../app";
import type { DevSandbox } from "../providers/types";
import { type RunStep, SLOW_STEP_SECONDS } from "../run-steps";
import type { AgentRunResult } from "../types";
import { listChangedFiles } from "./git";
import { readRunLock } from "./run-lock";
import { noteEvent } from "./sandbox";








// Run records are for the admin's view of what happened. Writing one must
// never fail a run, so errors are logged and swallowed.
export async function recordRun<T>(write: () => Promise<T>): Promise<T | null> {
	try {
		return await write();
	} catch (error) {
		console.log("---------- Agent Run Record Error: ", error);
		return null;
	}
}



// One run's record, filled in as the run goes and written when it ends
// (closeRunRecord). id is null when the record could not be opened; the run
// goes ahead anyway.
export type AgentRunRecord = {
	id: string | null;
	outcome: "done" | "timeout" | "cancelled" | "failed" | "reverted";
	detail?: string;
	cost?: number;
	changedFiles?: string[];
	// The run's longest tool call (run-steps.ts), read once it has ended.
	// Set once the agent's session is known.
	readSlowest: (() => Promise<RunStep | null>) | null;
};


type RunWho = { repoName: string; chatId: string; userId?: string };


// The site is busy (another change holds the lock): record that, and say so.
export async function reportBusy(sandbox: DevSandbox, { repoName, chatId, userId }: RunWho): Promise<AgentRunResult> {
	const lock = await readRunLock(sandbox).catch(() => null);
	await recordRun(() => store.createAgentRun({
		repoName,
		chatId,
		userId,
		outcome: "busy",
		detail: lock ? `Lock held by ${lock.owner || "unknown"} for ${lock.ageSeconds}s` : "Lock held",
	}));
	return { status: "busy", summary: "", changedFiles: await listChangedFiles(sandbox) };
}


// Called holding the lock, so any earlier run of this site still marked as
// running never finished. A run is "failed" until it says otherwise.
export async function openRunRecord({ repoName, chatId, userId }: RunWho): Promise<AgentRunRecord> {
	await recordRun(() => store.abandonOpenAgentRuns({ repoName, outcome: "abandoned", detail: "The request ended before the run did" }));
	const id = await recordRun(() => store.createAgentRun({ repoName, chatId, userId, outcome: "running" }));
	return { id, outcome: "failed", readSlowest: null };
}


// Write how the run ended, with its slowest step (a slow one is also noted
// as a sandbox event).
export async function closeRunRecord(sandbox: DevSandbox, run: AgentRunRecord) {
	if (!run.id) {
		return;
	}
	const id = run.id;
	const slowest = (await run.readSlowest?.().catch((error) => {
		console.log("---------- Dev Env Slowest Step Not Read: ", String(error).slice(0, 200));
		return null;
	})) ?? null;
	if (slowest && slowest.seconds >= SLOW_STEP_SECONDS) {
		console.log("---------- Dev Env Slow Step (sandbox, step): ", sandbox.name, slowest);
		noteEvent(sandbox, "agent", "Slow step in a run", `${slowest.tool} took ${slowest.seconds}s: ${slowest.what}`);
	}
	await recordRun(() => store.finishAgentRun({ id, outcome: run.outcome, detail: run.detail, costUsd: run.cost, changedFiles: run.changedFiles, slowestStep: slowest }));
}
