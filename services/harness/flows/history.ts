// @/services/harness/flows/history.ts
//
// The site's timeline for the actions bar (undo and redo), and loading an
// earlier publish back into the editor (for a folder of files: going back
// to a saved version).

import "server-only";

import { APP_DIR, EDITABLE_PATHS, projectKind } from "../config";
import { DEV_ENV_STOPPED_MESSAGE, LOCKFILES } from "../constants";
import * as timeline from "../history";
import { versionTitle } from "../project-versions";
import { listChangedFiles, restoreProtectedPaths, syncWithMain } from "../steps/git";
import {
	alignHistory,
	emptyHistory,
	historySafe,
	historyShell,
	historyView,
	readHistory,
	recordHistoryStep,
} from "../steps/history";
import { BULK_CHANGE_FILES, previewStatus, restartPreviewClean } from "../steps/processes";
import { runGuard } from "../steps/run-guard";
import { acquireRunLock, releaseRunLock } from "../steps/run-lock";
import { getRunningSandbox } from "../steps/sandbox";
import { installDependencies } from "../steps/setup";
import { sh } from "../steps/shell";
import type { HistoryView, LoadVersionResult } from "../types";
import {
	isCommitSha,
	loadVersionScript,
	VERSION_MAIN_FILES,
	VERSION_MAIN_SITE,
	VERSION_NOT_FOUND,
	VERSION_NOT_ON_MAIN,
	VERSION_OTHER_LAYOUT,
	versionDay,
} from "../versions";






// ============================================
// Undo and redo
// ============================================
// The site's timeline for the actions bar: whether there is a step to undo
// or redo and what each is called. It never wakes a stopped sandbox.
export async function getHistory(repoName: string): Promise<HistoryView> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return historyView(emptyHistory(), null);
	}


	const { history, headTree } = await readHistory(running.sandbox, { snapshot: false });
	return historyView(history, headTree);


}


// One step back or forward. Puts the working copy back to how that step
// recorded it; the preview hot-reloads. Nothing is committed or pushed, and
// no agent runs. Holds the run lock, so it never overlaps a change, a
// publish or a discard.
export async function stepHistory(repoName: string, direction: "undo" | "redo"): Promise<HistoryView> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	if (!(await acquireRunLock(sandbox, "history"))) {
		throw new Error("Something else is changing this site right now. Wait for it to finish, then try again.");
	}


	try {


		// The run guard's own restore: only the files that differ are
		// touched (so the dev server reloads just those), and it checks the
		// result is exactly the recorded step.
		const { history, headTree, moved, restored } = await timeline.stepTimeline(
			historyShell(sandbox),
			direction,
			async (tree) => (await runGuard<{ restored: string[] }>(sandbox, "undo", { tree }))?.restored ?? null
		);
		if (!moved) {
			return historyView(history, headTree);
		}
		if (restored.some((file) => LOCKFILES.includes(file))) {
			await installDependencies(sandbox);
		}
		console.log("---------- Dev Env History (direction, step, files): ", direction, moved.label, restored.length);
		// The step may have been an upload (the Photos page's list is cached).
		// A step that large is a loaded version being undone or redone:
		// see "Restart the preview after a bulk change".
		if (restored.length >= BULK_CHANGE_FILES) {
			await restartPreviewClean(sandbox);
		}


		return historyView(history, headTree);


	} finally {


		await releaseRunLock(sandbox);


	}


}






