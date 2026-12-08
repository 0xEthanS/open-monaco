// @/tests/unit/preview-idle.test.ts
//
// When a site's sandbox is kept running and when it is left to stop:
//   - the editor only sends heartbeats while someone is working
//     (services/renderer/preview-idle.ts)
//   - a sandbox a dashboard page woke is stopped when nothing has used it
//     since and no editor has it open (services/dev-environment/rest.ts)
//   - an editor that has gone idle says so once, and where a sandbox would
//     not stop by itself (Modal) the server stops it, unless another editor
//     is working or the site is being changed
//
// Only the decisions are tested here. No sandbox, no network.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ACTIVE_EDITOR_WINDOW_MS, editorMarkName, parseIdleEditorCheck, parseRestCheck, shouldRest, shouldStopIdleEditor } from "@/services/dev-environment/rest";
import { beatAction, isPreviewIdle, PREVIEW_IDLE_LIMIT_MS, PREVIEW_UNSEEN_LIMIT_MS, returnAction, tabReturnAction } from "@/services/renderer/preview-idle";






const MINUTE = 60 * 1000;
const NOW = 1_800_000_000_000;
// What the renderer passes: a heartbeat older than this means the sandbox has stopped.
const REOPEN_AFTER = 14 * MINUTE;






describe("the editor's heartbeat", () => {


	it("is sent while someone has been active within the idle limit", () => {
		assert.equal(isPreviewIdle({ now: NOW, lastActivityAt: NOW, busy: false }), false);
		assert.equal(isPreviewIdle({ now: NOW, lastActivityAt: NOW - 9 * MINUTE, busy: false }), false);
		assert.equal(isPreviewIdle({ now: NOW, lastActivityAt: NOW - PREVIEW_IDLE_LIMIT_MS, busy: false }), false);
	});


	it("stops once nobody has done anything for longer than the limit", () => {
		assert.equal(isPreviewIdle({ now: NOW, lastActivityAt: NOW - PREVIEW_IDLE_LIMIT_MS - 1, busy: false }), true);
		assert.equal(isPreviewIdle({ now: NOW, lastActivityAt: NOW - 3 * 60 * MINUTE, busy: false }), true);
	});


	it("never stops while a change is being made", () => {
		assert.equal(isPreviewIdle({ now: NOW, lastActivityAt: NOW - 3 * 60 * MINUTE, busy: true }), false);
	});


	it("the limit is ten minutes", () => {
		assert.equal(PREVIEW_IDLE_LIMIT_MS, 10 * MINUTE);
	});


});






describe("one tick of the heartbeat", () => {


	it("is a heartbeat while someone is working in a tab that is on screen", () => {
		assert.equal(beatAction({ visible: true, idle: false, rested: false }), "beat");
	});


	it("is nothing in a hidden tab that is not idle yet", () => {
		assert.equal(beatAction({ visible: false, idle: false, rested: false }), "none");
	});


	// At every tick, not once: the server leaves the sandbox running under
	// another editor or a change in progress, and nothing else asks again.
	it("tells the server when the editor has gone idle, on screen or not, until the sandbox has stopped", () => {
		assert.equal(beatAction({ visible: true, idle: true, rested: false }), "tell-idle");
		// A hidden tab keeps a Modal sandbox up as well, so it has to say so too.
		assert.equal(beatAction({ visible: false, idle: true, rested: false }), "tell-idle");
	});


	it("says nothing more once the server has answered that the sandbox is stopped", () => {
		assert.equal(beatAction({ visible: true, idle: true, rested: true }), "none");
		assert.equal(beatAction({ visible: false, idle: true, rested: true }), "none");
	});


	it("goes back to heartbeats once someone is working again, whatever was said before", () => {
		assert.equal(beatAction({ visible: true, idle: false, rested: true }), "beat");
	});


});






