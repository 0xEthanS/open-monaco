// @/services/harness/providers/docker-sandboxes/core.ts
//
// The dev environment on Docker Sandboxes: each site's sandbox is a small VM
// on this machine, driven with Docker's `sbx` CLI. All the provider's logic
// is here, in makeDockerSandboxes; provider.ts is the thin "server-only"
// wrapper that hands it the real runner (run.ts) and the settings
// (settings.ts). Kept apart so the unit tests can run this under plain node
// with a fake runner (tests/unit/docker-sandboxes-provider.test.ts).
//
// Why Docker Sandboxes: the Anthropic key is stored on this machine by the
// person, once, with `sbx secret set anthropic`, and a proxy on the host adds
// it to requests leaving the sandbox (network.ts). Nothing in this provider
// reads, takes, logs or passes a model key; it never runs `sbx secret`.
//
// How it differs from Modal, and what that means here:
//
//   Keeping a site's files. A sandbox is stopped and started again, not
//   ended and replaced: its own disk stays until `sbx rm`. Its workspace
//   folder is on this machine (<DOCKER_SANDBOX_WORKSPACES>/<name>) and
//   outlives even that. So there is nothing to save as it stops, and the
//   recorded copy (checkpoint) has nothing to do.
//
//   Staying up. Docker's docs say a local sandbox stops shortly after its
//   last command ends unless an `sbx exec` is still attached, and exec has
//   no detached mode. So one long `sbx exec NAME -- sleep infinity` is held
//   per sandbox (keepUp below).
//
//   The time limit. Nothing ends a sandbox by itself, so a timer on the host
//   stops one nothing has used for DOCKER_SANDBOX_IDLE_MS (the idle timer).
//
//   Addresses. The preview and opencode ports are published to loopback on
//   this machine when the sandbox is made, on host ports chosen from the
//   sandbox's name (hostPortsFor), so domain() is http://localhost:PORT.
//
//   The network. Deny by default for the whole machine (the person runs
//   `sbx policy init deny-all` once; this code never changes the machine's
//   policy) and each sandbox is allowed its own two hosts (network.ts).

import { createHash } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import path from "node:path";

import { APP_DIR, OPENCODE_PORT, PREVIEW_PORT } from "../../config";
import { type DevCommand, type DevFile, type DevNetworkAccess, type DevSandbox, type DevSandboxProvider, type DevSandboxStart, type DevSavedCopy } from "../types";
import { identifySbx, isUsableSbx, SBX_MIN_VERSION, type SbxIdentity } from "./identify";
import { ANTHROPIC_KEY_ENV, ANTHROPIC_KEY_PLACEHOLDER, sandboxAllowedHosts } from "./network";
import type { SbxRunner, SbxStarted } from "./run";
import type { DockerSandboxSettings } from "./settings";
import {
	assertSandboxName,
	assertWorkspacePath,
	createArgs,
	execArgs,
	findSandbox,
	listArgs,
	parseListJson,
	policyAllowHostArgs,
	policyListDefaultAllowsArgs,
	removeArgs,
	type SbxListedSandbox,
	sandboxNameFor,
	stopArgs,
} from "./sbx";






// ============================================
// Time limits
// ============================================
// One command in a sandbox: ten minutes, the same as Modal's provider
// (COMMAND_TIMEOUT_MS in providers/modal/provider.ts, not imported because
// that file is Modal's). The longest are a site's package install and the
// build check.
export const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
// One file write that has to go through a command (writeOutside), as Modal's.
const WRITE_TIMEOUT_MS = 60 * 1000;
// Making a sandbox can pull its image the first time.
const CREATE_TIMEOUT_MS = 10 * 60 * 1000;
// ls, stop, rm, policy: quick calls to the local daemon.
const SBX_CALL_TIMEOUT_MS = 60 * 1000;
// --help and version.
const IDENTIFY_TIMEOUT_MS = 30 * 1000;


// The sandbox ports the dev environment reaches from the app (the flows call
// domain() with these), published at creation.
export const PUBLISHED_SANDBOX_PORTS = [PREVIEW_PORT, OPENCODE_PORT];


