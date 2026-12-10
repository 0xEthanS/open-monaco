// @/services/harness/steps/sandbox.ts
//
// Getting a site's sandbox: getDevSandbox (starts one if needed) and
// getRunningSandbox (never wakes a stopped one), the sandbox -> site map,
// sandbox events (noteEvent), the start note, and the network policy.

import "server-only";

import { store } from "../app";
import { START_NOTE } from "../constants";
import { devSandboxes } from "../providers";
import type { DevSandbox } from "../providers/types";
import { reportSandboxEvent } from "../report-sandbox-event";
import { type SandboxEventKind, siteOfSandboxName } from "../sandbox-events";
import type { DevEnvironmentStartNote } from "../types";
import { sh } from "./shell";






// ============================================
// 1. Get or create the sandbox
// ============================================
// The sandbox service itself is behind providers/ (providers/types.ts says
// what is asked of it; providers/modal/ is the provider). Nothing in this
// file names a provider.
export async function getDevSandbox(repoName: string) {


	// What to fall back on if the last sandbox's own files are not there
	// (see "The recorded copy" below). Not being able to read it must not
	// stop a site from opening.
	const saved = await store.getSiteCheckpoint(repoName).catch(() => null);


	const sandbox = await devSandboxes().open(repoName, {
		checkpointImageId: saved?.imageId ?? null,
		expectFresh: saved?.expectFresh ?? false,
	});
	sandboxRepos.set(sandbox, repoName);


	// The site did not come back as it was left. Whoever started it may be
	// an agent run or a dashboard page, so the note waits in the sandbox for
	// the next editor that opens the site (openDevEnvironment).
	if (sandbox.start === "lost" || sandbox.start === "checkpoint") {
		console.log("---------- Dev Env Started Without Its Latest Files (sandbox, from, copy recorded at): ", sandbox.name, sandbox.start, saved?.savedAt ?? null);
		noteEvent(repoName, "setup", "Started without its latest files", { from: sandbox.start, copyRecordedAt: saved?.savedAt ?? null });
		const note: DevEnvironmentStartNote = {
			kind: sandbox.start,
			savedAt: sandbox.start === "checkpoint" && saved ? saved.savedAt.toISOString() : null,
		};
		await sandbox.writeFiles([{ path: START_NOTE, content: JSON.stringify(note) }]).catch(() => undefined);
	}


	return sandbox;


}


// Look the sandbox up WITHOUT waking it. getDevSandbox() resumes a stopped
// sandbox (a new billed session), which is right for open / agent / publish
// but not for a heartbeat, a stop or a read. Returns null when there is no
// sandbox yet or its session isn't running.
export async function getRunningSandbox(repoName: string) {
	const sandbox = await devSandboxes().running(repoName);
	if (sandbox) {
		sandboxRepos.set(sandbox, repoName);
	}
	return sandbox ? { sandbox } : null;
}


// Which site each sandbox object belongs to (set where one is fetched), so
// code that is only handed the sandbox can record a copy for the right site.
export const sandboxRepos = new WeakMap<DevSandbox, string>();


// A failure the harness logs and carries on from is also kept as a sandbox
// event, for the admin's dashboard (sandbox-events.ts). Called beside the
// log line, never in place of it. `site` is the sandbox, the site's name,
// or null where neither is to hand. It never throws and nothing waits for it.
export function noteEvent(site: DevSandbox | string | null, kind: SandboxEventKind, source: string, detail?: unknown) {
	try {
		const repoName = site === null ? siteOfSandboxName(null)
			: typeof site === "string" ? site
			: sandboxRepos.get(site) ?? siteOfSandboxName(site.name);
		reportSandboxEvent(repoName, kind, source, detail);
	} catch {
		// Reporting is never what fails.
	}
}


// The note getDevSandbox left, for the editor. Read once: it is removed as
// it is read, so only the first editor to open the site is told.
export async function takeStartNote(sandbox: DevSandbox): Promise<DevEnvironmentStartNote | null> {
	const read = await sh(sandbox, `cat ${START_NOTE} 2>/dev/null && rm -f ${START_NOTE}`).catch(() => null);
	if (!read?.stdout) {
		return null;
	}
	try {
		const note = JSON.parse(read.stdout) as DevEnvironmentStartNote;
		return note.kind === "lost" || note.kind === "checkpoint" ? note : null;
	} catch {
		return null;
	}
}


// A sandbox that already exists does not pick up a changed allowlist by
// itself. Re-apply the egress policy on open so changes reach it.
export async function applyNetworkPolicy(sandbox: DevSandbox, repoName: string) {
	await devSandboxes().setNetworkAccess(sandbox, { repoName });


}
