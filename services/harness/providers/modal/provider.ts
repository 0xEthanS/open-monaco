// @/services/harness/providers/modal/provider.ts
//
// The dev environment on Modal Sandboxes: the provider every site runs on
// (since 2026-11-26; Vercel Sandbox before that, legacy/dev-environment-vercel/).
// It needs the GitHub App (services/harness/git/github-app.ts): making a
// sandbox needs a token for the site's repository, and without the App that
// fails with a message saying so.
//
// How it differs from Vercel, and what that means here (measured in
// scripts/modal-trial; the numbers are in its result files):
//
//   Keeping a site's files. A Vercel sandbox is stopped and woken; its files
//   stay with it. A Modal sandbox ends, and with the exit-snapshot option
//   Modal saves its filesystem as it does (a stop, the idle limit and the
//   time limit alike). So "wake" is: find the sandbox of that name that
//   ended last, take its exit snapshot, and start a new sandbox from it.
//   A site with none starts from the base image (providers/modal/image.ts)
//   and ensureSetup in steps/setup.ts clones it, as on a first open anywhere.
//
//   The time limit. There is no session to extend. A sandbox ends when
//   nothing has been connected to it or run in it for IDLE_TIMEOUT_MS (an
//   open editor tab holds a hot-reload connection, so it stays up while one
//   is open), or after MAX_LIFETIME_MS whatever happens. keepAlive therefore
//   only reports whether it is running.
//
//   Long-running servers. Started by the sandbox's own main command, the
//   supervisor, because a command started from outside would count as use
//   for ever (providers/modal/supervisor-script.ts). startCommand writes the
//   supervisor a request.
//
//   The preview's address. New for every sandbox, so it changes whenever a
//   site is woken. It is read once when the sandbox is found and kept on
//   the wrapper, because DevSandbox.domain() answers without waiting.
//
//   Reading responses. An open connection to a sandbox's tunnel is what
//   Modal counts as use: a response whose body is never read holds a
//   sandbox up indefinitely. Nothing in this file talks to a tunnel, but
//   everything here that runs a command reads its output to the end.
//
// Settings (.env.local, and the deployment's environment):
//   MODAL_TOKEN_ID, MODAL_TOKEN_SECRET   read by the SDK itself
//   MODAL_APP_NAME                       the Modal app the sandboxes belong to (default "harness-dev-env")
//   SANDBOX_ANTHROPIC_API_KEY            the model key sandboxes use (falls back to ANTHROPIC_API_KEY), as on Vercel
//   GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY   see services/harness/git/github-app.ts
//
// The two keys are copied into Modal's secret store by this file (the
// Anthropic key once per server process, a repository token per site), which
// is where Modal reads them from when it adds them to a request. They are
// never put in a sandbox's environment.

import "server-only";

import path from "node:path";

import {
	AlreadyExistsError,
	type App,
	ExperimentalOutboundPolicy,
	type Image,
	InvalidError,
	ModalClient,
	NotFoundError,
	type Sandbox,
	SnapshotCreationError,
} from "modal";

import { mintRepoToken } from "../../git/github-app";

import { OPENCODE_PORT, PREVIEW_PORT, sandboxNameFor } from "../../config";
import {
	MODAL_IMAGE_BASE,
	MODAL_MAIN_COMMAND,
	MODAL_MAIN_PID_FILE,
	modalImageCommands,
	modalStartRequest,
} from "./image";
import { exitSnapshotVerdict, isEnding, isMissing, openPlan, startCandidates, type StartSource } from "./lifecycle";
import {
	ANTHROPIC_SECRET_KEY,
	GITHUB_SECRET_KEY,
	githubBasic,
	modalHeaderRules,
	type ModalHeaderRule,
	modalSecretNames,
	needsNewGithubToken,
} from "./network";
import { type DevCommand, type DevFile, type DevNetworkAccess, type DevSandbox, type DevSandboxProvider, type DevSandboxStart, type DevSavedCopy, DevSandboxStuckError } from "../types";






// ============================================
// Settings
// ============================================
const APP_NAME = process.env.MODAL_APP_NAME || "harness-dev-env";


// How long a sandbox runs with nothing connected to it and nothing running
// in it before Modal ends it (and saves its files). Vercel's session is 15
// minutes; this is shorter because an open editor does not depend on it.
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
// Modal's own ceiling for one sandbox. An editor left open longer than this
// is ended and saved, and the next open starts it again from there.
const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;