// ============================================
// Version history: load an earlier publish
// ============================================
// Makes the editable part of the working copy match an earlier commit on
// main (the "Version history" dialog; the list itself comes from GitHub, see
// services/ci-cd/lib/site-history.ts). The script is in versions.ts.
//
// It is an unpublished change: nothing is committed or pushed, and the live
// site stays as it is until the user publishes. It holds the run lock and is
// one step on the undo timeline, so Undo brings back whatever was in the
// editor before. No agent runs, so it costs no credits. It never wakes a
// stopped sandbox.
//
// Only EDITABLE_PATHS are loaded. The rest of the repo (packages, the site's
// backend code) stays at what main has now, as Publish would refuse an older
// copy of it anyway.
//
// A folder of files (HARNESS_PROJECT=files) goes back to one of its saved
// versions the same way: `sha` must be one of the folder's own main's
// commits (listVersions), the whole folder is made to equal it (ignored
// files are left alone), and it is one step on the undo timeline, with
// what was there before kept as the step before it. main keeps every
// version: saving after this adds a new one on top. There is no sync, no
// preview to check and nothing to roll back for.
export async function loadSiteVersion(
	repoName: string,
	sha: string,
	// The user's time zone, for the day in the undo step's name.
	timeZone?: unknown
): Promise<LoadVersionResult> {


	const filesProject = projectKind() === "files";


	if (!isCommitSha(sha)) {
		throw new Error("That version could not be found.");
	}


	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	if (!(await acquireRunLock(sandbox, "version"))) {
		throw new Error("Something else is changing this site right now. Wait for it to finish, then try again.");
	}


	try {


		// Also fetches main, so the version is there to load and the check
		// that it is one of main's commits is against main as it is now.
		const sync = await syncWithMain(sandbox);
		if (sync.status === "conflict" || sync.status === "diverged") {
			throw new Error(sync.message ?? "Could not sync with main before loading the version.");
		}


		// The working copy as it is now, as a step: what the load is rolled
		// back to if the version turns out not to run (see below).
		const aligned = await historySafe(() => alignHistory(sandbox));
		const beforeTree = aligned?.history.steps[aligned.history.pointer]?.tree ?? null;


		// What differs from main before the load, to tell how many files
		// the load itself moves.
		const before = await listChangedFiles(sandbox);


		const load = await sh(sandbox, filesProject
			? loadVersionScript(APP_DIR, sha, ["."], VERSION_MAIN_FILES)
			: loadVersionScript(APP_DIR, sha, EDITABLE_PATHS, VERSION_MAIN_SITE));
		if (load.exitCode === VERSION_NOT_FOUND || load.exitCode === VERSION_NOT_ON_MAIN) {
			throw new Error(`That version could not be found in this ${filesProject ? "project" : "site"}'s history.`);
		}
		if (load.exitCode === VERSION_OTHER_LAYOUT) {
			throw new Error("That version is from before this site was moved to its current layout, so it can't be loaded into the editor. Nothing was changed.");
		}
		if (load.exitCode !== 0) {
			throw new Error(`Could not load the version: ${load.stderr}`.slice(0, 1500));
		}


		// Backstop: the site's backend code inside the editable folders, and
		// anything else off limits, goes back to what main has.
		await restoreProtectedPaths(sandbox);


		const files = await listChangedFiles(sandbox);


		// A version far from the one in the editor swaps hundreds of files
		// under the running dev server: see "Restart the preview after a
		// bulk change". (A rough count is enough: files that differ from
		// main now, or did before.)
		const bulk = Math.max(files.length, before.length) >= BULK_CHANGE_FILES;
		if (bulk) {
			await restartPreviewClean(sandbox);
		}


		// An old version's pages run on today's packages and backend code,
		// and may not: the site then answers with a server error, or the dev
		// server does not come up at all. Such a version is not left in the
		// editor. The working copy goes back to how it was (the run guard's
		// restore, as Undo does) and the user is told.
		// (A folder of files has no preview: nothing to check.)
		const status = filesProject ? 200 : await previewStatus(sandbox);
		if (!(status > 0 && status < 500)) {
			console.log("---------- Dev Env Load Version Rolled Back (repo, sha, status): ", repoName, sha.slice(0, 7), status);
			const back = beforeTree ? await runGuard<{ restored: string[] }>(sandbox, "undo", { tree: beforeTree }) : null;
			if (!back) {
				// Could not be put back: keep it as a step, so Undo can.
				await historySafe(() => recordHistoryStep(sandbox, { label: "Load version", kind: "change" }));
				throw new Error("That version doesn't run with the site as it is now, and the editor could not be put back automatically. Use Undo to go back.");
			}
			if (bulk) {
				await restartPreviewClean(sandbox);
			}
			throw new Error("That version doesn't run with the site as it is now, so it was not loaded. The editor is as it was.");
		}


		const when = await sh(sandbox, `cd ${APP_DIR} && git show -s --format=%cI ${sha}`);
		const day = versionDay(when.stdout.trim(), timeZone);
		// A folder of files may save several versions a day: its step is
		// named by the version's own title.
		const title = filesProject
			? versionTitle((await sh(sandbox, `cd ${APP_DIR} && git show -s --format=%B ${sha}`)).stdout)
			: "";
		const label = filesProject
			? `Go back to version${title ? `: ${title}` : day ? ` from ${day}` : ""}`
			: `Load version${day ? ` from ${day}` : ""}`;
		await historySafe(() => recordHistoryStep(sandbox, { label, kind: "change" }));
		console.log("---------- Dev Env Load Version (repo, sha, files): ", repoName, sha.slice(0, 7), files.length);


		return { loaded: true, files: files.length, day };


	} finally {


		await releaseRunLock(sandbox);


	}


}
