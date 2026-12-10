// @/services/harness/steps/run-lock.ts
//
// The run lock: one change at a time per site (an agent run, a publish, a
// discard, an undo, a direct edit). Taking, reading, reclaiming a dead one,
// and releasing it.

import "server-only";

import { AGENT_RUN_BUDGET_MS, RUN_LOCK_GRACE_MS, RUN_LOCK_STALE_MS } from "../config";
import { RUN_LOCK } from "../constants";
import type { DevSandbox } from "../providers/types";
import { agentIsBusy, stopAgent } from "./opencode";
import { recordCopySoon } from "./recorded-copy";
import { restoreCheckpoint } from "./run-checkpoint";
import { noteEvent } from "./sandbox";
import { sh } from "./shell";






export async function acquireRunLock(sandbox: DevSandbox, owner: string) {
	const take = () => sh(sandbox, `mkdir ${RUN_LOCK} 2>/dev/null && echo got || echo busy`);


	let result = await take();
	if (!result.stdout.endsWith("got")) {
		// Held. Before reporting "busy", check the holder is really alive.
		const lock = await readRunLock(sandbox);
		if (lock && !(await runLockIsDead(sandbox, lock))) {
			return false;
		}
		if (lock) {
			await reclaimRunLock(sandbox, lock);
		}
		result = await take();
		if (!result.stdout.endsWith("got")) {
			return false;
		}
	}


	await sandbox.writeFiles([{ path: `${RUN_LOCK}/owner`, content: owner }]);
	return true;
}


// Who holds the run lock and for how long, or null when it is free.
export async function readRunLock(sandbox: DevSandbox) {
	const result = await sh(sandbox, `[ -d ${RUN_LOCK} ] && echo "$(( $(date +%s) - $(stat -c %Y ${RUN_LOCK}) )) $(cat ${RUN_LOCK}/owner 2>/dev/null)"`);
	if (!result.stdout) {
		return null;
	}
	const [age, ...owner] = result.stdout.split(" ");
	return { ageSeconds: Number(age) || 0, owner: owner.join(" ") };
}


// Publish, Discard, undo / redo ("history"), a direct text edit ("edit"),
// blog writes and Stop & restore hold the lock without an agent session
// behind them. Every other owner is an agent run (a chat id).
export function isAgentLockOwner(owner: string) {
	return owner !== "publish" && owner !== "discard" && owner !== "history" && owner !== "edit" && owner !== "stop" && !owner.startsWith("blog:");
}


// A lock is only as good as the request that took it. If that request was
// killed (platform timeout, crash) its cleanup never ran, and the lock used
// to block the site for RUN_LOCK_STALE_MS. So ask the agent server: a lock
// held for an agent run only counts while the agent is working, and only
// within the run budget. One small HTTP request, made only when someone
// finds the lock held.
export async function runLockIsDead(sandbox: DevSandbox, lock: { ageSeconds: number; owner: string }) {
	const ageMs = lock.ageSeconds * 1000;
	if (ageMs > RUN_LOCK_STALE_MS) {
		return true;
	}
	if (ageMs < RUN_LOCK_GRACE_MS) {
		return false;
	}
	if (lock.owner === "stop") {
		return true;
	}
	if (!isAgentLockOwner(lock.owner)) {
		return false;
	}
	// Only a clear "nothing is working" frees the lock early. If the agent
	// server could not be asked (null), the run is assumed to be alive:
	// guessing "dead" would stop a live run and undo its edits.
	if ((await agentIsBusy(sandbox)) === false) {
		return true;
	}
	// Still working (or unknown), but past the budget: its request can no
	// longer be alive.
	return ageMs > AGENT_RUN_BUDGET_MS + RUN_LOCK_GRACE_MS;
}


// Clear a dead lock: stop whatever the agent is still doing and undo the
// unfinished run's edits, so the next holder starts from a known state.
async function reclaimRunLock(sandbox: DevSandbox, lock: { ageSeconds: number; owner: string }) {
	console.log("---------- Dev Env Run Lock Reclaimed (owner, age seconds): ", lock.owner, lock.ageSeconds);
	if (isAgentLockOwner(lock.owner) || lock.owner === "stop") {
		await stopAgent(sandbox);
		await restoreCheckpoint(sandbox).catch((error) => {
			console.log("---------- Checkpoint Restore Error: ", error);
			noteEvent(sandbox, "copy", "Checkpoint not restored", error);
		});
	}
	await sh(sandbox, `rm -rf ${RUN_LOCK}`);
}


// With an owner, the lock is only removed if that owner still holds it: a
// run that was stopped or reclaimed must not release its successor's lock.
//
// Whatever held the lock may have changed the site, and has now finished:
// this is where a recorded copy is asked for (see "The recorded copy").
export async function releaseRunLock(sandbox: DevSandbox, owner?: string) {
	if (owner === undefined) {
		await sh(sandbox, `rm -rf ${RUN_LOCK}`);
	} else {
		await sh(sandbox, `[ "$(cat ${RUN_LOCK}/owner 2>/dev/null)" = "${owner.replace(/[^a-zA-Z0-9:_-]/g, "")}" ] && rm -rf ${RUN_LOCK}; true`);
	}
	recordCopySoon(sandbox);
}



// What the lock file holds for an agent run (same cleaning as the session file).
export function lockOwnerFor(chatId: string) {
	return chatId.replace(/[^a-zA-Z0-9-]/g, "");
}


// Whether a run still holds the lock it took. Stop & restore takes the lock
// away from a run it stops: "free" when nobody holds it now, "taken" when
// someone newer does (their work must not be undone).
export async function runLockState(sandbox: DevSandbox, owner: string): Promise<"ours" | "free" | "taken"> {
	const lock = await readRunLock(sandbox);
	if (!lock) {
		return "free";
	}
	return lock.owner === owner ? "ours" : "taken";
}