// What is asked for, not a ceiling: a sandbox can use more than this and is
// billed for whichever is larger, the request or what it used. With all
// three servers up a small site used about 1.8 GB (image-results.json).
//
// The processor share is small on purpose. Modal bills the share asked for
// every second the sandbox is up, at its sandbox rate (3x list), and an open
// editor is waiting nearly all the time: a whole core was three quarters of
// the hourly cost. A quarter is kept, and a compile bursts up to cpuLimit
// (2 cores, 4 vCPUs) and is billed for that only while it lasts. Not yet
// measured: whether compiles slow down when Modal's machines are busy.
//
// MODAL_SANDBOX_CPU sets another share without a change here (a number of
// cores, 0.125 to 2); scripts/modal-trial/size-trial.ts uses it to compare.
const CPU_SHARE = Number(process.env.MODAL_SANDBOX_CPU);
const RESOURCES = { cpu: CPU_SHARE >= 0.125 && CPU_SHARE <= 2 ? CPU_SHARE : 0.25, cpuLimit: 2, memoryMiB: 2048 };


// Which of Modal's two runtimes a sandbox runs under: "gvisor" (Modal's
// default) or "vm" (a real Linux kernel in a small virtual machine).
// MODAL_SANDBOX_RUNTIME chooses; unset leaves it to Modal. See the note on
// "one change behind" in scripts/modal-trial/runtime-watch.ts for why this
// is a setting at all.
const RUNTIME: "gvisor" | "vm" | undefined =
	process.env.MODAL_SANDBOX_RUNTIME === "vm" ? "vm"
	: process.env.MODAL_SANDBOX_RUNTIME === "gvisor" ? "gvisor"
	: undefined;


// How long to wait for the files of a sandbox that is still ending. Saving a
// site-sized filesystem took 24 seconds in the trial.
const EXIT_SNAPSHOT_WAIT_MS = 120 * 1000;
// Two opens of one site can race, and an open can arrive while the last
// sandbox of that name is still ending (the name is taken until it has).
const NAME_RETRIES = 30;
const NAME_RETRY_MS = 2000;
const TUNNELS_WAIT_MS = 60 * 1000;


// The recorded copy (checkpoint below): how long taking one may run. On a
// site with its packages installed (450 MB) the first took 2.8 seconds and
// the next 0.7 (scripts/modal-trial/copy-results.json).
const CHECKPOINT_TIMEOUT_MS = 90 * 1000;


// How long one command or one file write in a sandbox may take. Neither had
// a limit, and on 2026-12-03 a write hung for good during an open: the open
// never went on to start the servers, and the stuck write, which Modal
// counts as use, held the sandbox for its whole 24 hours.
//
// A command is ended by Modal itself at COMMAND_TIMEOUT_MS, so nothing of it
// is left running in the sandbox. Ten minutes: the longest ones (a site's
// package install, the build check) run inside a request that is ended at
// five. A write has no limit of Modal's, so only the wait for it ends; what
// it leaves in the sandbox is for the caller to deal with
// (DevSandboxStuckError). The largest files written are uploaded photos.
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const WRITE_TIMEOUT_MS = 60 * 1000;
// The look that tells a running sandbox from one that is ending (findRunning).
const PROBE_TIMEOUT_MS = 30 * 1000;
// How much longer the wait for a command is than the command's own limit.
const WAIT_MARGIN_MS = 30 * 1000;


const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));


// The answer of `work`, or DevSandboxStuckError when it has not come in time.
// The work itself is not ended by this: only the wait for it is.
function within<T>(work: Promise<T>, limitMs: number, what: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new DevSandboxStuckError(what, limitMs)), limitMs);
	});
	// A late failure of the work has nobody left to hear it.
	work.catch(() => undefined);
	return Promise.race([work, late]).finally(() => clearTimeout(timer));
}






// ============================================
// The client, the app and the image: made once per server process
// ============================================
let client: ModalClient | null = null;
let appReady: Promise<App> | null = null;
let imageReady: Promise<Image> | null = null;


function modal(): ModalClient {
	client ??= new ModalClient();
	return client;
}


function app(): Promise<App> {
	appReady ??= modal().apps.fromName(APP_NAME, { createIfMissing: true }).catch((error) => {
		appReady = null;
		throw error;
	});
	return appReady;
}