// The host ports they are published on: a private range, picked from the
// sandbox's name so each site keeps its own and two sites rarely collide.
// A collision makes the second site's create fail ("port in use").
export const HOST_PORT_FROM = 41000;
export const HOST_PORT_TO = 48999;


// Base64 text sent per command when a file is written through one. Under
// Linux's limit for one argument (128 KiB), a multiple of 4.
const WRITE_CHUNK_CHARS = 96 * 1024;






// ============================================
// Pure helpers (exported for the tests)
// ============================================
// sandbox port -> host port, the same answer for the same name every time.
export function hostPortsFor(name: string, sandboxPorts: number[] = PUBLISHED_SANDBOX_PORTS): Map<number, number> {
	const size = HOST_PORT_TO - HOST_PORT_FROM + 1;
	const used = new Set<number>();
	const ports = new Map<number, number>();
	sandboxPorts.forEach((sandboxPort, index) => {
		let offset = createHash("sha256").update(`${name}:${index}`).digest().readUInt32BE(0) % size;
		while (used.has(offset)) {
			offset = (offset + 1) % size;
		}
		used.add(offset);
		ports.set(sandboxPort, HOST_PORT_FROM + offset);
	});
	return ports;
}


// Whether `sbx ls --json` says the sandbox is running.
// UNCONFIRMED: no status field is documented for `sbx ls --json`. Read
// defensively: a "status" or "state" string equal to "running" (any case).
// Anything else, including no such field, is "cannot tell", which callers
// treat as not running.
export function listedAsRunning(entry: SbxListedSandbox | undefined): boolean {
	if (!entry) {
		return false;
	}
	for (const key of ["status", "state"]) {
		const value = entry.raw[key];
		if (typeof value === "string" && value.trim().toLowerCase() === "running") {
			return true;
		}
	}
	return false;
}


// What the machine's policy looks like, from policyListDefaultAllowsArgs's
// output: no rule the policy itself allows is what deny-all should leave.
// UNCONFIRMED: see that builder in sbx.ts.
export function judgeMachinePolicy(stdout: string): "deny-all" | "not-deny-all" | "unknown" {
	let data: unknown;
	try {
		data = JSON.parse(stdout);
	} catch {
		return "unknown";
	}
	if (!Array.isArray(data)) {
		return "unknown";
	}
	return data.length === 0 ? "deny-all" : "not-deny-all";
}


// The one message for an sbx that cannot be used, naming SBX_PATH.
export function unusableSbxMessage(sbxPath: string, identity: SbxIdentity, sample: string): string {
	if (identity.kind === "vercel") {
		return `SBX_PATH is "${sbxPath}", which is Vercel's sandbox CLI${identity.version ? ` (version ${identity.version})` : ""}, not Docker's sbx. Set SBX_PATH to the full path of Docker Sandboxes' sbx (${SBX_MIN_VERSION} or later).`;
	}
	if (identity.kind === "docker") {
		return `SBX_PATH is "${sbxPath}", which is Docker's sbx, version ${identity.version ?? "unknown"}; ${SBX_MIN_VERSION} or later is needed. Update Docker Sandboxes, or point SBX_PATH at a newer sbx.`;
	}
	const first = sample.trim().split("\n")[0]?.slice(0, 120) || "(no output)";
	return `SBX_PATH is "${sbxPath}", and it does not look like Docker Sandboxes' sbx (its --help begins: ${JSON.stringify(first)}). Set SBX_PATH to the full path of Docker's sbx (${SBX_MIN_VERSION} or later).`;
}


// Refuse a model key on its way into a sandbox's environment. The key lives
// only on the host (`sbx secret set anthropic`); the sandbox has the
// placeholder. The value is never put in the message.
function refuseModelKey(env: Record<string, string> | undefined) {
	for (const [key, value] of Object.entries(env ?? {})) {
		if ((key === ANTHROPIC_KEY_ENV || key === "ANTHROPIC_AUTH_TOKEN") && value !== ANTHROPIC_KEY_PLACEHOLDER) {
			throw new Error(`${key} may not be passed into a Docker sandbox: the key stays on the host (sbx secret set anthropic).`);
		}
	}
}