describe("the first activity after a pause", () => {


	it("does nothing when the pause was shorter than the idle limit", () => {
		assert.equal(
			returnAction({ now: NOW, lastActivityAt: NOW - 2 * MINUTE, lastHeartbeatAt: NOW - 3 * MINUTE, reopenAfterMs: REOPEN_AFTER }),
			"none"
		);
		// Even with an old heartbeat: the timed heartbeat is still running.
		assert.equal(
			returnAction({ now: NOW, lastActivityAt: NOW - 2 * MINUTE, lastHeartbeatAt: NOW - 20 * MINUTE, reopenAfterMs: REOPEN_AFTER }),
			"none"
		);
	});


	it("sends a heartbeat when the sandbox still has time left", () => {
		assert.equal(
			returnAction({ now: NOW, lastActivityAt: NOW - 12 * MINUTE, lastHeartbeatAt: NOW - 5 * MINUTE, reopenAfterMs: REOPEN_AFTER }),
			"beat"
		);
	});


	it("opens the sandbox again when it has had time to stop", () => {
		assert.equal(
			returnAction({ now: NOW, lastActivityAt: NOW - 40 * MINUTE, lastHeartbeatAt: NOW - 32 * MINUTE, reopenAfterMs: REOPEN_AFTER }),
			"reopen"
		);
	});


});






describe("stopping a sandbox a dashboard page woke", () => {


	const quiet = { mark: "abc", stamp: "abc", lockHeld: false, editorUp: false };


	it("stops when this run was the last to use it and nothing else has it", () => {
		assert.equal(shouldRest(quiet), true);
	});


	it("does not stop when something used it since", () => {
		assert.equal(shouldRest({ ...quiet, mark: "def" }), false);
		// An editor that is opening it leaves its own mark.
		assert.equal(shouldRest({ ...quiet, mark: "open-123" }), false);
	});


	it("does not stop while an editor has it open or a change is being made", () => {
		assert.equal(shouldRest({ ...quiet, editorUp: true }), false);
		assert.equal(shouldRest({ ...quiet, lockHeld: true }), false);
	});


	it("does not stop when the mark could not be read", () => {
		assert.equal(shouldRest({ ...quiet, mark: "", stamp: "" }), false);
	});


	it("reads the check's answer", () => {
		assert.deepEqual(parseRestCheck("mark=abc\nlock=free\nproxy=000\n", "abc"), quiet);
		assert.deepEqual(parseRestCheck("mark=abc\nlock=held\nproxy=200\n", "abc"), { mark: "abc", stamp: "abc", lockHeld: true, editorUp: true });
		// Any answer from the preview's port is an editor, whatever the code.
		assert.equal(parseRestCheck("mark=abc\nlock=free\nproxy=502\n", "abc").editorUp, true);
	});


	it("treats a missing or cut-off answer as: do not stop", () => {
		assert.equal(shouldRest(parseRestCheck("", "abc")), false);
		assert.equal(shouldRest(parseRestCheck("mark=abc\n", "abc")), false);
		assert.equal(shouldRest(parseRestCheck("mark=abc\nlock=free\n", "abc")), false);
	});


});