// Built by Modal the first time (about 20 seconds) and found again after
// that (a fifth of a second), so asking on every open costs little.
function baseImage(): Promise<Image> {
	imageReady ??= app().then((found) => modal().images.fromRegistry(MODAL_IMAGE_BASE).dockerfileCommands(modalImageCommands()).build(found)).catch((error) => {
		imageReady = null;
		throw error;
	});
	return imageReady;
}






// ============================================
// Network: what a sandbox may reach, and the credentials added on the way out
// ============================================
// Write a named secret on Modal, replacing what it held. The SDK has no call
// that makes a named secret (only the dashboard and the command line do), so
// this is the client's own request; 3 is "create, or overwrite".
// Exported for scripts/modal-trial/network-trial.ts.
export async function writeModalSecret(name: string, values: Record<string, string>) {
	await modal().cpClient.secretGetOrCreate({
		deploymentName: name,
		environmentName: modal().profile.environment ?? "",
		objectCreationType: 3,
		envDict: values,
		appId: "",
		requiredKeys: [],
	});
}


// Modal's own object for a set of header rules. The secrets are looked up
// here, each time: a rule holds the secret as it was when it was looked up.
export async function modalOutboundPolicy(rules: ModalHeaderRule[]): Promise<ExperimentalOutboundPolicy> {
	let policy = new ExperimentalOutboundPolicy();
	for (const rule of rules) {
		policy = policy.withHeaderReplacement({
			domain: rule.domain,
			secret: await modal().secrets.fromName(rule.secret),
			headers: rule.headers,
		});
	}
	return policy;
}


// The model key, copied to Modal once per server process.
let anthropicReady: Promise<void> | null = null;

function ensureAnthropicSecret(sandboxName: string): Promise<void> {
	anthropicReady ??= (async () => {
		const key = process.env.SANDBOX_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || "";
		if (!key) {
			throw new Error("No model key is set for sandboxes (SANDBOX_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY).");
		}
		await writeModalSecret(modalSecretNames(sandboxName).anthropic, { [ANTHROPIC_SECRET_KEY]: key });
	})().catch((error) => {
		anthropicReady = null;
		throw error;
	});
	return anthropicReady;
}


// The repository token each site's sandbox has now, as far as this server
// process knows. Another process may have replaced it since; the worst that
// does is one token made sooner than it had to be.
const githubTokens = new Map<string, { expiresAt: number; write: boolean }>();


// Make sure the site's GitHub secret holds a token of the kind wanted, with
// time left on it. Returns whether it was replaced (a running sandbox then
// has to be given its rules again to pick the new one up).
async function ensureGithubSecret(repoName: string, sandboxName: string, write: boolean): Promise<boolean> {
	if (!needsNewGithubToken(githubTokens.get(repoName), { write })) {
		return false;
	}
	const made = await mintRepoToken({ repoName, write });
	await writeModalSecret(modalSecretNames(sandboxName).github, { [GITHUB_SECRET_KEY]: githubBasic(made.token) });
	githubTokens.set(repoName, { expiresAt: made.expiresAt, write });
	return true;
}


// Give a running sandbox its header rules again, which is how a replaced
// secret reaches it: a rule goes on using the value its secret had when the
// rule was given (network-results.json). There is no list of hosts to apply:
// see the note at the top of network.ts.
async function applyRules(raw: Sandbox, sandboxName: string) {
	await raw.experimentalUpdateOutboundPolicy(await modalOutboundPolicy(modalHeaderRules(sandboxName)));
}






// ============================================
// One sandbox
// ============================================
class ModalDevSandbox implements DevSandbox {


	// raw is the SDK's own object; addresses are its public addresses by
	// port, read when it was found. Only this file reads either.
	// start says what this sandbox was started from ("running" when it was
	// found already up); see DevSandboxStart in providers/types.ts.
	constructor(readonly name: string, readonly raw: Sandbox, private readonly addresses: Map<number, string>, readonly start: DevSandboxStart) {}


