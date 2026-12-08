// @/legacy/dev-environment-vercel/vercel.ts
//
// RETIRED 2026-11-26. Kept for reference; nothing imports it. The dev
// environment runs on Modal (services/dev-environment/providers/modal/).
// See legacy/README.md for what this was and what bringing it back takes.
// The `@vercel/sandbox` package it imports is no longer installed and
// legacy/ is left out of the type check, so it is not guaranteed to compile.
//
// The dev environment on Vercel Sandbox: one persistent sandbox per site.
// A stopped sandbox snapshots its filesystem and resumes in about a second;
// its processes do not survive and are started again by ensureProcesses().
//
// This is the code that used to sit at the top of
// services/dev-environment/index.ts, and then in
// services/dev-environment/providers/vercel.ts. It implemented the provider
// interface (providers/types.ts) as it stood on the day it was retired.

import "server-only";

import { APIError, Sandbox, type Session } from "@vercel/sandbox";

import {
	HEARTBEAT_EXTEND_MS,
	HEARTBEAT_MIN_EXTEND_MS,
	OPENCODE_PORT,
	PREVIEW_PORT,
	sandboxNameFor,
	SESSION_TIMEOUT_MS,
} from "@/services/dev-environment/config";
import { buildNetworkPolicy } from "@/legacy/dev-environment-vercel/network-policy";
import type { DevCommand, DevFile, DevNetworkAccess, DevSandbox, DevSandboxProvider } from "@/services/dev-environment/providers/types";




// Explicit Vercel Sandbox credentials (VERCEL_OIDC_TOKEN expires when pulled
// locally). Empty -> the SDK falls back to its OIDC lookup. This used to be
// in services/dev-environment/config.ts; it came here when the app stopped
// reading the SANDBOX_VERCEL_* settings altogether.
const SANDBOX_CREDENTIALS =
	process.env.SANDBOX_VERCEL_TOKEN &&
	process.env.SANDBOX_VERCEL_TEAM_ID &&
	process.env.SANDBOX_VERCEL_PROJECT_ID
		? {
				token: process.env.SANDBOX_VERCEL_TOKEN,
				teamId: process.env.SANDBOX_VERCEL_TEAM_ID,
				projectId: process.env.SANDBOX_VERCEL_PROJECT_ID,
			}
		: {};






// ============================================
// One sandbox
// ============================================
class VercelDevSandbox implements DevSandbox {


	// The SDK's own object. Only this file reads it.
	constructor(readonly raw: Sandbox) {}


	get name() {
		return this.raw.name;
	}


	async runCommand({ cmd, args, cwd, env }: DevCommand) {
		const result = await this.raw.runCommand({ cmd, args, cwd, env });
		return {
			exitCode: result.exitCode,
			stdout: () => result.stdout(),
			stderr: () => result.stderr(),
		};
	}


	// runCommand({ detached: true }); shell backgrounding proved unreliable.
	async startCommand({ cmd, args, cwd, env }: DevCommand) {
		await this.raw.runCommand({ cmd, args, cwd, env, detached: true });
	}


	async writeFiles(files: DevFile[]) {
		await this.raw.writeFiles(files);
	}


	domain(port: number) {
		return this.raw.domain(port);
	}


	async stop() {
		await this.raw.stop();
	}


}


function rawOf(sandbox: DevSandbox): Sandbox {
	if (!(sandbox instanceof VercelDevSandbox)) {
		throw new Error("This sandbox was not made by the Vercel provider.");
	}
	return sandbox.raw;
}






// ============================================
// 1. Get or create the sandbox
// ============================================
async function open(repoName: string): Promise<DevSandbox> {


	const name = sandboxNameFor(repoName);


	let sandbox: Sandbox;
	try {
		sandbox = await createOrGet(name, repoName);
	} catch (error) {
		// Two opens racing on a brand-new repo: both see not_found, one create
		// wins and the other gets 400 "already exists". Fetch the winner.
		if (String((error as { text?: string })?.text ?? error).includes("already exists")) {
			sandbox = await Sandbox.get({ name, ...SANDBOX_CREDENTIALS });
		} else {
			throw error;
		}
	}


	await topUpSession(sandbox);


	return new VercelDevSandbox(sandbox);


}


// Everything that asks for the sandbox through open() is about to do
// work in it (open, an agent run, publish, a scan), so make sure the session
// has its full SESSION_TIMEOUT_MS left before the work starts.
//
// Without this a sandbox that was already running kept whatever time it had:
// opening the site did not add any, and the first heartbeat only comes four
// minutes after the open. A session that started 15 minutes earlier ended 16
// seconds into an agent run, which then failed with "This sandbox isn't
// listening". A sandbox that was just woken already has its full time, and
// then this does nothing.
async function topUpSession(sandbox: Sandbox) {
	try {
		const session = sandbox.currentSession();
		if (session.status !== "running") {
			return;
		}
		const startedAt = (session.startedAt ?? session.createdAt).getTime();
		const remaining = startedAt + session.timeout - Date.now();
		const extendBy = SESSION_TIMEOUT_MS - remaining;
		if (extendBy < HEARTBEAT_MIN_EXTEND_MS) {
			return;
		}
		//console.log("---------- Dev Env Session Topped Up (ms remaining, extended by): ", remaining, extendBy);
		await session.extendTimeout(extendBy);
	} catch (error) {
		// Not fatal: the work may still fit in the time that is left.
		console.log("---------- Dev Env Session Top-Up Error: ", error);
	}
}


