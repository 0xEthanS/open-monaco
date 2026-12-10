// @/services/harness/flows/open.ts
//
// Opening a site's dev environment, keeping it alive while an editor works,
// stopping it, rebuilding it, and whether it is busy.

import "server-only";

import { store } from "../app";
import { PREVIEW_PORT, sandboxNameFor } from "../config";
import { BEAT_DIR, BEAT_MARK, RUN_LOCK, USE_MARK } from "../constants";
import { devSandboxes } from "../providers";
import { type DevSandbox, DevSandboxStuckError } from "../providers/types";
import { editorMarkName, parseIdleEditorCheck, shouldStopIdleEditor, UNKNOWN_EDITOR } from "../rest";
import { listChangedFiles, syncWithMain } from "../steps/git";
import { ensurePreviewHealthy, ensureProcesses } from "../steps/processes";
import { recordCopy } from "../steps/recorded-copy";
import { readRunLock, runLockIsDead } from "../steps/run-lock";
import { recordRun } from "../steps/run-record";
import {
	applyNetworkPolicy,
	getDevSandbox,
	getRunningSandbox,
	noteEvent,
	takeStartNote,
} from "../steps/sandbox";
import { ensureSetup } from "../steps/setup";
import { sh } from "../steps/shell";
import type { DevEnvironmentInfo, RunStatus, SyncResult } from "../types";






// ============================================
// 4. Open: the single entry point the preview uses
// ============================================
export async function openDevEnvironment(repoName: string, editor?: unknown): Promise<DevEnvironmentInfo> {


	const started = Date.now();
	const timings: Record<string, number> = {};
	const mark = (step: string) => { timings[step] = Date.now() - started; };


	const sandbox = await getDevSandbox(repoName);
	mark("get");


	try {
		return await openSteps(sandbox, repoName, editor, started, timings);
	} catch (error) {
		await stopIfStuck(sandbox, repoName, error);
		throw error;
	}


}


// An open that failed because the sandbox stopped answering (a file write or
// a command that never came back, DevSandboxStuckError): stop the sandbox,
// when this open is what started it. Whatever is stuck inside would otherwise
// hold it up: on 2026-12-03 a write hung during an open, before the servers
// were started, and the sandbox ran for its whole 24 hours with nothing in
// it. Its files are saved as it ends, and the next open starts from them.
//
// One that was already running is left alone: someone else may be working in
// it, and its own watchdogs are there (the proxy's, and the supervisor's).
async function stopIfStuck(sandbox: DevSandbox, repoName: string, error: unknown) {
	if (!(error instanceof DevSandboxStuckError) || sandbox.start === "running") {
		return;
	}
	console.log("---------- Dev Env Stopped (its open got no answer): ", sandbox.name, error.message);
	noteEvent(repoName, "setup", "Open got no answer, sandbox stopped", error);
	await sandbox.stop().catch((stopError) => {
		console.log("---------- Dev Env Stop Error (after an open that got no answer): ", sandbox.name, stopError);
	});
}


async function openSteps(sandbox: DevSandbox, repoName: string, editor: unknown, started: number, timings: Record<string, number>): Promise<DevEnvironmentInfo> {


	const mark = (step: string) => { timings[step] = Date.now() - started; };


	// An editor is opening this sandbox: a dashboard page that used it a
	// moment ago must not stop it now (restWhenUnused), and the preview is
	// not being served yet to tell it so.
	// And an editor is here now: another editor going idle must not stop
	// the sandbox under this one (heartbeat, BEAT_MARK and this editor's
	// own mark in BEAT_DIR).
	// Not being able to write them does not stop the open; a write that
	// never came back does (stopIfStuck).
	await sandbox.writeFiles([
		{ path: USE_MARK, content: `open-${crypto.randomUUID()}` },
		{ path: BEAT_MARK, content: String(Date.now()) },
		{ path: `${BEAT_DIR}/${editorMarkName(editor)}`, content: String(Date.now()) },
	]).catch((error) => {
		if (error instanceof DevSandboxStuckError) {
			throw error;
		}
	});


	await applyNetworkPolicy(sandbox, repoName);
	mark("policy");


	await ensureSetup(sandbox, repoName);
	mark("setup");


	await ensureProcesses(sandbox);
	mark("processes");


	const sync = await syncWithMain(sandbox).catch((error): SyncResult => ({
		status: "error",
		message: error instanceof Error ? error.message : String(error),
	}));
	mark("sync");


	const changes = await listChangedFiles(sandbox);
	mark("changes");


	// After the sync, so it judges the code the user is about to see.
	await ensurePreviewHealthy(sandbox, changes.length > 0);
	mark("health");


	console.log("---------- Dev Env Open (ms, cumulative): ", timings);


	// Last, so a note is only used up by an open that reaches the editor.
	const startNote = await takeStartNote(sandbox);


	return {
		sandboxName: sandbox.name,
		previewUrl: sandbox.domain(PREVIEW_PORT),
		changedFiles: changes,
		sync,
		...(startNote ? { startNote } : {}),
	};


}