	async runCommand({ cmd, args = [], cwd, env }: DevCommand) {
		const [stdout, stderr, exitCode] = await within((async () => {
			const run = await this.raw.exec([cmd, ...args], { workdir: cwd, env, stdout: "pipe", stderr: "pipe", timeoutMs: COMMAND_TIMEOUT_MS });
			// Both read to the end, together with the wait: a command that fills
			// one while the other is being read would otherwise stall.
			return Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]);
		})(), COMMAND_TIMEOUT_MS + WAIT_MARGIN_MS, `command: ${cmd}`);
		return {
			exitCode,
			stdout: async () => stdout,
			stderr: async () => stderr,
		};
	}


	// The supervisor starts it, as its own child (see the note at the top).
	async startCommand(command: DevCommand) {
		await this.writeFiles([modalStartRequest(command)]);
	}


	// Folders are made first: Vercel's writeFiles makes them, and the shared
	// code counts on that (runHelper writes into a folder that does not exist yet).
	async writeFiles(files: DevFile[]) {
		if (files.length === 0) {
			return;
		}
		// Nothing asks Modal for a private file (it gives no hostApp, so no
		// tool server config is written here); refused rather than written
		// readable by all.
		if (files.some((file) => file.private)) {
			throw new Error("Private files are not written on Modal.");
		}
		const folders = [...new Set(files.map((file) => path.posix.dirname(file.path)))];
		const made = await this.runCommand({ cmd: "mkdir", args: ["-p", ...folders] });
		if (made.exitCode !== 0) {
			throw new Error(`Could not make the folder for a file: ${await made.stderr()}`.slice(0, 500));
		}
		await Promise.all(files.map((file) => within(
			typeof file.content === "string"
				? this.raw.filesystem.writeText(file.content, file.path)
				: this.raw.filesystem.writeBytes(file.content, file.path),
			WRITE_TIMEOUT_MS,
			`writing ${file.path}`
		)));
	}


	// A Modal sandbox has no way to the app on the host: its runs get no
	// tool servers (runAgent's toolServers are left out, with a note).
	async hostApp() {
		return null;
	}


	domain(port: number) {
		const address = this.addresses.get(port);
		if (!address) {
			throw new Error(`Port ${port} of this sandbox has no public address.`);
		}
		return address;
	}


	// Ends it; Modal saves its files as it goes (the exit snapshot). Not
	// waited for: saving a site takes tens of seconds, and nothing that
	// calls this needs it finished. An open that arrives meanwhile waits.
	async stop() {
		await this.raw.terminate();
	}


}


async function wrap(name: string, raw: Sandbox, start: DevSandboxStart): Promise<ModalDevSandbox> {
	const tunnels = await raw.tunnels(TUNNELS_WAIT_MS);
	const addresses = new Map<number, string>();
	for (const port of [PREVIEW_PORT, OPENCODE_PORT]) {
		const tunnel = tunnels[port];
		if (tunnel) {
			addresses.set(port, tunnel.url.replace(/\/+$/, ""));
		}
	}
	return new ModalDevSandbox(name, raw, addresses, start);
}






// ============================================
// Finding a site's sandbox
// ============================================
// The one that is running now, or null.
//
// Modal goes on answering with a sandbox, and reporting it as not finished,
// for as long as it is still ending: after a stop that is the whole time its
// files are being saved (tens of seconds for a site). A sandbox in that
// state refuses every command ("Modal Sandbox is shutting down"), so an open
// that took it for running failed at its first command (found by
// scripts/modal-trial/provider-trial.ts). The only way to tell is to run
// something, so one empty command is run: about a tenth of a second.
async function findRunning(name: string): Promise<Sandbox | null> {


	let raw: Sandbox;
	try {
		raw = await modal().sandboxes.fromName(APP_NAME, name);
	} catch (error) {
		if (isMissing(error, NotFoundError)) {
			return null;
		}
		throw error;
	}


	if ((await raw.poll()) !== null) {
		return null;
	}


	try {
		const run = await raw.exec(["true"], { stdout: "ignore", stderr: "ignore", timeoutMs: PROBE_TIMEOUT_MS });
		await run.wait();
	} catch (error) {
		if (isEnding(error)) {
			return null;
		}
		throw error;
	}


	return raw;


}


// The sandbox of that name that ended last, or null when there has never
// been one.
async function findLast(name: string): Promise<Sandbox | null> {
	try {
		return await modal().sandboxes.fromName(APP_NAME, name, { includeTerminated: true });
	} catch (error) {
		if (isMissing(error, NotFoundError)) {
			return null;
		}
		throw error;
	}
}


// What a new sandbox for the site can be started from, best first: the files
// its last one left, then the copy the dev environment recorded itself, then
// the base image (startCandidates in lifecycle.ts). Only a definite "there
// is nothing to restore" moves down that list. Anything else (a network
// error, a snapshot that is not ready in time) throws, because starting
// fresh would silently throw away the site's unpublished work.
type StartCandidate = { source: StartSource; image: () => Promise<Image> };