describe("stopping the sandbox of an editor that has gone idle", () => {


	it("stops when no other editor has shown itself lately and nothing is changing", () => {
		assert.equal(shouldStopIdleEditor({ beatAgeMs: 20 * MINUTE, lockHeld: false }), true);
		assert.equal(shouldStopIdleEditor({ beatAgeMs: ACTIVE_EDITOR_WINDOW_MS + 1000, lockHeld: false }), true);
	});


	// The age is of the newest mark that is not the idle editor's own
	// (heartbeat in index.ts). Its own is always about four minutes old when
	// it goes idle, which is inside the window: counted, it kept every editor
	// left on screen running for 24 hours.
	it("keeps each editor's mark under its own id, and one shared name for an editor without", () => {
		assert.equal(editorMarkName("3f2b8c1e-9a4d-4e7f-b6a1-0c5d2e8f7a90"), "3f2b8c1e-9a4d-4e7f-b6a1-0c5d2e8f7a90");
		assert.equal(editorMarkName("editor-m4x2k1-9fj2ka01bc"), "editor-m4x2k1-9fj2ka01bc");
		assert.equal(editorMarkName(undefined), "unknown");
		assert.equal(editorMarkName(42), "unknown");
		assert.equal(editorMarkName("short"), "unknown");
		// It becomes a file name and a shell word.
		assert.equal(editorMarkName("../../etc/passwd"), "unknown");
		assert.equal(editorMarkName("abcdefgh; rm -rf /"), "unknown");
		assert.equal(editorMarkName("abcdefgh$(id)"), "unknown");
		assert.equal(editorMarkName("a".repeat(65)), "unknown");
	});


	it("does not stop under another editor that opened the site or sent a heartbeat lately", () => {
		assert.equal(shouldStopIdleEditor({ beatAgeMs: 0, lockHeld: false }), false);
		assert.equal(shouldStopIdleEditor({ beatAgeMs: 4 * MINUTE, lockHeld: false }), false);
		assert.equal(shouldStopIdleEditor({ beatAgeMs: ACTIVE_EDITOR_WINDOW_MS, lockHeld: false }), false);
	});


	it("does not stop while a change is being made, however long ago the last heartbeat was", () => {
		assert.equal(shouldStopIdleEditor({ beatAgeMs: 3 * 60 * MINUTE, lockHeld: true }), false);
	});


	it("allows for a heartbeat that is late: they come every four minutes", () => {
		assert.ok(ACTIVE_EDITOR_WINDOW_MS > 4 * MINUTE);
		assert.ok(ACTIVE_EDITOR_WINDOW_MS < PREVIEW_IDLE_LIMIT_MS);
	});


	it("reads the check's answer", () => {
		assert.deepEqual(parseIdleEditorCheck("beat=1200\nlock=free\n"), { beatAgeMs: 1200 * 1000, lockHeld: false });
		assert.deepEqual(parseIdleEditorCheck("beat=3\nlock=held\n"), { beatAgeMs: 3000, lockHeld: true });
		// No mark at all: its age is the whole of time, which is "nobody lately".
		assert.equal(shouldStopIdleEditor(parseIdleEditorCheck("beat=1795680000\nlock=free\n")), true);
	});


	it("treats a missing or cut-off answer as: do not stop", () => {
		assert.equal(shouldStopIdleEditor(parseIdleEditorCheck("")), false);
		assert.equal(shouldStopIdleEditor(parseIdleEditorCheck("beat=1200\n")), false);
		assert.equal(shouldStopIdleEditor(parseIdleEditorCheck("lock=free\n")), false);
		assert.equal(shouldStopIdleEditor(parseIdleEditorCheck("beat=abc\nlock=free\n")), false);
	});


});






describe("a tab that comes back on screen", () => {

	const base = { awayMs: 5000, wasResting: false, sinceHeartbeatMs: 30 * 1000, reopenAfterMs: 14 * 60 * 1000, minGapMs: 60 * 1000 };

	it("does nothing when someone flicks between tabs", () => {
		assert.equal(tabReturnAction(base), "none");
	});

	it("sends one heartbeat after a short look away", () => {
		assert.equal(tabReturnAction({ ...base, awayMs: 70 * 1000, sinceHeartbeatMs: 90 * 1000 }), "beat");
	});

	it("opens the sandbox again when the tab was away long enough for it to end itself", () => {
		assert.equal(tabReturnAction({ ...base, awayMs: PREVIEW_UNSEEN_LIMIT_MS, sinceHeartbeatMs: 3 * 60 * 1000 }), "beat-and-reopen");
		// The sandbox counts from the last call that reached it, which can be
		// twenty seconds before the tab was hidden.
		assert.equal(tabReturnAction({ ...base, awayMs: PREVIEW_UNSEEN_LIMIT_MS - 20 * 1000 }), "beat-and-reopen");
	});

	it("opens it again when this editor had been reported idle", () => {
		assert.equal(tabReturnAction({ ...base, wasResting: true }), "beat-and-reopen");
	});

	it("opens it again without asking when the last heartbeat is old", () => {
		assert.equal(tabReturnAction({ ...base, sinceHeartbeatMs: 15 * 60 * 1000 }), "reopen");
	});

});