// Keep a RUNNING sandbox alive; never wake a stopped one (only open does
// that, because it also restarts the processes). extendTimeout ADDS to the
// time left, so top the session back up to SESSION_TIMEOUT_MS instead of
// adding a fixed amount per beat -- otherwise every beat banks extra time and
// the sandbox outlives the tab by far more than the session timeout.
//
// idle: the editor has had no activity for its idle limit and says so, once,
// in place of a heartbeat. Where a sandbox ends by itself without heartbeats
// that needs nothing done. Where it does not (Modal), this is what stops it:
// unless ANOTHER editor has shown itself lately (BEAT_DIR: every open and
// every heartbeat touches the file named after its editor, and the idle
// editor's own is left out) or something is changing the site (the run lock).
//
// Its own is left out because it is always recent: heartbeats come every
// four minutes until the editor goes idle, so the last one is about four
// minutes old when it says so. While one mark stood for every editor
// (BEAT_MARK alone, until 2026-12-04) that counted as "another editor
// lately", and an editor left on screen was never stopped.
//
// editor: the id the editor sent with the call (editorMarkName in rest.ts).
export async function heartbeat(repoName: string, { idle = false, editor }: { idle?: boolean; editor?: unknown } = {}) {


	const provider = devSandboxes();


	if (provider.endsWithoutHeartbeats) {
		// Nothing to do for an idle editor: it has stopped sending heartbeats,
		// and that is what ends the sandbox.
		return idle ? { running: true } : provider.keepAlive(repoName);
	}


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return { running: false };
	}


	// A file name and a shell word: letters, digits and dashes only.
	const own = editorMarkName(editor);


	if (!idle) {
		await sh(running.sandbox, `mkdir -p ${BEAT_DIR} && touch ${BEAT_DIR}/${own} ${BEAT_MARK}`);
		return { running: true };
	}


	// An editor without an id shares its mark with every other one without:
	// nothing is left out for it ("-" is no editor's name), as before ids.
	const leaveOut = own === UNKNOWN_EDITOR ? "-" : own;


	// The newest mark that is not this editor's own. No other mark at all is
	// "nobody else, ever". A sandbox from before the marks were kept apart
	// has no BEAT_DIR until its next open or heartbeat: the one mark is read
	// there, as it used to be. Marks older than a day are cleared on the way.
	const seen = await sh(running.sandbox, [
		`if [ -d ${BEAT_DIR} ]; then newest=$(find ${BEAT_DIR} -type f ! -name "${leaveOut}" -printf "%T@\\n" 2>/dev/null | sort -n | tail -1 | cut -d. -f1); else newest=$(stat -c %Y ${BEAT_MARK} 2>/dev/null); fi`,
		`[ -z "$newest" ] && newest=0`,
		`echo "beat=$(( $(date +%s) - newest ))"`,
		`echo "lock=$([ -d ${RUN_LOCK} ] && echo held || echo free)"`,
		`find ${BEAT_DIR} -type f -mmin +1440 -delete 2>/dev/null || true`,
	].join("\n"));
	if (!shouldStopIdleEditor(parseIdleEditorCheck(seen.stdout))) {
		return { running: true };
	}


	console.log("---------- Dev Env Rested (its editor went idle): ", running.sandbox.name);
	// Nobody is waiting: take the recorded copy before the sandbox goes.
	await recordCopy(running.sandbox, { force: true });
	await running.sandbox.stop();
	return { running: false };


}


export async function stopDevEnvironment(repoName: string) {
	// Already stopped (or never created): nothing to do, and don't wake it.
	const running = await getRunningSandbox(repoName);
	if (!running) {
		return;
	}
	await recordCopy(running.sandbox, { force: true });
	await running.sandbox.stop();
}


// ============================================
// Rebuild: throw the environment away
// ============================================
// The last resort, for when the sandbox itself is broken (not just a stuck
// run: Stop & restore covers that). Deletes the site's sandbox. The next
// open creates a new one from main: clone, install, start, about 1-2 min.
// Everything unpublished in the old working copy is lost.
export async function rebuildDevEnvironment(repoName: string) {


	// A session in flight is ended first, not left running (the provider's remove).
	// The recorded copy is thrown away with it, and the next start from
	// nothing is marked as expected (see "The recorded copy").
	const saved = await store.getSiteCheckpoint(repoName).catch(() => null);
	const removed = await devSandboxes().remove(repoName, { checkpointImageId: saved?.imageId ?? null });
	if (removed.existed || saved) {
		await store.clearSiteCheckpoint(repoName).catch((error) => {
			console.log("---------- Dev Env Recorded Copy Not Cleared: ", repoName, error);
			noteEvent(repoName, "copy", "Recorded copy not cleared", error);
		});
	}
	if (!removed.existed) {
		return { existed: false };
	}
	console.log("---------- Dev Env Rebuilt (sandbox deleted): ", sandboxNameFor(repoName));


	await recordRun(() => store.abandonOpenAgentRuns({ repoName, outcome: "abandoned", detail: "The environment was rebuilt" }));


	return { existed: true };


}






// ============================================
// Run status: is the site busy right now?
// ============================================
// What the chat page asks before letting the user send a change or publish.
// It reads the lock and, for a lock that looks old, checks that its holder
// is alive (same rule as acquireRunLock), so a dead lock never shows as
// busy. It never wakes a stopped sandbox: nothing can be running in one.
export async function getRunStatus(repoName: string): Promise<RunStatus> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return { busy: false };
	}


	const lock = await readRunLock(running.sandbox);
	if (!lock || (await runLockIsDead(running.sandbox, lock))) {
		return { busy: false };
	}


	const activity = lock.owner === "publish" || lock.owner === "discard" || lock.owner === "history" || lock.owner === "edit" || lock.owner === "stop"
		? lock.owner
		: lock.owner.startsWith("blog:") ? "blog" : "change";
	return { busy: true, activity, seconds: lock.ageSeconds };


}