async function startingImages(name: string, saved: DevSavedCopy): Promise<StartCandidate[]> {


	const last = await findLast(name);


	let snapshot: Image | null = null;
	if (last) {
		try {
			snapshot = await last.experimentalGetExitSnapshot({ timeoutMs: EXIT_SNAPSHOT_WAIT_MS });
		} catch (error) {
			if (exitSnapshotVerdict(error, { InvalidError, SnapshotCreationError, NotFoundError }) !== "none") {
				throw error;
			}
			console.log("---------- Modal Dev Env: the last sandbox saved nothing to restore (sandbox, reason): ", name, String(error).slice(0, 300));
		}
	}


	const checkpointId = saved.checkpointImageId || null;
	const sources = startCandidates({
		hadSandbox: last !== null,
		exitSnapshot: snapshot !== null,
		hasCheckpoint: checkpointId !== null,
		expectFresh: saved.expectFresh === true,
	});


	return sources.map((source): StartCandidate => ({
		source,
		image: source === "restored" && snapshot ? async () => snapshot
			: source === "checkpoint" && checkpointId ? () => modal().images.fromId(checkpointId)
			: baseImage,
	}));


}


async function create(name: string, repoName: string, image: Image): Promise<Sandbox> {


	// Both secrets have to exist before a rule can name them. A new sandbox
	// always starts with a token that can only read.
	await ensureAnthropicSecret(name);
	githubTokens.delete(repoName);
	await ensureGithubSecret(repoName, name, false);


	return modal().sandboxes.create(await app(), image, {
		name,
		command: MODAL_MAIN_COMMAND,
		encryptedPorts: [PREVIEW_PORT, OPENCODE_PORT],
		timeoutMs: MAX_LIFETIME_MS,
		idleTimeoutMs: IDLE_TIMEOUT_MS,
		...(RUNTIME ? { runtime: RUNTIME } : {}),
		// The credentials, added outside the sandbox. No list of allowed
		// hosts goes with them: Modal does not take both (network.ts).
		experimentalOutboundPolicy: await modalOutboundPolicy(modalHeaderRules(name)),
		...RESOURCES,
		// Its files are saved whenever it ends, however it ends.
		experimentalOptions: { enable_exit_snapshot: true },
		tags: { app: "harness-ui", repo: repoName.slice(0, 60) },
	});


}






// ============================================
// 1. Get or create the sandbox
// ============================================
async function open(repoName: string, saved: DevSavedCopy = {}): Promise<DevSandbox> {


	const name = sandboxNameFor(repoName);


	for (let attempt = 0; attempt < NAME_RETRIES; attempt++) {


		const running = await findRunning(name);
		if (running) {
			// A token lasts an hour and a sandbox up to a day: renew it here
			// when it is getting old, so a fetch on this open still works.
			// Never while this process knows a Publish has it set to write.
			if (!githubTokens.get(repoName)?.write && (await ensureGithubSecret(repoName, name, false))) {
				await applyRules(running, name);
			}
			return wrap(name, running, "running");
		}


		const candidates = await startingImages(name, saved);


		let made: { raw: Sandbox; source: StartSource } | null = null;
		let nameTaken = false;
		for (const candidate of candidates) {
			const fromSavedFiles = candidate.source === "restored" || candidate.source === "checkpoint";
			try {
				made = { raw: await create(name, repoName, await candidate.image()), source: candidate.source };
				break;
			} catch (error) {
				const plan = openPlan(error, { AlreadyExistsError, NotFoundError }, fromSavedFiles);
				if (plan === "retry") {
					// Another open made it first, or the last one is still ending.
					nameTaken = true;
					break;
				}
				if (plan === "fresh") {
					// These saved files are gone (removed by a rebuild, or
					// expired): go on to the next thing to start from.
					console.log("---------- Modal Dev Env: saved files not found, trying the next source (sandbox, was): ", name, candidate.source);
					continue;
				}
				throw error;
			}
		}


		if (nameTaken || !made) {
			await sleep(NAME_RETRY_MS);
			continue;
		}


		console.log("---------- Modal Dev Env Started (sandbox, from): ", name, made.source);
		return wrap(name, made.raw, made.source);


	}


	throw new Error(`The dev environment for ${repoName} could not be started: its name stayed taken.`);


}


async function running(repoName: string): Promise<DevSandbox | null> {
	const name = sandboxNameFor(repoName);
	const raw = await findRunning(name);
	return raw ? wrap(name, raw, "running") : null;
}