async function createOrGet(name: string, repoName: string) {


	const sandbox = await Sandbox.getOrCreate({
		name,
		runtime: "node24",
		ports: [PREVIEW_PORT, OPENCODE_PORT],
		resources: { vcpus: 2 },
		timeout: SESSION_TIMEOUT_MS,
		persistent: true,
		networkPolicy: buildNetworkPolicy({ repoName }),
		snapshotExpiration: 0,
		keepLastSnapshots: { count: 1 },
		tags: { app: "harness-ui", repo: repoName.slice(0, 60) },
		...SANDBOX_CREDENTIALS,
	});


	return sandbox;


}


// Look the sandbox up WITHOUT waking it. open() resumes a stopped
// sandbox (a new billed session), which is right for open / agent / publish
// but not for a heartbeat, a stop or a read. Returns null when there is no
// sandbox yet or its session isn't running.
async function findRunning(name: string): Promise<{ sandbox: Sandbox; session: Session } | null> {


	let sandbox: Sandbox;
	try {
		sandbox = await Sandbox.get({ name, resume: false, ...SANDBOX_CREDENTIALS });
	} catch (error) {
		if (error instanceof APIError && error.response.status === 404) {
			return null;
		}
		throw error;
	}


	// currentSession() throws when the sandbox has never had a session.
	let session: Session;
	try {
		session = sandbox.currentSession();
	} catch {
		return null;
	}


	if (session.status !== "running") {
		return null;
	}


	return { sandbox, session };


}


async function running(repoName: string): Promise<DevSandbox | null> {
	const found = await findRunning(sandboxNameFor(repoName));
	return found ? new VercelDevSandbox(found.sandbox) : null;
}


// getOrCreate only applies config when it creates. Re-apply the egress policy
// on open so allowlist changes reach environments that already exist.
async function setNetworkAccess(sandbox: DevSandbox, { repoName, allowPush = false }: DevNetworkAccess) {
	await rawOf(sandbox).update({ networkPolicy: buildNetworkPolicy({ repoName, allowPush }) });


}






// ============================================
// Heartbeat
// ============================================
// Keep a RUNNING sandbox alive; never wake a stopped one (only open does
// that, because it also restarts the processes). extendTimeout ADDS to the
// time left, so top the session back up to SESSION_TIMEOUT_MS instead of
// adding a fixed amount per beat -- otherwise every beat banks extra time and
// the sandbox outlives the tab by far more than the session timeout.
async function keepAlive(repoName: string) {


	const found = await findRunning(sandboxNameFor(repoName));
	if (!found) {
		return { running: false };
	}


	const { session } = found;


	const startedAt = (session.startedAt ?? session.createdAt).getTime();
	const remaining = startedAt + session.timeout - Date.now();
	// Capped at HEARTBEAT_EXTEND_MS so a beat can never add more than before.
	const extendBy = Math.min(SESSION_TIMEOUT_MS - remaining, HEARTBEAT_EXTEND_MS);
	//console.log("---------- Dev Env Heartbeat (ms remaining, extend by): ", remaining, extendBy);


	// Beats that arrive close together (tab switches, several tabs) are no-ops.
	if (extendBy < HEARTBEAT_MIN_EXTEND_MS) {
		return { running: true };
	}


	try {
		// On the session, not the sandbox: sandbox.extendTimeout() would resume
		// a session that stopped in the meantime.
		await session.extendTimeout(extendBy);
	} catch (error) {
		// Stopped between the lookup and the extend.
		if (error instanceof APIError && (error.response.status === 410 || error.response.status === 422)) {
			return { running: false };
		}
		throw error;
	}


	return { running: true };


}






// ============================================
// Rebuild: throw the sandbox away
// ============================================
async function remove(repoName: string) {


	const name = sandboxNameFor(repoName);


	let sandbox: Sandbox;
	try {
		sandbox = await Sandbox.get({ name, resume: false, ...SANDBOX_CREDENTIALS });
	} catch (error) {
		if (error instanceof APIError && error.response.status === 404) {
			return { existed: false };
		}
		throw error;
	}


	// Stop first: a session in flight is ended, not left running.
	let status: string | null = null;
	try {
		status = sandbox.currentSession().status;
	} catch {
		status = null;
	}
	if (status === "running") {
		await sandbox.stop();
	}


	await sandbox.delete();


	return { existed: true };


}






// ============================================
// A look at a running sandbox that can never wake it
// ============================================
// Everything here goes through the session, never the sandbox: a command on
// the sandbox would wake one that has already stopped.
async function inspectRunning(sandboxName: string, script: string) {


	let found: { sandbox: Sandbox; session: Session } | null;
	try {
		found = await findRunning(sandboxName);
	} catch {
		return null;
	}
	if (!found) {
		return null;
	}


	const { sandbox, session } = found;
	const run = await session.runCommand({ cmd: "bash", args: ["-c", script] });


	return {
		stdout: await run.stdout(),
		stop: async () => {
			await sandbox.stop();
		},
	};


}






export const vercelSandboxes: DevSandboxProvider = {
	endsWithoutHeartbeats: true,
	open,
	running,
	keepAlive,
	setNetworkAccess,
	remove,
	inspectRunning,
};
