// @/services/dev-environment/providers/modal/lifecycle.ts
//
// The decisions the Modal provider makes when something goes wrong while it
// finds or starts a site's sandbox. They are here, apart from provider.ts,
// so they can be tested without Modal (tests/unit/modal-lifecycle.test.ts):
// each one is the difference between bringing a site's unpublished work back
// and silently starting it from nothing.
//
// The SDK's error classes are passed in, so this file does not import the
// SDK.




type ErrorClass = new (...args: never[]) => Error;


// "There is no such thing". The SDK has a class for it, but not every call
// uses it: making a sandbox from an image that has been deleted fails with a
// plain client error whose message starts with the status, "NOT_FOUND"
// (found by scripts/modal-trial/provider-trial.ts). Both count.
export function isMissing(error: unknown, NotFoundError: ErrorClass) {
	if (error instanceof NotFoundError) {
		return true;
	}
	return /\bNOT_FOUND\b/.test(String((error as { message?: unknown })?.message ?? error));
}




// A command was refused because the sandbox is on its way out. Modal still
// lists a sandbox as running while its files are being saved, and answers a
// command to it with FAILED_PRECONDITION "Modal Sandbox is shutting down";
// a moment later, once it has gone, with NOT_FOUND "This Sandbox has already
// shut down". Read from the message: the SDK has no class of its own for
// either (both seen in scripts/modal-trial/provider-trial.ts).
export function isEnding(error: unknown) {
	const text = String((error as { message?: unknown })?.message ?? error);
	return /shutting down|shut down|\bFAILED_PRECONDITION\b|\bNOT_FOUND\b|already (terminated|finished|stopped)|not running/i.test(text);
}




// Asking a sandbox that has ended for the files it saved.
//   "none":  there is definitely nothing to restore. It was made without the
//            exit-snapshot option (InvalidError), the save itself failed and
//            the files are gone (SnapshotCreationError), or the sandbox no
//            longer exists (NotFoundError). Starting from the base image is
//            the only thing left.
//   "error": anything else: a timeout while the save is still running, a
//            network failure. The files may well be there, so the caller
//            must fail and let the open be tried again, never start fresh.
export function exitSnapshotVerdict(
	error: unknown,
	classes: { InvalidError: ErrorClass; SnapshotCreationError: ErrorClass; NotFoundError: ErrorClass }
): "none" | "error" {
	if (error instanceof classes.InvalidError || error instanceof classes.SnapshotCreationError || isMissing(error, classes.NotFoundError)) {
		return "none";
	}
	return "error";
}




// Making the sandbox failed.
//   "retry": the name is taken. Another open made it a moment ago, or the
//            last sandbox of that name is still ending. Look again shortly.
//   "fresh": it was being started from saved files and they do not exist any
//            more (deleted by a rebuild, or expired). Start from the base
//            image. Only when it was a restore: the base image going missing
//            is a real error.
//   "fail":  anything else.
export function openPlan(
	error: unknown,
	classes: { AlreadyExistsError: ErrorClass; NotFoundError: ErrorClass },
	restoring: boolean
): "retry" | "fresh" | "fail" {
	if (error instanceof classes.AlreadyExistsError) {
		return "retry";
	}
	if (restoring && isMissing(error, classes.NotFoundError)) {
		return "fresh";
	}
	return "fail";
}




// What a new sandbox for a site can be started from, best first. The caller
// tries each in turn and moves on only when the one before it turns out not
// to exist any more (openPlan's "fresh").
//   "restored":   the files the site's last sandbox saved as it ended.
//   "checkpoint": the copy the dev environment recorded itself, for when
//                 that save is not there. It may be a little behind.
//   "fresh":      the base image, and nothing is missing: a site's first
//                 open, or the first after a Rebuild (expectFresh).
//   "lost":       the base image, although the site had a sandbox before.
//                 Whatever was unpublished is gone, and the owner is told.
// The list always ends in one of the last two.
export type StartSource = "restored" | "checkpoint" | "fresh" | "lost";

export function startCandidates(known: {
	// The site has had a sandbox before, as far as the sandbox service says.
	hadSandbox: boolean;
	// That sandbox's own save is there to start from.
	exitSnapshot: boolean;
	// The dev environment has a recorded copy.
	hasCheckpoint: boolean;
	// A Rebuild threw the site's files away on purpose.
	expectFresh: boolean;
}): StartSource[] {
	const candidates: StartSource[] = [];
	if (known.exitSnapshot) {
		candidates.push("restored");
	}
	if (known.hasCheckpoint) {
		candidates.push("checkpoint");
	}
	const hadWork = known.hadSandbox || known.hasCheckpoint;
	candidates.push(hadWork && !known.expectFresh ? "lost" : "fresh");
	return candidates;
}
