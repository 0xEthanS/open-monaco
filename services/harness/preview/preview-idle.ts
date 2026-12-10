// @/services/harness/preview/preview-idle.ts
//
// When the editor keeps a site's sandbox running, and when it lets it stop.
//
// A running sandbox is billed for every minute (2 vCPUs, 4 GB), whether or
// not anything happens in it. The editor used to send a heartbeat every four
// minutes for as long as its tab was on screen, so a tab left open kept the
// sandbox running for hours. Now a heartbeat is only sent while someone is
// working: a click, a key, a scroll or a mouse move in the editor or in the
// preview, or a change the assistant is still making.
//
// After PREVIEW_IDLE_LIMIT_MS without any of that the heartbeats stop, and
// the server is told that this editor has gone idle (beatAction), at every
// tick until it answers that the sandbox has stopped. On
// Vercel the sandbox then stops by itself when the time it had left runs out
// (at most SESSION_TIMEOUT_MS, 15 minutes, after the last heartbeat). On
// Modal the server stops it there and then, unless another editor is still
// working on the site. The first thing the user does after that brings it
// back (returnAction).
//
// Kept apart from renderer.tsx so it can be tested (tests/unit/preview-idle.test.ts).




// How long without any activity before the editor stops keeping the sandbox up.
export const PREVIEW_IDLE_LIMIT_MS = 10 * 60 * 1000;




// How long the preview can go unseen (its tab closed or hidden, the computer
// asleep) before the sandbox ends itself: the watchdog in
// services/harness/sandbox-scripts/proxy-script.ts, fed by the bridge every twenty
// seconds while the tab is on screen. Two minutes, not one: a look at
// another tab should not cost the twenty seconds it takes to open again.
export const PREVIEW_UNSEEN_LIMIT_MS = 2 * 60 * 1000;




// Nobody has done anything for the idle limit, and nothing is being changed.
// A change in progress (busy) is never idle, however long it takes.
export function isPreviewIdle(input: { now: number; lastActivityAt: number; busy: boolean; idleLimitMs?: number }) {
	if (input.busy) {
		return false;
	}
	return input.now - input.lastActivityAt > (input.idleLimitMs ?? PREVIEW_IDLE_LIMIT_MS);
}




// What one tick of the heartbeat does.
//   "beat":      someone is working and the tab is on screen: keep the
//                sandbox running.
//   "tell-idle": nobody has done anything for the idle limit. Say so to the
//                server, and again at every tick until it has answered that
//                the sandbox is stopped (rested). Not once: the server
//                leaves the sandbox running while another editor is working
//                or a change is being made, and a request can fail, and
//                either way nothing else would ask again. On Vercel that
//                changes nothing (a sandbox
//                without heartbeats stops by itself). On Modal it is what
//                stops it: there an open tab's hot-reload connection keeps
//                the sandbox up whether or not anyone is there, and a tab
//                that is not on screen does too. So this is sent from a
//                hidden tab as well: a hidden tab sees no activity, and goes
//                idle like any other.
//   "none":      the sandbox has stopped, or the tab is hidden and not
//                idle yet.
export function beatAction(input: { visible: boolean; idle: boolean; rested: boolean }): "beat" | "tell-idle" | "none" {
	if (input.idle) {
		return input.rested ? "none" : "tell-idle";
	}
	return input.visible ? "beat" : "none";
}




// What to do at the first activity after a pause.
//   "none":   the pause was shorter than the idle limit; heartbeats never stopped.
//   "beat":   heartbeats had stopped, but the sandbox still has time left
//             from the last one: send one now and carry on.
//   "reopen": the last heartbeat is old enough that the sandbox has stopped,
//             or is about to: open it again (resume and restart its processes).
export function returnAction(input: {
	now: number;
	// The activity before this one.
	lastActivityAt: number;
	lastHeartbeatAt: number;
	// How long after a heartbeat the sandbox is taken to have stopped.
	reopenAfterMs: number;
	idleLimitMs?: number;
}): "none" | "beat" | "reopen" {
	if (input.now - input.lastActivityAt <= (input.idleLimitMs ?? PREVIEW_IDLE_LIMIT_MS)) {
		return "none";
	}
	if (input.now - input.lastHeartbeatAt > input.reopenAfterMs) {
		return "reopen";
	}
	return "beat";
}




// What to do when the tab comes back on screen.
//   "reopen":           the last heartbeat is old enough that the sandbox has
//                       stopped: open it again.
//   "beat-and-reopen":  the sandbox may have been stopped on purpose (this
//                       editor had gone idle, or the tab was away long enough
//                       for the sandbox to end itself): ask, and open it
//                       again if it has, not the "Restart sandbox" screen.
//   "beat":             a short look away: one heartbeat, unless one was
//                       sent a moment ago.
//   "none":             flicking between tabs.
export function tabReturnAction(input: {
	// How long the tab was off screen.
	awayMs: number;
	// The server had been told this editor was idle.
	wasResting: boolean;
	sinceHeartbeatMs: number;
	reopenAfterMs: number;
	minGapMs: number;
	// A little under the limit: the sandbox's clock starts at the last call
	// that reached it, up to twenty seconds before the tab was hidden.
	unseenLimitMs?: number;
}): "reopen" | "beat-and-reopen" | "beat" | "none" {
	if (input.sinceHeartbeatMs > input.reopenAfterMs) {
		return "reopen";
	}
	if (input.wasResting || input.awayMs > (input.unseenLimitMs ?? PREVIEW_UNSEEN_LIMIT_MS - 30 * 1000)) {
		return "beat-and-reopen";
	}
	return input.sinceHeartbeatMs > input.minGapMs ? "beat" : "none";
}
