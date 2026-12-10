// @/services/harness/rest.ts
//
// Stopping a sandbox that nobody is using any more.
//
// The dashboard's pages (Photos, Blog posts, Pages, SEO) wake a site's
// sandbox to read a list or save a change. A woken sandbox runs for its full
// session (SESSION_TIMEOUT_MS, 15 minutes, billed) even when the read took
// three seconds and nobody opens the editor. So every helper run leaves a
// mark, and a little later (REST_DELAY_MS) the sandbox is stopped when
// nothing has touched it since and no editor has it open.
//
// The decision is here, apart from the steps, so it can be tested
// (tests/unit/preview-idle.test.ts). What reads the sandbox and stops it is
// restWhenUnused in steps/run-helper.ts.




// How long after the last dashboard read or change before the sandbox is
// stopped. Long enough that a run of actions (several photos uploaded one
// after another, a list and then a post opened from it) never stops and
// wakes it in between: a stop takes about ten seconds, and a wake that
// arrives during one waits for it.
export const REST_DELAY_MS = 60 * 1000;




export type RestCheck = {
	// The mark in the sandbox now, and the one this run left.
	mark: string;
	stamp: string;
	// A change is being made (publish, an agent run, a save).
	lockHeld: boolean;
	// The preview is being served: an editor opened this sandbox.
	editorUp: boolean;
};


// Stop only when this run was the last thing to touch the sandbox, nothing
// is changing it, and no editor is open on it. An editor keeps its sandbox
// by its own heartbeats (services/harness/preview/preview-idle.ts).
export function shouldRest(check: RestCheck) {
	if (check.editorUp || check.lockHeld) {
		return false;
	}
	return check.mark !== "" && check.mark === check.stamp;
}


// The answer of the check script: three lines, "mark=", "lock=", "proxy=".
// A line that is missing counts as "do not stop".
export function parseRestCheck(stdout: string, stamp: string): RestCheck {
	const value = (key: string) => stdout.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim();
	const proxy = value("proxy");
	return {
		mark: value("mark") ?? "",
		stamp,
		lockHeld: value("lock") !== "free",
		editorUp: proxy === undefined || proxy !== "000",
	};
}






// ============================================
// An editor that has gone idle
// ============================================
// The editor stops sending heartbeats when nobody has worked in it for ten
// minutes, and says so until the sandbox has stopped
// (services/harness/preview/preview-idle.ts). Where a sandbox ends by itself without
// heartbeats (Vercel) that is all it takes. Where it does not (Modal: the
// open tab's own connection keeps it up), the server stops it, unless someone
// else is using it.
//
// "Someone else" is another editor: every editor has an id of its own, and
// its opens and heartbeats are kept under it in the sandbox (BEAT_DIR in
// constants.ts). The idle editor's own are left out. Until 2026-12-04 there was
// one mark for all of them, and the idle editor's own last heartbeat, always
// about four minutes old when it went idle, counted as "another editor
// lately": an editor left on screen was never stopped, and its sandbox ran
// for the whole 24 hours.


// How recent another editor's heartbeat has to be for the site to count as
// in use. Heartbeats come every four minutes; this allows for a late one.
export const ACTIVE_EDITOR_WINDOW_MS = 6 * 60 * 1000;


// The name an editor's opens and heartbeats are kept under: its id when it is
// one (letters, digits and dashes: it becomes a file name and is passed to a
// shell), "unknown" for anything else. An editor from before ids were sent
// has none, so they all share "unknown" and count as another editor to
// everyone, themselves included: for them nothing changes.
export const UNKNOWN_EDITOR = "unknown";

export function editorMarkName(editor: unknown) {
	return typeof editor === "string" && /^[A-Za-z0-9-]{8,64}$/.test(editor) ? editor : UNKNOWN_EDITOR;
}


export type IdleEditorCheck = {
	// How long ago any OTHER editor last opened the site or sent a heartbeat.
	beatAgeMs: number;
	// A change is being made (publish, an agent run, a save).
	lockHeld: boolean;
};


// Stop when no other editor has shown itself lately and nothing is changing
// the site. Stopping loses nothing (the files are saved as it ends), so the
// doubt goes the other way from shouldRest only where the answer is missing.
export function shouldStopIdleEditor(check: IdleEditorCheck) {
	if (check.lockHeld) {
		return false;
	}
	return check.beatAgeMs > ACTIVE_EDITOR_WINDOW_MS;
}


// The answer of the check script: "beat=<seconds since the last one>" and
// "lock=free|held". A line that is missing or unreadable counts as "do not stop".
export function parseIdleEditorCheck(stdout: string): IdleEditorCheck {
	const value = (key: string) => stdout.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim();
	const seconds = Number(value("beat"));
	return {
		beatAgeMs: value("beat") !== undefined && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 0,
		lockHeld: value("lock") !== "free",
	};
}
