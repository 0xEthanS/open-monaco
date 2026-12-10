// @/services/harness/steps/run-checkpoint.ts
//
// The working copy just before an agent run, so a stopped or failed run can
// be put back exactly.

import "server-only";

import { APP_DIR } from "../config";
import { CHECKPOINT } from "../constants";
import type { DevSandbox } from "../providers/types";
import { noteEvent } from "./sandbox";
import { sh, shOrThrow } from "./shell";






// ---- Checkpoint: the working copy just before an agent run ----
// Everything git can see (tracked edits, staged changes, untracked files),
// stored as tree objects in the repo's own object store. Saving it does not
// touch the working copy or the index. Restoring puts files, index and HEAD
// back exactly, even if the agent committed. Ignored files (node_modules,
// .next) are left alone both ways.
export async function saveCheckpoint(sandbox: DevSandbox) {
	await shOrThrow(sandbox, "Save checkpoint", [
		`cd ${APP_DIR}`,
		// -p: see readHistory in history.ts.
		`cp -p .git/index ${CHECKPOINT}.index`,
		`GIT_INDEX_FILE=${CHECKPOINT}.index git add -A`,
		`echo "$(git rev-parse HEAD) $(GIT_INDEX_FILE=${CHECKPOINT}.index git write-tree) $(git write-tree)" > ${CHECKPOINT}`,
		`rm -f ${CHECKPOINT}.index`,
	].join(" && "));
}


// true if there was a checkpoint and the working copy is back to it.
export async function restoreCheckpoint(sandbox: DevSandbox) {
	const result = await sh(sandbox, [
		`cd ${APP_DIR}`,
		`test -f ${CHECKPOINT} || { echo none; exit 0; }`,
		`read HEAD_SHA TREE INDEX_TREE < ${CHECKPOINT}`,
		`git reset -q --soft "$HEAD_SHA" && git read-tree "$INDEX_TREE" && git clean -fdq && git restore --source="$TREE" --worktree -- . && rm -f ${CHECKPOINT} && echo restored`,
	].join("\n"));
	if (result.stdout.endsWith("none")) {
		return false;
	}
	if (!result.stdout.endsWith("restored")) {
		throw new Error(`Could not restore the working copy: ${result.stderr || result.stdout}`.slice(0, 1000));
	}
	console.log("---------- Dev Env Checkpoint Restored ----------");
	return true;
}



// Save the checkpoint for an agent run, and keep its contents as well: Stop &
// restore uses the file up, and the run may need to go back to it once more
// (see stoppedByUser in run-end.ts). A run still goes ahead without one; it
// just can't be undone. Returns null when there is none.
export async function takeRunCheckpoint(sandbox: DevSandbox) {
	await saveCheckpoint(sandbox).catch((error) => {
		console.log("---------- Checkpoint Save Error: ", error);
		noteEvent(sandbox, "copy", "Checkpoint not saved", error);
	});
	return (await sh(sandbox, `cat ${CHECKPOINT}`).catch(() => null))?.stdout.trim() || null;
}


// restoreCheckpoint for the places that must carry on if it fails: the
// failure is logged and noted as a sandbox event.
export async function restoreCheckpointOrNote(sandbox: DevSandbox) {
	await restoreCheckpoint(sandbox).catch((error) => {
		console.log("---------- Checkpoint Restore Error: ", error);
		noteEvent(sandbox, "copy", "Checkpoint not restored", error);
	});
}


// The run stands (or was undone another way): nothing to roll back to.
export async function dropCheckpoint(sandbox: DevSandbox) {
	await sh(sandbox, `rm -f ${CHECKPOINT}`);
}
