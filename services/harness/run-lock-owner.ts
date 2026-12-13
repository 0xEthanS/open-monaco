// @/services/harness/run-lock-owner.ts
//
// Who holds the run lock, in words a page can show (getRunStatus in
// flows/open.ts) and the rule steps/run-lock.ts reclaims a dead lock by.
// Pure, apart from the steps, so it can be tested
// (tests/unit/run-lock-owner.test.ts).
//
// The lock file holds its owner's name (acquireRunLock in steps/run-lock.ts):
//   publish     Publish (a folder of files: Save version)        flows/publish.ts
//   discard     Discard                                          flows/publish.ts
//   history     Undo / redo                                      flows/history.ts
//   version     Load a site's version / go back to a saved one   flows/history.ts
//   edit        a direct text edit, the tracking extra           flows/edit-text.ts, extras/tracking
//   stop        Stop & restore, while it stops a run             flows/stop.ts
//   blog:<...>  a blog write
// Anything else is an agent run: its owner is the chat's id (lockOwnerFor).
// A new owner name must be added here, or it is taken for an agent run: its
// lock is then reclaimed (the agent stopped, the run checkpoint put back)
// once the agent server says nothing is working.






// What getRunStatus reports. "change" is an agent run.
export type RunLockActivity = "change" | "publish" | "discard" | "history" | "version" | "edit" | "blog" | "stop";


const NAMED_OWNERS: readonly RunLockActivity[] = ["publish", "discard", "history", "version", "edit", "stop"];


export function runLockActivity(owner: string): RunLockActivity {
	const named = NAMED_OWNERS.find((name) => name === owner);
	if (named) {
		return named;
	}
	return owner.startsWith("blog:") ? "blog" : "change";
}


// An agent run holds it: the only kind of holder that can be asked whether
// it is still working (runLockIsDead in steps/run-lock.ts).
export function isAgentLockOwner(owner: string) {
	return runLockActivity(owner) === "change";
}