// Nothing to extend on Modal (see the note at the top): the answer is only
// whether the sandbox is running, which is what the editor's heartbeat uses
// to show its "Restart sandbox" screen.
async function keepAlive(repoName: string) {
	return { running: (await findRunning(sandboxNameFor(repoName))) !== null };
}


// Called on every open, and around a Publish with allowPush: the site's
// GitHub token is made the kind asked for (one that can write only between a
// Publish's two calls) and the sandbox is given its rules again.
async function setNetworkAccess(sandbox: DevSandbox, { repoName, allowPush = false }: DevNetworkAccess): Promise<void> {
	if (!(sandbox instanceof ModalDevSandbox)) {
		throw new Error("This sandbox was not made by the Modal provider.");
	}
	await ensureAnthropicSecret(sandbox.name);
	await ensureGithubSecret(repoName, sandbox.name, allowPush);
	await applyRules(sandbox.raw, sandbox.name);
}






// ============================================
// The recorded copy: a snapshot the dev environment asks for itself
// ============================================
// The files a sandbox saves as it ends are the first copy of a site's
// unpublished work, and that save is an experimental feature of Modal's.
// This is the second: an ordinary filesystem snapshot of the running
// sandbox, whose image id the caller keeps (the SiteCheckpoint table) and
// hands back to open, which starts from it when the first copy is not there.
async function checkpoint(sandbox: DevSandbox): Promise<{ imageId: string }> {
	if (!(sandbox instanceof ModalDevSandbox)) {
		throw new Error("This sandbox was not made by the Modal provider.");
	}
	// Kept until it is replaced (ttlMs: null), not for Modal's usual 30
	// days: a site nobody opens for longer than that must still have it.
	const image = await sandbox.raw.snapshotFilesystem({ timeoutMs: CHECKPOINT_TIMEOUT_MS, ttlMs: null });
	return { imageId: image.imageId };
}


// Delete a recorded copy that a newer one has replaced. Safe while a sandbox
// that was started from it is running: that sandbox went on working, saved
// its files as it ended and could be copied again (copy-results.json).
// One that is already gone is not an error.
async function deleteCheckpoint(imageId: string): Promise<void> {
	try {
		await modal().images.delete(imageId);
	} catch (error) {
		if (!isMissing(error, NotFoundError)) {
			throw error;
		}
	}
}






// ============================================
// Rebuild: throw the sandbox away
// ============================================
// End the one that is running, then delete what it (or the last one) saved,
// so the next open has nothing to restore and starts from the base image.
async function remove(repoName: string, saved: DevSavedCopy = {}) {


	const name = sandboxNameFor(repoName);


	const live = await findRunning(name);
	if (live) {
		await live.terminate({ wait: true });
	}


	// The recorded copy goes too, or the next open would start from it.
	// The caller forgets its id whether or not this works: an image that is
	// left behind only costs storage.
	if (saved.checkpointImageId) {
		await modal().images.delete(saved.checkpointImageId).catch((error) => {
			console.log("---------- Modal Dev Env: the recorded copy was not deleted (sandbox, reason): ", name, String(error).slice(0, 300));
		});
	}


	const last = await findLast(name);
	if (!last) {
		return { existed: false };
	}


	try {
		const snapshot = await last.experimentalGetExitSnapshot({ timeoutMs: EXIT_SNAPSHOT_WAIT_MS });
		await modal().images.delete(snapshot.imageId);
	} catch (error) {
		// Nothing was saved: nothing to delete. Anything else must be known
		// about, or the next open would bring the old files back.
		if (exitSnapshotVerdict(error, { InvalidError, SnapshotCreationError, NotFoundError }) !== "none") {
			throw error;
		}
	}


	return { existed: true };


}






// ============================================
// A look at a running sandbox that can never wake it
// ============================================
// Nothing here can start a sandbox: a command can only be run in one that
// was found running.
async function inspectRunning(sandboxName: string, script: string) {


	const raw = await findRunning(sandboxName).catch(() => null);
	if (!raw) {
		return null;
	}


	const run = await raw.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe", timeoutMs: COMMAND_TIMEOUT_MS });
	const [stdout] = await Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]);


	return {
		stdout,
		stop: async () => {
			await raw.terminate();
		},
	};


}






export const modalSandboxes: DevSandboxProvider = {
	endsWithoutHeartbeats: false,
	mainPidFile: MODAL_MAIN_PID_FILE,
	open,
	running,
	keepAlive,
	setNetworkAccess,
	checkpoint,
	deleteCheckpoint,
	remove,
	inspectRunning,
};