function isInside(child: string, parent: string): boolean {
	return child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);
}


function cut(text: string) {
	return text.trim().slice(0, 500);
}






export type DockerSandboxesFs = Pick<typeof nodeFs, "mkdir" | "writeFile" | "realpath" | "lstat" | "stat" | "rm" | "readdir">;


// What one server process holds per sandbox name (see "What this server
// process holds" in makeDockerSandboxes).
export type DockerSandboxesProcessState = {
	keepUps: Map<string, SbxStarted>;
	children: Map<string, Set<SbxStarted>>;
	lastUsed: Map<string, number>;
	inFlight: Map<string, number>;
	idleTimers: Map<string, ReturnType<typeof setTimeout>>;
	allowed: Map<string, Set<string>>;
};


export function newDockerSandboxesProcessState(): DockerSandboxesProcessState {
	return { keepUps: new Map(), children: new Map(), lastUsed: new Map(), inFlight: new Map(), idleTimers: new Map(), allowed: new Map() };
}




// processState: the app passes ONE for the whole process (provider.ts keeps
// it on globalThis); missing, this provider keeps its own, as each test's does.
export function makeDockerSandboxes(runner: SbxRunner, settings: DockerSandboxSettings, fs: DockerSandboxesFs = nodeFs, processState?: DockerSandboxesProcessState): DevSandboxProvider {






	// ============================================
	// What this server process holds, per sandbox name
	// ============================================
	//   keepUps:   the long `sbx exec … sleep infinity` holding each sandbox
	//              up. Lost, a second provider would start a second one, and
	//              a stop would end only its own, leaving the first holding
	//              the sandbox up.
	//   children:  commands started with startCommand (the dev server,
	//              opencode), ended by stop. They are child processes of this
	//              server process, so only it can end them; lost, a stop
	//              would leave them running until sbx's own stop.
	//   lastUsed / idleTimers: the idle timer.
	//   inFlight:  commands being waited for now. An agent run is one long
	//              command: while any is going the sandbox is in use, however
	//              long ago it started.
	//   allowed:   the hosts already allowed for each sandbox by this process
	//              (lost, they are only asked for again).
	// Kept per process, not here: the app passes ONE DockerSandboxesProcessState
	// for the whole process (provider.ts keeps it on globalThis). `next dev`
	// loads this module again after an edit, which makes a second provider;
	// with its own maps, the first one's idle timer would still be running,
	// know nothing of the second one's commands, and stop a sandbox in the
	// middle of a run. (The checks made once, ensureSbx and the machine policy
	// check, stay per provider: asking again after a reload costs one call.)
	const { keepUps, children, lastUsed, inFlight, idleTimers, allowed } = processState ?? newDockerSandboxesProcessState();






	// ============================================
	// Calling sbx
	// ============================================
	let identified: Promise<void> | null = null;


	// Before anything else runs: is SBX_PATH Docker's sbx, new enough? A
	// success is kept for the process; a failure is asked again next time.
	function ensureSbx(): Promise<void> {
		identified ??= (async () => {
			const help = await runner.run(["--help"], { timeoutMs: IDENTIFY_TIMEOUT_MS }).catch((error: unknown) => {
				throw new Error(`SBX_PATH is "${settings.sbxPath}", and it could not be run (${error instanceof Error ? error.message : String(error)}). Set SBX_PATH to the full path of Docker Sandboxes' sbx.`);
			});
			const helpText = `${help.stdout}\n${help.stderr}`;
			let identity = identifySbx(helpText);
			let text = helpText;
			// Vercel's is known from its help alone: nothing more is run against it.
			if (identity.kind !== "vercel" && !isUsableSbx(identity)) {
				const version = await runner.run(["version"], { timeoutMs: IDENTIFY_TIMEOUT_MS }).catch(() => null);
				if (version) {
					text = `${version.stdout}\n${version.stderr}\n${helpText}`;
					identity = identifySbx(text);
				}
			}
			if (!isUsableSbx(identity)) {
				throw new Error(unusableSbxMessage(settings.sbxPath, identity, helpText));
			}
		})().catch((error) => {
			identified = null;
			throw error;
		});
		return identified;
	}


	// A quick call that must succeed.
	async function sbx(args: string[], what: string, timeoutMs = SBX_CALL_TIMEOUT_MS) {
		const result = await runner.run(args, { timeoutMs });
		if (result.exitCode !== 0) {
			throw new Error(`sbx could not ${what} (exit ${result.exitCode}): ${cut(result.stderr || result.stdout)}`);
		}
		return result;
	}


	async function listed(name: string): Promise<SbxListedSandbox | undefined> {
		const result = await sbx(listArgs(), "list its sandboxes");
		return findSandbox(parseListJson(result.stdout), name);
	}


	function workspaceFor(name: string): string {
		return assertWorkspacePath(path.join(settings.workspacesRoot, name));
	}


	// The site's working copy. The shared steps keep it at APP_DIR inside the
	// sandbox; this folder on the host is mounted there, so the work is on
	// this machine and outlives the sandbox (`sbx rm` takes the sandbox's own
	// disk with it). The harness's own notes (TOOLS_DIR: locks, sessions) stay
	// on the sandbox's disk: losing them loses no work.
	function appFolderFor(name: string): string {
		return assertWorkspacePath(path.join(workspaceFor(name), "app"));
	}


	async function hasFiles(folder: string): Promise<boolean> {
		return fs.readdir(folder).then((entries) => entries.length > 0, () => false);
	}


	async function exists(folder: string): Promise<boolean> {
		try {
			return (await fs.stat(folder)).isDirectory();
		} catch {
			return false;
		}
	}






	// ============================================
	// Keeping it up
	// ============================================
	// UNCONFIRMED: Docker's port-publish page says a local sandbox stops
	// shortly after a command exits unless it was started detached or an
	// `sbx exec` is still attached, and `sbx exec` has no detached mode. So
	// one `sbx exec NAME -- sleep infinity` is held per sandbox for as long as
	// it should stay up; when it ends (the sandbox was stopped, sbx died) it
	// is forgotten, and the next open starts another. Check with `sbx ls`
	// a minute after an open that the sandbox is still running. The
	// alternative to try if this does not hold it up: `sbx run -d`
	// (--detach since 0.48.0) instead of create + this.
	function keepUp(name: string) {
		if (keepUps.has(name)) {
			return;
		}
		const held = runner.start(execArgs({ name, command: "sleep", args: ["infinity"] }));
		keepUps.set(name, held);
		held.exited.then((code) => {
			if (keepUps.get(name) === held) {
				keepUps.delete(name);
				console.log("---------- Docker Dev Env: the keep-up exec ended (sandbox, exit): ", name, code);
			}
		});
	}


	async function isRunning(name: string): Promise<{ entry: SbxListedSandbox | undefined; running: boolean }> {
		const entry = await listed(name);
		return { entry, running: entry !== undefined && (keepUps.has(name) || listedAsRunning(entry)) };
	}






	// ============================================
	// The idle timer
	// ============================================
	// Every command, file write and heartbeat marks the sandbox used. A timer
	// on the host stops it once nothing has for settings.idleMs. unref(): it
	// never keeps the server process alive by itself.
	function touch(name: string) {
		lastUsed.set(name, Date.now());
		if (!idleTimers.has(name)) {
			schedule(name, settings.idleMs);
		}
	}


	function schedule(name: string, delayMs: number) {
		const timer = setTimeout(() => {
			idleTimers.delete(name);
			const unusedFor = (inFlight.get(name) ?? 0) > 0 ? 0 : Date.now() - (lastUsed.get(name) ?? 0);
			if (unusedFor < settings.idleMs) {
				schedule(name, settings.idleMs - unusedFor);
				return;
			}
			console.log("---------- Docker Dev Env Stopped (idle, sandbox): ", name);
			stopSandbox(name).catch((error) => {
				console.log("---------- Docker Dev Env: an idle sandbox did not stop (sandbox, reason): ", name, String(error).slice(0, 300));
			});
		}, delayMs);
		timer.unref?.();
		idleTimers.set(name, timer);
	}


	function forgetIdle(name: string) {
		const timer = idleTimers.get(name);
		if (timer) {
			clearTimeout(timer);
		}
		idleTimers.delete(name);
		lastUsed.delete(name);
	}






	// ============================================
	// Stopping
	// ============================================
	// The commands this process started in it, then the keep-up, then sbx's
	// own stop (its disk stays; see the note at the top).
	async function endChildren(name: string) {
		const started = [...(children.get(name) ?? [])];
		children.delete(name);
		const held = keepUps.get(name);
		keepUps.delete(name);
		await Promise.all([...started, ...(held ? [held] : [])].map((child) => child.stop().catch(() => undefined)));
	}


	async function stopSandbox(name: string) {
		forgetIdle(name);
		await endChildren(name);
		await sbx(stopArgs(name), `stop ${name}`);
	}






	// ============================================
	// The network
	// ============================================
	// Each sandbox is allowed exactly the hosts in network.ts: the Anthropic
	// API (the key is added outside, by sbx's proxy) and the app's compiler on
	// this machine (localhost:<DOCKER_SANDBOX_HOST_PORT>). Each rule is scoped
	// to the one sandbox (--sandbox).
	//
	// Remembered per process, so an open and the setNetworkAccess right after
	// it do not ask twice. UNCONFIRMED: whether sbx refuses an allow that
	// already exists; an answer saying "already" is taken as done.
	async function allowHosts(name: string) {
		const done = allowed.get(name) ?? new Set<string>();
		allowed.set(name, done);
		for (const host of sandboxAllowedHosts(settings.hostPort)) {
			if (done.has(host)) {
				continue;
			}
			const result = await runner.run(policyAllowHostArgs(name, host), { timeoutMs: SBX_CALL_TIMEOUT_MS });
			if (result.exitCode !== 0 && !/already/i.test(`${result.stderr}\n${result.stdout}`)) {
				throw new Error(`sbx could not allow ${host} for ${name} (exit ${result.exitCode}): ${cut(result.stderr || result.stdout)}`);
			}
			done.add(host);
		}
	}


	// The machine's own policy is the person's to set, once, by hand: the
	// README's setup says to run `sbx policy init deny-all`. It is global (every
	// sandbox on the machine, theirs included), so this code never runs it.
	// It only looks, read-only, once per process, and warns when the policy
	// does not look like deny-all or cannot be read. Never throws.
	let policyChecked = false;

	async function checkMachinePolicy() {
		if (policyChecked) {
			return;
		}
		policyChecked = true;
		const advice = "Run `sbx policy init deny-all` once on this machine (see services/harness/README.md): without it a sandbox can reach more than its own allow-list.";
		try {
			const result = await runner.run(policyListDefaultAllowsArgs(), { timeoutMs: SBX_CALL_TIMEOUT_MS });
			const verdict = result.exitCode === 0 ? judgeMachinePolicy(result.stdout) : "unknown";
			if (verdict === "not-deny-all") {
				console.warn(`Docker Sandboxes: this machine's sbx network policy allows hosts by default. ${advice}`);
			} else if (verdict === "unknown") {
				console.warn(`Docker Sandboxes: could not tell whether this machine's sbx network policy is deny-all. ${advice}`);
			}
		} catch (error) {
			console.warn(`Docker Sandboxes: could not read this machine's sbx network policy (${String(error).slice(0, 200)}). ${advice}`);
		}
	}






	////////////////////////////////////////////////////////////////////////////
	// One sandbox
	////////////////////////////////////////////////////////////////////////////
	class DockerDevSandbox implements DevSandbox {


		// workspace: its folder on this machine, mounted at the same path inside.
		// ports: sandbox port -> host port, published when it was made.
		constructor(readonly name: string, readonly start: DevSandboxStart, readonly workspace: string, private readonly ports: Map<number, number>) {}


		async exec({ cmd, args = [], cwd, env }: DevCommand, timeoutMs: number) {
			refuseModelKey(env);
			touch(this.name);
			inFlight.set(this.name, (inFlight.get(this.name) ?? 0) + 1);
			try {
				return await runner.run(execArgs({ name: this.name, command: cmd, args, cwd, env }), { timeoutMs });
			} finally {
				inFlight.set(this.name, Math.max(0, (inFlight.get(this.name) ?? 1) - 1));
				touch(this.name);
			}
		}


		async runCommand(command: DevCommand) {
			const { exitCode, stdout, stderr } = await this.exec(command, COMMAND_TIMEOUT_MS);
			return {
				exitCode,
				stdout: async () => stdout,
				stderr: async () => stderr,
			};
		}


		// Held by this process until it ends or the sandbox is stopped.
		async startCommand({ cmd, args = [], cwd, env }: DevCommand) {
			refuseModelKey(env);
			touch(this.name);
			const started = runner.start(execArgs({ name: this.name, command: cmd, args, cwd, env }));
			const set = children.get(this.name) ?? new Set<SbxStarted>();
			set.add(started);
			children.set(this.name, set);
			started.exited.then(() => {
				children.get(this.name)?.delete(started);
			});
		}


		// A file inside the workspace is written here, on the host: the
		// workspace is mounted at the same absolute path inside the sandbox.
		// UNCONFIRMED: that `sbx create … claude /abs/path` mounts it at that
		// same path (the docs' examples suggest so). Check with
		// `sbx exec NAME -- ls /abs/path`.
		//
		// Anything else (the harness's own folders, config.ts's APP_DIR and
		// TOOLS_DIR, are not in the workspace) is written by a command in the
		// sandbox, writeOutside. Chosen over refusing because the shared steps
		// write there on every open; it is safe because the content and the path
		// go in as separate arguments to a fixed `sh` script, never as script
		// text.
		async writeFiles(files: DevFile[]) {
			touch(this.name);
			for (const file of files) {
				if (typeof file.path !== "string" || !file.path.startsWith("/")) {
					throw new Error(`A file written to a sandbox needs an absolute path: ${JSON.stringify(file.path)}`);
				}
				if (file.path.split("/").includes("..")) {
					throw new Error(`A file path may not contain "..": ${JSON.stringify(file.path)}`);
				}
				// Nothing asks this provider for a private file (it gives no
				// hostApp, so no tool server config is written here), and
				// writeOutside would put its content in arguments: refused.
				if (file.private) {
					throw new Error(`Private files are not written on Docker Sandboxes: ${JSON.stringify(file.path)}`);
				}
				const target = path.resolve(file.path);
				if (isInside(target, APP_DIR) && target !== APP_DIR) {
					// The working copy: its folder on the host is mounted at APP_DIR.
					await this.writeInWorkspace(path.join(this.workspace, "app", path.relative(APP_DIR, target)), file.content);
				} else if (isInside(target, this.workspace) && target !== this.workspace) {
					await this.writeInWorkspace(target, file.content);
				} else {
					await this.writeOutside(target, file.content);
				}
			}
			touch(this.name);
		}


		// No folder on the way may be a link that leads out of the workspace,
		// and the file itself may not be a link: checked on the real paths,
		// before and after the folders are made.
		private async writeInWorkspace(target: string, content: string | Uint8Array) {
			await fs.mkdir(this.workspace, { recursive: true });
			const realWorkspace = await fs.realpath(this.workspace);
			const folder = path.dirname(target);


			let existing = folder;
			while (!(await exists(existing)) && isInside(existing, this.workspace) && existing !== this.workspace) {
				existing = path.dirname(existing);
			}
			if (!isInside(await fs.realpath(existing), realWorkspace)) {
				throw new Error(`Refused to write ${target}: a folder on its way leads out of the workspace.`);
			}


			await fs.mkdir(folder, { recursive: true });
			if (!isInside(await fs.realpath(folder), realWorkspace)) {
				throw new Error(`Refused to write ${target}: its folder leads out of the workspace.`);
			}
			const already = await fs.lstat(target).catch(() => null);
			if (already?.isSymbolicLink()) {
				throw new Error(`Refused to write ${target}: it is a link.`);
			}


			await fs.writeFile(target, content);
		}


		// Through commands: make the folder, write the content in base64 pieces
		// to a temporary file next to it, then move that into place (so a
		// half-written file is never seen under the real name).
		private async writeOutside(target: string, content: string | Uint8Array) {
			const base64 = (typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content)).toString("base64");
			const temp = `${target}.harness-write-${process.pid}-${Date.now().toString(36)}`;
			const step = async (command: DevCommand, what: string) => {
				const result = await this.exec(command, WRITE_TIMEOUT_MS);
				if (result.exitCode !== 0) {
					throw new Error(`Could not write ${target} (${what}): ${cut(result.stderr)}`);
				}
			};


			await step({ cmd: "mkdir", args: ["-p", path.posix.dirname(target)] }, "making its folder");
			let offset = 0;
			do {
				const piece = base64.slice(offset, offset + WRITE_CHUNK_CHARS);
				const redirect = offset === 0 ? ">" : ">>";
				await step({ cmd: "sh", args: ["-c", `printf %s "$1" | base64 -d ${redirect} "$2"`, "sh", piece, temp] }, "writing");
				offset += WRITE_CHUNK_CHARS;
			} while (offset < base64.length);
			await step({ cmd: "mv", args: ["-f", temp, target] }, "moving it into place");
		}


		// The one host port a sandbox may reach is not given to its runs'
		// tool servers yet: none here (runAgent's toolServers are left out,
		// with a note).
		async hostApp() {
			return null;
		}


		domain(port: number) {
			const hostPort = this.ports.get(port);
			if (hostPort === undefined) {
				throw new Error(`Port ${port} of this sandbox is not published.`);
			}
			return `http://localhost:${hostPort}`;
		}


		async stop() {
			await stopSandbox(this.name);
		}


	}


	function wrap(name: string, start: DevSandboxStart) {
		return new DockerDevSandbox(name, start, workspaceFor(name), hostPortsFor(name));
	}


	function ours(sandbox: DevSandbox): DockerDevSandbox {
		if (!(sandbox instanceof DockerDevSandbox)) {
			throw new Error("This sandbox was not made by the Docker Sandboxes provider.");
		}
		return sandbox;
	}






	////////////////////////////////////////////////////////////////////////////
	// The provider
	////////////////////////////////////////////////////////////////////////////


	// ============================================
	// 1. Get or create the sandbox
	// ============================================
	// "running"  it was up, held by this process or listed as running;
	// "restored" it was there already, or its working copy on this machine was;
	// "lost"     neither is, though the site had one (saved.checkpointImageId
	//            is only ever set from checkpoint below) and no Rebuild says so;
	// "fresh"    otherwise. Never "checkpoint": there is no copy to start from.
	async function open(repoName: string, saved: DevSavedCopy = {}): Promise<DevSandbox> {


		await ensureSbx();
		const name = sandboxNameFor(repoName);
		const workspace = workspaceFor(name);


		const appFolder = appFolderFor(name);
		const hadWork = await hasFiles(appFolder);
		await fs.mkdir(appFolder, { recursive: true });


		const { entry, running: wasRunning } = await isRunning(name);
		if (!entry) {
			const publish = [...hostPortsFor(name)].map(([sandbox, host]) => ({ host, sandbox }));
			await sbx(createArgs({ name, workspace, publish, extra: [{ host: appFolder, target: APP_DIR }] }), `create ${name}`, CREATE_TIMEOUT_MS);
			// A new sandbox has no rules yet, whatever this process remembers.
			allowed.delete(name);
		}


		await allowHosts(name);
		await checkMachinePolicy();
		keepUp(name);
		touch(name);


		const start: DevSandboxStart =
			wasRunning ? "running"
			: entry || hadWork ? "restored"
			: saved.checkpointImageId && !saved.expectFresh ? "lost"
			: "fresh";


		console.log("---------- Docker Dev Env Opened (sandbox, start): ", name, start);
		return wrap(name, start);


	}


	// Never makes one and never starts one: a list, nothing more.
	async function running(repoName: string): Promise<DevSandbox | null> {
		await ensureSbx();
		const name = sandboxNameFor(repoName);
		return (await isRunning(name)).running ? wrap(name, "running") : null;
	}


	// The editor's heartbeat: counts as use, so the idle timer starts over.
	async function keepAlive(repoName: string) {
		await ensureSbx();
		const name = sandboxNameFor(repoName);
		const { running: up } = await isRunning(name);
		if (up) {
			touch(name);
		}
		return { running: up };
	}


	// allowPush is not used: nothing is pushed to GitHub from a Docker sandbox
	// by this provider (no GitHub token is given to it), so there is no
	// write access to turn on and off around a Publish.
	async function setNetworkAccess(sandbox: DevSandbox, _access: DevNetworkAccess): Promise<void> {
		await allowHosts(ours(sandbox).name);
	}






	// ============================================
	// The recorded copy: nothing to do here
	// ============================================
	// The site's files are in the sandbox's own disk, which stays when it is
	// stopped (only `sbx rm` deletes it), and in its workspace folder on this
	// machine, which outlives even that. So there is no copy to take: the id
	// handed back only records that this site has had a sandbox (open reads
	// it for "lost").
	async function checkpoint(sandbox: DevSandbox): Promise<{ imageId: string }> {
		return { imageId: `host-workspace:${ours(sandbox).name}` };
	}


	async function deleteCheckpoint(_imageId: string): Promise<void> {
		// Nothing was copied (checkpoint above), so nothing to delete.
	}






	// ============================================
	// Rebuild: throw the sandbox away
	// ============================================
	// The sandbox (disk and all), then its workspace folder, which is deleted
	// only when it is exactly <DOCKER_SANDBOX_WORKSPACES>/<sandbox name>.
	async function remove(repoName: string, _saved: DevSavedCopy = {}) {


		await ensureSbx();
		const name = sandboxNameFor(repoName);
		const workspace = workspaceFor(name);


		const entry = await listed(name);
		const hadFolder = await exists(workspace);


		forgetIdle(name);
		await endChildren(name);
		allowed.delete(name);
		if (entry) {
			// Its stop may fail for one already stopped; rm --force removes it anyway.
			await runner.run(stopArgs(name), { timeoutMs: SBX_CALL_TIMEOUT_MS }).catch(() => undefined);
			await sbx(removeArgs(name), `remove ${name}`);
		}


		const root = path.resolve(settings.workspacesRoot);
		if (hadFolder && path.dirname(path.resolve(workspace)) === root && path.basename(workspace) === name) {
			await fs.rm(workspace, { recursive: true, force: true });
		}


		return { existed: entry !== undefined || hadFolder };


	}






	// ============================================
	// A look at a running sandbox that can never start it
	// ============================================
	// Only after the list says it is up; the script runs as Modal's does
	// (bash -c). It does not count as use: it is how an unused sandbox is
	// found (restWhenUnused in steps/run-helper.ts).
	async function inspectRunning(sandboxName: string, script: string) {


		try {
			assertSandboxName(sandboxName);
		} catch {
			return null;
		}
		await ensureSbx();
		if (!(await isRunning(sandboxName).catch(() => ({ running: false }))).running) {
			return null;
		}


		const result = await runner.run(execArgs({ name: sandboxName, command: "bash", args: ["-c", script] }), { timeoutMs: COMMAND_TIMEOUT_MS });


		return {
			stdout: result.stdout,
			stop: () => stopSandbox(sandboxName),
		};


	}






	return {
		endsWithoutHeartbeats: false,
		mainPidFile: null,
		open,
		running,
		keepAlive,
		setNetworkAccess,
		checkpoint,
		deleteCheckpoint,
		remove,
		inspectRunning,
	};


}
