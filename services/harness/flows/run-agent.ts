// @/services/harness/flows/run-agent.ts
//
// One change by the coding agent, made in place in the site's working copy.
//
// Reads top to bottom as the run's steps. Each step is in steps/; the ways a
// run can end early (stopped, over budget, undone by the run guard) are in
// steps/run-end.ts. To add something to every run, add a line here.

import "server-only";

import { listChangedFiles, restoreProtectedPaths, syncBeforeRun } from "../steps/git";
import { alignHistory, historyNote, historySafe, recordRunStep } from "../steps/history";
import { getOrCreateSession, readAgentReply, sendPrompt, trackRunCost } from "../steps/agent";
import { ensureProcesses } from "../steps/processes";
import { dropCheckpoint, restoreCheckpointOrNote, takeRunCheckpoint } from "../steps/run-checkpoint";
import { cancelledBeforeStart, revertRun, stoppedByUser, timedOut } from "../steps/run-end";
import { checkRunAfter, guardBeforeRun } from "../steps/run-guard";
import { acquireRunLock, lockOwnerFor, releaseRunLock, runLockState } from "../steps/run-lock";
import { closeRunRecord, openRunRecord, reportBusy } from "../steps/run-record";
import { getDevSandbox, noteEvent } from "../steps/sandbox";
import { ensureSetup } from "../steps/setup";
import type { AgentRunResult, ToolServer } from "../types";






// ============================================
// 6. The coding agent (opencode) running in place
// ============================================


export async function runAgent(
	{
		repoName,
		chatId,
		prompt,
		userId,
		guard = true,
		history,
		toolServers = [],
	}: {
		repoName: string;
		chatId: string;
		prompt: string;
		// The undo step a finished run becomes: what the user asked for, and
		// the chat tool call that asked. false: the run is not a step.
		history?: { label: string; ref?: string } | false;
		// Who asked for the run, for the run record. Optional.
		userId?: string;
		// Check the site after the run and undo the run if it broke something
		// (helpers/run-guard.ts). Callers with checks of their own turn it off.
		guard?: boolean;
		// Extra tool servers the app serves for this run (types.ts's
		// ToolServer). Claude Code only, and only where the sandbox can reach
		// the app (the provider's hostApp); otherwise the run goes on without
		// them and the log says why. None: the run is exactly as it always was.
		toolServers?: ToolServer[];
	}
): Promise<AgentRunResult> {



	const startedAt = Date.now();


	// ==== Get the site's sandbox, set up and running ====
	const sandbox = await getDevSandbox(repoName);
	await ensureSetup(sandbox, repoName);
	await ensureProcesses(sandbox);


	// ==== One change at a time per site ====
	const lockOwner = lockOwnerFor(chatId);
	if (!(await acquireRunLock(sandbox, lockOwner))) {
		return await reportBusy(sandbox, { repoName, chatId, userId });
	}
	const run = await openRunRecord({ repoName, chatId, userId });
	// Whether protected paths were put back on the way to "done".
	let restored = false;


	try {


		// ==== Before the run ====
		await syncBeforeRun(sandbox);
		// What to go back to if the run is stopped, times out or fails.
		const checkpoint = await takeRunCheckpoint(sandbox);
		// Undo / redo: the timeline's current step is the site as it is now.
		const aligned = history === false ? null : await historySafe(() => alignHistory(sandbox));
		// How the site is doing before the run, for the run guard to compare
		// against afterwards. null: the guard could not run, so this run is
		// not judged (always, for a folder of files: see guardBeforeRun).
		const before = guard ? await guardBeforeRun(sandbox) : null;


		// ==== The agent's session ====
		const sessionId = await getOrCreateSession(sandbox, chatId);
		// Anything undone, redone or discarded since this session's last run.
		const note = aligned ? await historySafe(() => historyNote(sandbox, chatId, aligned.history)) : null;
		//console.log("---------- Dev Env History Note: ", note);
		const costs = await trackRunCost(sandbox, sessionId);
		run.readSlowest = costs.slowest;


		// ==== Run the agent ====
		const lockBeforeStart = await runLockState(sandbox, lockOwner);
		if (lockBeforeStart !== "ours") {
			return await cancelledBeforeStart(sandbox, run, lockBeforeStart, { repoName, chatId });
		}
		const response = await sendPrompt(sandbox, sessionId, note ? `${note}\n\n${prompt}` : prompt, { toolServers });


		// ==== How it ended ====
		const lockAfter = await runLockState(sandbox, lockOwner);
		if (lockAfter !== "ours") {
			return await stoppedByUser(sandbox, run, lockAfter, checkpoint, costs);
		}
		if (!response) {
			return await timedOut(sandbox, run, costs, { repoName, chatId });
		}
		const reply = await readAgentReply(sandbox, response);
		run.cost = await costs.cost(reply.cost);
		console.log("---------- Dev Env Run Cost (USD): ", run.cost);


		// ==== Check the change ====
		// Put back anything the agent changed under a protected path before
		// reporting what changed.
		const revertedFiles = await restoreProtectedPaths(sandbox);
		restored = true;
		const broke = await checkRunAfter(sandbox, before, startedAt, repoName);
		if (broke && before) {
			return await revertRun(sandbox, run, before, broke, reply.summary, repoName);
		}


		// ==== Keep it ====
		const changed = history === false ? undefined : await recordRunStep(sandbox, history, chatId);
		await dropCheckpoint(sandbox);
		run.changedFiles = await listChangedFiles(sandbox);
		run.outcome = "done";
		return {
			status: "done",
			summary: reply.summary,
			changedFiles: run.changedFiles,
			changed,
			revertedFiles,
			cost: run.cost,
			tokens: reply.tokens,
		};


	} catch (error) {


		run.detail = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
		// A failed run must not leave half a change in the preview.
		await restoreCheckpointOrNote(sandbox);
		throw error;


	} finally {


		// A run that failed part-way may still have touched protected paths.
		if (!restored) {
			await restoreProtectedPaths(sandbox).catch((error) => {
				console.log("---------- Protected Paths Restore Error: ", error);
				noteEvent(sandbox, "harness", "Protected files not restored", error);
			});
		}
		await releaseRunLock(sandbox, lockOwner);
		await closeRunRecord(sandbox, run);


	}


}
