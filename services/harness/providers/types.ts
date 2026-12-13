// @/services/harness/providers/types.ts
//
// What the dev environment needs from whoever runs its sandboxes.
//
// The dev environment (services/harness: flows/ and steps/) is mostly its own
// logic: the git working copy, publish, undo, the helpers, the coding agent.
// Only a small part talks to the sandbox service itself: finding or making a
// site's sandbox, running a command in it, writing a file, its public
// address, its time limit, stopping it. That part is behind these two
// interfaces, so the service can be changed without touching the rest.
//
// There is one provider, Modal (providers/modal/). Vercel Sandbox was the
// first; it was retired on 2026-11-26 and its provider is kept, unused, in
// legacy/dev-environment-vercel/. It still implements these interfaces.
//
// Nothing here names a provider's own types.




// A command that ran to the end.
export type DevCommandResult = {
	exitCode: number;
	stdout(): Promise<string>;
	stderr(): Promise<string>;
};


export type DevCommand = {
	cmd: string;
	args?: string[];
	cwd?: string;
	env?: Record<string, string>;
};


export type DevFile = {
	path: string;
	content: string | Uint8Array;
	// The content carries a credential (a tool server's token): the provider
	// writes it readable by its owner only, and never puts it in a command's
	// arguments on the way (where `ps` and logs would show it). A provider
	// that cannot do both refuses the file.
	private?: boolean;
};




// How a command inside a sandbox reaches the app on the host (hostApp).
//   url      the app's root as the sandbox sees it, no trailing slash:
//            "<url>/api/x" reaches the app's /api/x
//   headers  what every request to it must carry on the way (a proxy's
//            token); added as they are, never logged
export type DevHostApp = {
	url: string;
	headers: Record<string, string>;
};




// What a sandbox handed over by the provider was started from.
//   "running":    it was already up; nothing was started.
//   "restored":   a new one, from the files the last one saved as it ended.
//   "checkpoint": a new one, from the copy the dev environment recorded
//                 itself, because those files were not there. Changes made
//                 after that copy was taken are missing.
//   "fresh":      a new one, from nothing, and nothing is missing (a first
//                 open, or the first after a Rebuild).
//   "lost":       a new one, from nothing, although the site had a sandbox
//                 before: its unpublished work could not be brought back.
export type DevSandboxStart = "running" | "restored" | "checkpoint" | "fresh" | "lost";


// What the dev environment keeps about a site between sandboxes (the
// SiteCheckpoint table), handed to the provider when it opens or removes one.
export type DevSavedCopy = {
	// The image of the last recorded copy (the provider's checkpoint).
	checkpointImageId?: string | null;
	// A Rebuild threw the site's files away: starting from nothing is expected.
	expectFresh?: boolean;
};




// A file write or a command sent to a sandbox did not come back in the time
// it is given. Its own error, because of what it can leave behind: where a
// command from outside counts as use for as long as it runs (Modal), the
// stuck one holds the sandbox past its idle limit. Whoever started the
// sandbox stops it when they see this (openDevEnvironment in flows/open.ts).
export class DevSandboxStuckError extends Error {
	constructor(what: string, afterMs: number) {
		super(`The sandbox did not answer in ${Math.round(afterMs / 1000)} seconds (${what}).`);
		this.name = "DevSandboxStuckError";
	}
}




// One site's sandbox.
export interface DevSandbox {


	// The sandbox's own name (sandboxNameFor(repoName)).
	readonly name: string;


	// What this sandbox was started from, when the provider handed it over.
	readonly start: DevSandboxStart;


	// Run a command and wait for it. No shell: the command and each argument
	// are passed as they are. Both this and writeFiles have a time limit and
	// throw DevSandboxStuckError when it passes.
	runCommand(command: DevCommand): Promise<DevCommandResult>;


	// Start a command and leave it running (the preview's servers).
	startCommand(command: DevCommand): Promise<void>;


	writeFiles(files: DevFile[]): Promise<void>;


	// The public address of one of the sandbox's ports ("https://…", no
	// trailing slash). Throws when the port is not served.
	domain(port: number): string;


	// How a command in the sandbox reaches the app on the host, for the
	// run's extra tool servers (runAgent's toolServers). Only the paths
	// under TOOL_SERVER_PATH_PREFIX (config.ts) need to work. null, or no
	// method at all: the sandbox cannot reach the app, and tool servers are
	// left out of its runs with a note. Only the plain Docker provider has
	// one (its proxy's /host/ route).
	hostApp?(): Promise<DevHostApp | null>;


	stop(): Promise<void>;


}




// What egress a sandbox is allowed, and with which credentials attached on
// the way out. allowPush is on only for the length of a Publish.
export type DevNetworkAccess = {
	repoName: string;
	allowPush?: boolean;
};




export interface DevSandboxProvider {


	// Whether a sandbox that gets no heartbeats ends by itself. True on
	// Vercel (the session runs out). False on Modal, where an open editor
	// tab's connection keeps it up: there an editor that has gone idle has to
	// be stopped by the server (heartbeat in flows/open.ts).
	readonly endsWithoutHeartbeats: boolean;


	// The file inside a sandbox that holds the process id of its main
	// command, where ending that command ends the sandbox and saves its
	// files (Modal: the supervisor). The proxy's watchdog uses it to end a
	// sandbox nobody is looking at (proxy-script.ts). null where a sandbox
	// cannot end itself that way.
	readonly mainPidFile: string | null;


	// The site's sandbox, made if there is none and woken if it is stopped,
	// with its full session time ahead of it. For work that is about to
	// happen: open, an agent run, publish, a dashboard read.
	// `saved` is what to fall back on when the last sandbox's own files are
	// not there, and whether starting from nothing is expected.
	open(repoName: string, saved?: DevSavedCopy): Promise<DevSandbox>;


	// The site's sandbox only if it is running now. Never makes one and never
	// wakes one. For a heartbeat, a stop, a read that can do without.
	running(repoName: string): Promise<DevSandbox | null>;


	// Keep a running sandbox going a little longer (the editor's heartbeat).
	// Never wakes a stopped one; says whether it is still running.
	keepAlive(repoName: string): Promise<{ running: boolean }>;


	// Set what the sandbox may reach. Applied on every open (a sandbox that
	// already exists does not pick up a changed list by itself) and around
	// a Publish.
	setNetworkAccess(sandbox: DevSandbox, access: DevNetworkAccess): Promise<void>;


	// Take a copy of a running sandbox's files that a later open can start
	// from (DevSavedCopy.checkpointImageId). The sandbox goes on running.
	checkpoint(sandbox: DevSandbox): Promise<{ imageId: string }>;


	// Delete a recorded copy a newer one has replaced.
	deleteCheckpoint(imageId: string): Promise<void>;


	// Throw the site's sandbox away, files and all, with the recorded copy
	// named in `saved`. The next open makes a new one.
	remove(repoName: string, saved?: DevSavedCopy): Promise<{ existed: boolean }>;


	// Run a script in a sandbox by its name, only if it is running, without
	// any chance of waking it. Null when it is not running. `stop` stops
	// that same sandbox. For the check that stops a sandbox nobody is using
	// (restWhenUnused), which runs after the request that used it is over.
	inspectRunning(sandboxName: string, script: string): Promise<{ stdout: string; stop(): Promise<void> } | null>;


}
