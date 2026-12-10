// @/services/harness/steps/run-end.ts
//
// The ways an agent run can end other than "done". Each puts the working
// copy right, fills in the run record, and returns what to tell the user.

import "server-only";

import { AGENT_RUN_BUDGET_MS } from "../config";
import { CHECKPOINT } from "../constants";
import type { DevSandbox } from "../providers/types";
import type { AgentRunResult } from "../types";
import { listChangedFiles } from "./git";
import { type RunCostTracker, stopAgent } from "./opencode";
import { dropCheckpoint, restoreCheckpoint, restoreCheckpointOrNote } from "./run-checkpoint";
import { type GuardBefore, runGuard } from "./run-guard";
import type { AgentRunRecord } from "./run-record";






// A stop that lands while the run is still getting ready (the steps before
// the prompt take a few seconds) finds no agent to stop. It takes the lock
// away, so the run checks before starting the agent: without this the agent
// started after the stop and the change landed anyway.
export async function cancelledBeforeStart(sandbox: DevSandbox, run: AgentRunRecord, lock: "free" | "taken", where: { repoName: string; chatId: string }): Promise<AgentRunResult> {
	// Nobody else has started since: the checkpoint is this run's and has
	// nothing left to undo.
	if (lock === "free") {
		await dropCheckpoint(sandbox);
	}
	run.outcome = "cancelled";
	run.detail = "Stopped by the user before the agent started";
	console.log("---------- Dev Env Run Cancelled Before Start: ", where.repoName, where.chatId);
	return { status: "cancelled", summary: "", changedFiles: await listChangedFiles(sandbox), cost: run.cost };
}


// Stop & restore took the lock away while the agent ran: the working copy
// has already been put back.
export async function stoppedByUser(sandbox: DevSandbox, run: AgentRunRecord, lock: "free" | "taken", checkpoint: string | null, costs: RunCostTracker): Promise<AgentRunResult> {
	// The stop can also land in the moment between the check before the
	// prompt and the agent starting. The agent then ran after the working
	// copy was put back, so put it back again. Only when nobody holds the
	// lock: a newer run's work must not be undone.
	if (lock === "free" && checkpoint) {
		await stopAgent(sandbox).catch(() => []);
		await sandbox.writeFiles([{ path: CHECKPOINT, content: `${checkpoint}\n` }]);
		await restoreCheckpointOrNote(sandbox);
	}
	run.outcome = "cancelled";
	run.detail = "Stopped by the user";
	run.cost = await costs.cost();
	return { status: "cancelled", summary: "", changedFiles: await listChangedFiles(sandbox), cost: run.cost };
}


// Over budget: stop the agent and undo what it had done so far.
export async function timedOut(sandbox: DevSandbox, run: AgentRunRecord, costs: RunCostTracker, where: { repoName: string; chatId: string }): Promise<AgentRunResult> {
	await stopAgent(sandbox);
	await restoreCheckpoint(sandbox);
	run.outcome = "timeout";
	run.detail = `Stopped after ${Math.round(AGENT_RUN_BUDGET_MS / 1000)}s`;
	run.cost = await costs.cost();
	console.log("---------- Dev Env Run Timed Out: ", where.repoName, where.chatId);
	return { status: "timeout", summary: "", changedFiles: await listChangedFiles(sandbox), cost: run.cost };
}


// The run guard found the run broke the site (checkRunAfter): undo it here,
// so the user never sits looking at a preview that stopped working. The
// guard's own undo first; the checkpoint is the fallback.
export async function revertRun(sandbox: DevSandbox, run: AgentRunRecord, before: GuardBefore, found: { breakages: string[]; detail: string }, summary: string, repoName: string): Promise<AgentRunResult> {
	console.log("---------- Dev Env Run Undone (guard): ", repoName, found.breakages);
	const undone = await runGuard<{ restored: string[] }>(sandbox, "undo", { tree: before.tree });
	if (!undone) {
		await restoreCheckpoint(sandbox);
	}
	await dropCheckpoint(sandbox);
	run.outcome = "reverted";
	run.detail = found.detail;
	return {
		status: "reverted",
		summary,
		changedFiles: await listChangedFiles(sandbox),
		cost: run.cost,
		reasons: found.breakages,
	};
}
