// @/services/harness/flows/stop.ts
//
// Stop & restore: the user's way out of a change that is still running.

import "server-only";

import { store } from "../app";
import { RUN_LOCK_STALE_MS } from "../config";
import { RUN_LOCK } from "../constants";
import { stopAgent } from "../steps/opencode";
import { restoreCheckpoint } from "../steps/run-checkpoint";
import { isAgentLockOwner, readRunLock } from "../steps/run-lock";
import { recordRun } from "../steps/run-record";
import { getRunningSandbox } from "../steps/sandbox";
import { sh } from "../steps/shell";






// ============================================
// Stop & restore: the user's way out
// ============================================
// Stops whatever the agent is doing for this site, undoes the unfinished
// run's edits and frees the lock. Finished, unpublished changes are kept
// (that is what Discard is for). It never wakes a stopped sandbox: nothing
// can be running in one.
export async function stopAndRestore(repoName: string) {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return { running: false, stopped: false, restored: false };
	}
	const { sandbox } = running;


	const lock = await readRunLock(sandbox);


	// A Publish, Discard or blog write in flight takes seconds and must not
	// be cut in half.
	if (lock && lock.owner !== "stop" && !isAgentLockOwner(lock.owner) && lock.ageSeconds * 1000 < RUN_LOCK_STALE_MS) {
		return { running: true, stopped: false, restored: false, busyWith: lock.owner };
	}


	// Take the lock over first: the stopped run sees it is no longer the
	// owner and reports "cancelled" instead of carrying on.
	if (lock) {
		await sandbox.writeFiles([{ path: `${RUN_LOCK}/owner`, content: "stop" }]);
	}


	const sessions = await stopAgent(sandbox);
	const restored = await restoreCheckpoint(sandbox);
	await sh(sandbox, `rm -rf ${RUN_LOCK}`);


	await recordRun(() => store.abandonOpenAgentRuns({ repoName, outcome: "cancelled", detail: "Stopped by the user" }));
	console.log("---------- Dev Env Stop & Restore (sessions stopped, restored): ", sessions.length, restored);


	return { running: true, stopped: sessions.length > 0 || Boolean(lock), restored };


}
