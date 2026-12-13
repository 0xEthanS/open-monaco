// @/services/harness/providers/docker/core.ts
//
// The dev environment on plain Docker: each site gets two containers on this
// machine, driven with the ordinary `docker` CLI. All the provider's logic is
// here, in makeDockerProvider; provider.ts is the thin "server-only" wrapper
// that hands it the real runner (docker-sandboxes/run.ts), the settings
// (settings.ts) and the proxy and image values (proxy.ts, image.ts). Those
// values are handed in (DockerProviderDeps), not imported, so the unit tests
// run this under plain node with a fake runner and their own stand-ins
// (tests/unit/docker-provider.test.ts).
//
// The sibling of docker-sandboxes/core.ts, which does the same job with
// Docker's `sbx` (small VMs). This one is for machines that cannot run sbx.
//
// The rule that must hold: THE MODEL KEY IS NEVER READABLE INSIDE THE
// CONTAINER THE CODING AGENT RUNS IN. So, per site:
//
//   <name>-net    a network created --internal: nothing on it can reach
//                 anything off it.
//   <name>        the agent container, on that network only. It holds a
//                 token made for it (newSandboxToken) and the proxy's
//                 address (agentEnv), never the key.
//   <name>-proxy  the proxy container, on the default bridge (where it
//                 publishes the agent's preview and opencode ports on
//                 127.0.0.1) and on that network: the agent's only way
//                 out. It checks the token, adds the real key to requests
//                 for Anthropic, and opens HTTPS tunnels to a short
//                 allow-list (GitHub, the npm and yarn registries). It is the
//                 only container given the key, and the key reaches it by
//                 inheritance only (`--env NAME` with no value; the value is
//                 in the environment of that one `docker run` child), so it
//                 is never in an argument list, a log line or an error.
//
// How it differs from the sibling, and what that means here:
//
//   Staying up. `docker run --detach … sleep infinity` stays up until it is
//   stopped, so no keep-up child process is held (the sibling needs one).
//
//   Keeping a site's files. The working copy is a folder on this machine
//   (<DOCKER_WORKSPACES>/<name>/app) mounted at APP_DIR; the harness's notes
//   (TOOLS_DIR) and the agent's home are named volumes. Containers are
//   stopped and started, and when recreated they get the same folder and
//   volumes back. So the recorded copy (checkpoint) has nothing to do.
//
//   The time limit. Nothing stops a container by itself, so a timer on the
//   host stops one nothing has used for DOCKER_IDLE_MS (the idle timer).
//
//   Addresses. The proxy forwards the agent's PREVIEW_PORT and OPENCODE_PORT
//   and publishes them on 127.0.0.1:<host port>, the host ports picked from
//   the sandbox's name as the sibling does (hostPortsFor, imported from
//   docker-sandboxes/core.ts), so domain() is http://localhost:<host port>.
//
//   The network. Fixed when the network is made (--internal) and in the
//   proxy's script (EGRESS_ALLOWED_HOSTS in proxy.ts).
//
//   GitHub. The agent never holds a GitHub token, exactly as it never holds
//   the model key. Its git goes to the proxy's GitHub route (plain HTTP on
//   the internal network), and the proxy adds the repository's credential on
//   its way to github.com. The credential is made here (setNetworkAccess, and
//   on open and the heartbeat when it gets old): a one-hour token for the
//   one repository from the GitHub App (deps.mintRepoToken), read-only
//   except between a Publish's two calls; or a plain token from the app's
//   environment (settings.githubTokenEnvName, weaker: see settings.ts); or
//   none, when the app has neither (the one repository is then read
//   anonymously, so a public one still clones, and nothing can be pushed).
//   A project with no repository (a folder of files: deps.hasRepository
//   says false) gets nothing at all: no token is minted and the proxy is
//   never called. It reaches the proxy in ONE `docker exec --interactive <proxy> node -e
//   <deps.proxyAdminScript> post` whose stdin carries it, so it is in no
//   argument list, no environment, no log and no thrown error. The proxy
//   keeps it in memory only, so a restarted or recreated proxy is given it
//   again.

import * as nodeFs from "node:fs/promises";
import path from "node:path";

import { APP_DIR, OPENCODE_PORT, PREVIEW_PORT, TOOLS_DIR } from "../../config";
import { hostPortsFor } from "../docker-sandboxes/core";
import { assertSandboxName, sandboxNameFor } from "../docker-sandboxes/sbx";
import type { SbxRunner } from "../docker-sandboxes/run";
import { type DevCommand, type DevFile, type DevHostApp, type DevNetworkAccess, type DevSandbox, type DevSandboxProvider, type DevSandboxStart, type DevSavedCopy } from "../types";
import {
	agentRunArgs,
	type DockerListed,
	execArgs,
	forwardsLabel,
	imageBuildArgs,
	imageInspectArgs,
	type Kind,
	LABEL_FORWARDS,
	LABEL_ROLE,
	listArgs,
	namesFor,
	networkConnectArgs,
	networkCreateArgs,
	networkRemoveArgs,
	ownedBy,
	parseJsonLines,
	type PortForward,
	proxyRunArgs,
	removeContainersArgs,
	startArgs,
	stopArgs,
	versionArgs,
	volumeCreateArgs,
	volumeRemoveArgs,
} from "./docker";
import type { DockerSettings } from "./settings";






// ============================================
// Time limits
// ============================================
// One command in a container: ten minutes, the same as the sibling's and
// Modal's.
export const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
// One file write that has to go through a command (writeOutside).
const WRITE_TIMEOUT_MS = 60 * 1000;
// Building the agent image the first time (installs Node, Claude Code, …).
export const BUILD_TIMEOUT_MS = 15 * 60 * 1000;
// `docker run` can pull its image the first time.
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
// ps, start, stop, rm, network, volume: quick calls to the daemon.
const DOCKER_CALL_TIMEOUT_MS = 60 * 1000;
// docker version, image inspect.
const IDENTIFY_TIMEOUT_MS = 30 * 1000;


// Waiting for the proxy's /healthz after it starts: this many tries, this far apart.
const HEALTH_TRIES = 30;
const HEALTH_GAP_MS = 500;


// The agent container's process limit.
export const AGENT_PIDS_LIMIT = 512;


// The agent's ports the app reaches (the flows call domain() with these),
// forwarded by the proxy and published on this machine's loopback.
export const FORWARDED_PORTS = [PREVIEW_PORT, OPENCODE_PORT];


// Base64 text sent per command when a file is written through one. Under
// Linux's limit for one argument (128 KiB), a multiple of 4.
const WRITE_CHUNK_CHARS = 96 * 1024;


// A GitHub token with less than this left is replaced before it is needed:
// the same margin as Modal's (needsNewGithubToken in providers/modal/network.ts).
export const GITHUB_RENEW_MARGIN_MS = 15 * 60 * 1000;


// One call to the proxy's admin endpoint (docker exec + node start-up).
const ADMIN_CALL_TIMEOUT_MS = 60 * 1000;






// ============================================
// What the provider is handed
// ============================================
// The values from proxy.ts and image.ts (provider.ts passes the real ones;
// a test passes its own), plus the file system and a sleep for tests.
export type DockerProviderDeps = {
	agentImage: string;
	agentDockerfile: string;
	// --user for the agent: "uid:gid", never root (image.ts's AGENT_USER).
	agentUser: string;
	// The agent's HOME, where its home volume is mounted (config.ts's HOME_DIR).
	agentHome: string;
	proxyImage: string;
	proxyPort: number;
	proxyScriptPath: string;
	proxyScript: string;
	proxyKeyEnv: string;
	proxyTokenEnv: string;
	proxyHostPortEnv: string;
	proxyAgentEnv: string;
	proxyForwardPortsEnv: string;
	// The admin secret's variable in the proxy container, and the fixed
	// script run there to reach the admin endpoint (proxy.ts's
	// PROXY_ADMIN_SECRET_ENV and ADMIN_CLIENT_SCRIPT).
	proxyAdminSecretEnv: string;
	proxyAdminScript: string;
	newSandboxToken(): string;
	newAdminSecret(): string;
	agentEnv(proxyName: string, token: string): Record<string, string>;
	proxyEnvNames(): string[];
	// GitHub: the organisation the site repositories are in (config.ts's
	// GITHUB_ORG), whether the GitHub App is set up, and the App's minting
	// (git/github-app.ts). Handed in, so this file never imports the GitHub
	// code and the tests pass fakes.
	githubOrg: string;
	githubAppReady(): boolean;
	mintRepoToken(request: { repoName: string; write: boolean }): Promise<{ token: string; expiresAt: number; write: boolean }>;
	// Whether the project has a GitHub repository at all. A folder of files
	// (config.ts's projectKind() "files") has none: its history is a local
	// `git init`, so no credential is made or handed to the proxy, whatever
	// GitHub settings are present (minting one for a repository that does
	// not exist would fail the open). Asked on every call, as projectKind()
	// is read on every call. Missing: every project has one.
	hasRepository?: () => boolean;
	// The proxy's route to the app on this machine, for the sandbox's
	// hostApp(): its path prefix (proxy.ts's HOST_PATH_PREFIX), the agent
	// container's variable holding its token (proxy.ts's AGENT_TOKEN_ENV) and
	// the token's shape (isSandboxToken), so nothing else is ever handed on.
	// Missing: hostApp() answers null.
	hostRoute?: { prefix: string; tokenEnv: string; isToken(value: string): boolean };
	// The process's idle timers and in-flight counts (DockerProcessState).
	// Missing: this provider keeps its own, as each test's does.
	processState?: DockerProcessState;
	fs?: DockerFs;
	sleep?: (ms: number) => Promise<void>;
};


export type DockerFs = Pick<typeof nodeFs, "mkdir" | "writeFile" | "realpath" | "lstat" | "stat" | "rm" | "readdir">;






// ============================================
// Pure helpers (exported for the tests)
// ============================================
export function dockerNotRunningMessage(dockerPath: string, detail: string): string {
	return `Docker is not running or not installed; set DOCKER_PATH (it is "${dockerPath}"). ${detail}`.trim();
}


function isInside(child: string, parent: string): boolean {
	return child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);
}


function cut(text: string) {
	return text.trim().slice(0, 500);
}


function up(entry: DockerListed | undefined): boolean {
	return entry?.state === "running";
}


// Each forwarded port and its port on this machine, the same for the same
// sandbox name every time.
export function forwardsFor(name: string): PortForward[] {
	const ports = hostPortsFor(name, FORWARDED_PORTS);
	return FORWARDED_PORTS.map((port) => ({ port, hostPort: ports.get(port) as number }));
}


// docker's own words when a published port's host side is taken: the
// engine's "port is already allocated", the OS's "address already in use",
// Docker Desktop's "Ports are not available".
const PORT_IN_USE = /port is already allocated|address already in use|ports are not available/i;


// One plain error naming the port and the project; the port docker named
// if it named one of ours, else all of them.
// base64("x-access-token:<token>"): what GitHub takes as Basic auth for an
// installation token, as providers/modal/network.ts's githubBasic makes it
// (not imported: that file is Modal's).
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation#using-an-installation-access-token-to-authenticate-as-an-app-installation
export function githubBasicFor(token: string): string {
	return Buffer.from(`x-access-token:${token}`).toString("base64");
}


// Where the GitHub credential comes from: the App when it is set up (it
// wins), else a plain token from the app's environment, else none.
export type GithubSource = "app" | "token" | "none";


// What a proxy was last given, as far as this server process knows.
export type GithubDelivered = {
	repo: string;
	write: boolean;
	source: GithubSource;
	// ms; null for a plain token or none (no known end).
	expiresAt: number | null;
};


// Whether what was delivered will do for a request of this kind: the same
// repository, source and push setting, and (for a token that ends) at least
// GITHUB_RENEW_MARGIN_MS left.
export function githubDeliveredFits(current: GithubDelivered | undefined, want: { repo: string; write: boolean; source: GithubSource }, now: number = Date.now()): boolean {
	if (!current || current.repo !== want.repo || current.write !== want.write || current.source !== want.source) {
		return false;
	}
	return current.expiresAt === null || current.expiresAt - now >= GITHUB_RENEW_MARGIN_MS;
}


export function portInUseMessage(project: string, forwards: PortForward[], detail: string): string {
	const named = forwards.filter((f) => new RegExp(`(^|[^0-9])${f.hostPort}([^0-9]|$)`).test(detail));
	const which = (named.length > 0 ? named : forwards).map((f) => `${f.hostPort} (for the sandbox's port ${f.port})`).join(" or ");
	return `Port ${which} on this machine is already in use, so the proxy for ${project} could not publish it. Stop whatever listens on 127.0.0.1 at that port and open the site again.`;
}






// What one server process holds per sandbox name (see "What this server
// process holds" in makeDockerProvider).
export type DockerProcessState = {
	lastUsed: Map<string, number>;
	inFlight: Map<string, number>;
	idleTimers: Map<string, ReturnType<typeof setTimeout>>;
	delivered: Map<string, GithubDelivered>;
	githubQueue: Map<string, Promise<unknown>>;
};


export function newDockerProcessState(): DockerProcessState {
	return { lastUsed: new Map(), inFlight: new Map(), idleTimers: new Map(), delivered: new Map(), githubQueue: new Map() };
}




export function makeDockerProvider(runner: SbxRunner, settings: DockerSettings, deps: DockerProviderDeps): DevSandboxProvider {


	const fs = deps.fs ?? nodeFs;
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));


	// The names no command run in the agent container may set: the key's, and
	// the proxy's own. The agent's token is set when its container is made,
	// never afterwards.
	const refusedEnv = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", deps.proxyKeyEnv, ...deps.proxyEnvNames()]);


	function refuseModelKey(env: Record<string, string> | undefined) {
		for (const key of Object.keys(env ?? {})) {
			if (refusedEnv.has(key)) {
				throw new Error(`${key} may not be passed into a Docker dev environment: the agent's token is set when its container is made, and the key stays in the proxy container.`);
			}
		}
	}






	// ============================================
	// What this server process holds, per sandbox name
	// ============================================
	// One instance per process in the app (provider.ts), so these are the
	// process's; a test's instance has its own.
	//   lastUsed / idleTimers: the idle timer.
	//   inFlight: commands being waited for now. An agent run is one long
	//             command: while any is going the site is in use, however
	//             long ago it started.
	// No children map, unlike the sibling: long-running commands are started
	// with `docker exec --detach` and live in the container, not here.
	//   delivered: what each proxy was last given for the GitHub route (never
	//             the credential itself). Forgotten whenever the proxy is
	//             stopped, started or made, because its memory is empty then.
	//   githubQueue: one GitHub delivery at a time per site, so an open, a
	//             heartbeat and a Publish's calls never cross.
	//
	// deps.processState: the app passes ONE of these for the whole process
	// (provider.ts keeps it on globalThis). `next dev` loads this module again
	// after an edit, which makes a second provider; with its own maps, the
	// first one's idle timer would still be running, know nothing of the
	// second one's commands, and stop a site in the middle of a run.
	const { lastUsed, inFlight, idleTimers, delivered, githubQueue } = deps.processState ?? newDockerProcessState();






	// ============================================
	// Calling docker
	// ============================================
	let checked: Promise<void> | null = null;


	// Before anything else runs: is the daemon reachable, and is the agent
	// image here (built from AGENT_DOCKERFILE if not)? A success is kept for
	// the process; a failure is asked again next time.
	function ensureDocker(): Promise<void> {
		checked ??= (async () => {
			const version = await runner.run(versionArgs(), { timeoutMs: IDENTIFY_TIMEOUT_MS }).catch((error: unknown) => {
				throw new Error(dockerNotRunningMessage(settings.dockerPath, `It could not be run (${error instanceof Error ? error.message : String(error)}).`));
			});
			let server: unknown = null;
			try {
				server = (JSON.parse(version.stdout) as { Server?: unknown }).Server;
			} catch {
				server = null;
			}
			if (version.exitCode !== 0 || !server) {
				throw new Error(dockerNotRunningMessage(settings.dockerPath, cut(version.stderr || version.stdout)));
			}


			const image = await runner.run(imageInspectArgs(deps.agentImage), { timeoutMs: IDENTIFY_TIMEOUT_MS });
			if (image.exitCode !== 0) {
				console.log("---------- Docker Dev Env: building the agent image (tag): ", deps.agentImage);
				await docker(imageBuildArgs(deps.agentImage), "build the agent image", BUILD_TIMEOUT_MS, { stdin: deps.agentDockerfile });
			}
		})().catch((error) => {
			checked = null;
			throw error;
		});
		return checked;
	}


	// A call that must succeed.
	async function docker(args: string[], what: string, timeoutMs = DOCKER_CALL_TIMEOUT_MS, extra: { stdin?: string; env?: Record<string, string> } = {}) {
		const result = await runner.run(args, { timeoutMs, ...extra });
		if (result.exitCode !== 0) {
			throw new Error(`docker could not ${what} (exit ${result.exitCode}): ${cut(result.stderr || result.stdout)}`);
		}
		return result;
	}


	// Only this harness's objects for this project: filtered by label in the
	// call, and checked again on each entry's own labels.
	async function listOwned(kind: Kind, name: string): Promise<DockerListed[]> {
		const result = await docker(listArgs(kind, name), `list its ${kind}s`);
		return parseJsonLines(result.stdout).filter((entry) => ownedBy(entry, name));
	}


	async function look(name: string): Promise<{ agent?: DockerListed; proxy?: DockerListed }> {
		const names = namesFor(name);
		const containers = await listOwned("container", name);
		return {
			agent: containers.find((c) => c.name === names.agent && c.labels[LABEL_ROLE] === "agent"),
			proxy: containers.find((c) => c.name === names.proxy && c.labels[LABEL_ROLE] === "proxy"),
		};
	}


	async function isRunning(name: string): Promise<boolean> {
		const { agent, proxy } = await look(name);
		return up(agent) && up(proxy);
	}


	function workspaceFor(name: string): string {
		return path.join(settings.workspacesRoot, name);
	}


	// The site's working copy, mounted at APP_DIR in the agent container.
	function appFolderFor(name: string): string {
		return path.join(workspaceFor(name), "app");
	}


	// The proxy's script, mounted read-only into the proxy container only.
	// Next to the working copy, never inside it: the agent cannot see it.
	function proxyFolderFor(name: string): string {
		return path.join(workspaceFor(name), "proxy");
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
	// The idle timer
	// ============================================
	// Every command, file write and heartbeat marks the site used. A timer on
	// the host stops its containers once nothing has for settings.idleMs.
	// unref(): it never keeps the server process alive by itself.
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
			stopProject(name).catch((error) => {
				console.log("---------- Docker Dev Env: an idle site did not stop (sandbox, reason): ", name, String(error).slice(0, 300));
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
	// Both containers are stopped and kept (with their volumes): the next
	// open starts them again (`docker start`). Only the ones listed as this
	// harness's, for this project.
	async function stopProject(name: string) {
		forgetIdle(name);
		delivered.delete(name);
		const { agent, proxy } = await look(name);
		const listed = [agent, proxy].filter((c): c is DockerListed => c !== undefined).map((c) => c.name);
		if (listed.length > 0) {
			await docker(stopArgs(listed), `stop ${name}`);
		}
	}






	// ============================================
	// The proxy
	// ============================================
	// Its script, written on this machine where only the proxy container
	// mounts it. Every open, so a running app always hands out its own
	// version (a running proxy picks it up when next started). No link on
	// the way, as for the working copy.
	async function writeProxyScript(name: string): Promise<string> {
		const folder = proxyFolderFor(name);
		const file = path.join(folder, path.posix.basename(deps.proxyScriptPath));
		await fs.mkdir(folder, { recursive: true, mode: 0o755 });
		if (!isInside(await fs.realpath(folder), await fs.realpath(settings.workspacesRoot))) {
			throw new Error(`Refused to write the proxy script: ${folder} leads out of DOCKER_WORKSPACES.`);
		}
		const already = await fs.lstat(file).catch(() => null);
		if (already?.isSymbolicLink()) {
			throw new Error(`Refused to write the proxy script: ${file} is a link.`);
		}
		// Readable by the proxy's own user (node) inside the container.
		await fs.writeFile(file, deps.proxyScript, { mode: 0o644 });
		return file;
	}


	// THE ONE PLACE THE KEY IS READ. Its value goes only into the environment
	// of this one `docker run` child (the runner's env option), which hands it
	// on to the container because the argument names it with no value
	// (`--env UPSTREAM_ANTHROPIC_KEY`). Not stored, not logged, not in any
	// argument or error.
	async function startNewProxy(name: string, token: string) {
		const names = namesFor(name);
		const hostScriptFile = await writeProxyScript(name);
		const forwards = forwardsFor(name);
		delivered.delete(name);
		const args = proxyRunArgs({
			project: name,
			image: deps.proxyImage,
			hostScriptFile,
			scriptPath: deps.proxyScriptPath,
			env: {
				[deps.proxyTokenEnv]: token,
				// A new one per proxy, given to the proxy only, the same way as
				// the token; this process does not keep it (the admin client
				// reads it from the proxy container's own environment).
				[deps.proxyAdminSecretEnv]: deps.newAdminSecret(),
				[deps.proxyHostPortEnv]: String(settings.hostPort),
				[deps.proxyAgentEnv]: names.agent,
				[deps.proxyForwardPortsEnv]: forwards.map((f) => f.port).join(","),
			},
			inheritedEnv: [deps.proxyKeyEnv],
			publish: forwards,
		});
		if (!process.env[settings.keyEnvName]) {
			throw new Error(`${settings.keyEnvName} is no longer set, so the proxy has no model key to add. Set SANDBOX_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY).`);
		}
		// Started on the default bridge (its way out, and where its ports are
		// published: see proxyRunArgs), then put on the internal network,
		// under its own name, where the agent reaches it.
		await dockerPublishing(name, args, `start the proxy for ${name}`, RUN_TIMEOUT_MS, { env: { [deps.proxyKeyEnv]: process.env[settings.keyEnvName] as string } });
		await docker(networkConnectArgs(names.network, names.proxy, names.proxy), `connect ${names.proxy} to ${names.network}`);
	}


	// A `docker run` or `docker start` of the proxy, which publishes ports:
	// a host port that is taken is one plain error naming it.
	async function dockerPublishing(name: string, args: string[], what: string, timeoutMs: number, extra: { env?: Record<string, string> } = {}) {
		const result = await runner.run(args, { timeoutMs, ...extra });
		if (result.exitCode !== 0) {
			const detail = result.stderr || result.stdout;
			if (PORT_IN_USE.test(detail)) {
				throw new Error(portInUseMessage(name, forwardsFor(name), detail));
			}
			throw new Error(`docker could not ${what} (exit ${result.exitCode}): ${cut(detail)}`);
		}
		return result;
	}


	// Asked from inside the proxy container (busybox wget is in the alpine
	// image), so nothing on this machine has to be able to reach it.
	async function waitForProxy(name: string) {
		const names = namesFor(name);
		let last = "";
		for (let attempt = 0; attempt < HEALTH_TRIES; attempt++) {
			const result = await runner.run(execArgs({ container: names.proxy, command: "wget", args: ["-qO-", `http://127.0.0.1:${deps.proxyPort}/healthz`] }), { timeoutMs: DOCKER_CALL_TIMEOUT_MS });
			if (result.exitCode === 0 && result.stdout.trim() === "ok") {
				return;
			}
			last = cut(result.stderr || result.stdout);
			await sleep(HEALTH_GAP_MS);
		}
		throw new Error(`The proxy for ${name} did not answer /healthz (${last || "no answer"}). See \`docker logs ${names.proxy}\`.`);
	}






	// ============================================
	// The GitHub credential, handed to the proxy
	// ============================================
	function githubSource(): GithubSource {
		if (deps.githubAppReady()) {
			return "app";
		}
		return settings.githubTokenEnvName ? "token" : "none";
	}


	// One at a time per site; a failure does not stop the next one.
	function serialGithub<T>(name: string, work: () => Promise<T>): Promise<T> {
		const before = githubQueue.get(name) ?? Promise.resolve();
		const next = before.catch(() => undefined).then(work);
		githubQueue.set(name, next.catch(() => undefined));
		return next;
	}


	// GET /admin/github through the admin client: what the proxy holds now
	// (never the credential), or null when it cannot be asked.
	async function readProxyGithub(name: string): Promise<{ repo: string | null; allowPush: boolean; loaded: boolean } | null> {
		const result = await runner.run(execArgs({ container: namesFor(name).proxy, command: "node", args: ["-e", deps.proxyAdminScript, "get"] }), { timeoutMs: ADMIN_CALL_TIMEOUT_MS });
		const [status, ...rest] = result.stdout.split("\n");
		if (result.exitCode !== 0 || status.trim() !== "200") {
			return null;
		}
		try {
			const view = JSON.parse(rest.join("\n")) as { repo?: unknown; allowPush?: unknown; loaded?: unknown };
			return { repo: typeof view.repo === "string" ? view.repo : null, allowPush: view.allowPush === true, loaded: view.loaded === true };
		} catch {
			return null;
		}
	}


	// THE ONE PLACE A GITHUB CREDENTIAL IS HANDED ON. It goes only on the
	// stdin of one `docker exec --interactive <proxy> node -e <admin client>
	// post`; the client prints only the status code, and an error here
	// carries only what the client printed. A plain token is read from the
	// app's environment here and nowhere else, as the model key is.
	async function deliverGithub(name: string, repoName: string, write: boolean): Promise<void> {
		const source = githubSource();
		const repo = `${deps.githubOrg}/${repoName}`;
		let basic = "";
		let expiresAt: number | null = null;
		if (source === "app") {
			const made = await deps.mintRepoToken({ repoName, write });
			basic = githubBasicFor(made.token);
			expiresAt = made.expiresAt;
		} else if (source === "token") {
			const envName = settings.githubTokenEnvName as string;
			const value = process.env[envName];
			if (!value?.trim()) {
				throw new Error(`${envName} is no longer set, so the proxy has no GitHub credential to add.`);
			}
			basic = githubBasicFor(value.trim());
		}
		const body = JSON.stringify({ repo, basic, allowPush: write, expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString() });
		const proxy = namesFor(name).proxy;
		const result = await runner.run(execArgs({ container: proxy, command: "node", args: ["-e", deps.proxyAdminScript, "post"], interactive: true }), { timeoutMs: ADMIN_CALL_TIMEOUT_MS, stdin: body });
		if (result.exitCode !== 0 || result.stdout.trim() !== "200") {
			delivered.delete(name);
			throw new Error(`The proxy ${proxy} did not take the GitHub credential (exit ${result.exitCode}, answer ${JSON.stringify(cut(result.stdout).slice(0, 60))}). See \`docker logs ${proxy}\`.`);
		}
		delivered.set(name, { repo, write, source, expiresAt });
	}


	// Give the proxy a credential of the kind asked for, unless what it was
	// last given still fits (githubDeliveredFits). With `verify`, a fit is
	// checked against the proxy itself (GET /admin/github), so a proxy
	// restarted behind this process's back (by hand, or by another server
	// process) is given it again. Returns whether it was delivered.
	async function ensureGithub(name: string, repoName: string, write: boolean, verify: boolean): Promise<boolean> {
		const want = { repo: `${deps.githubOrg}/${repoName}`, write, source: githubSource() };
		if (githubDeliveredFits(delivered.get(name), want)) {
			if (!verify) {
				return false;
			}
			const held = await readProxyGithub(name);
			if (held?.loaded && held.repo === want.repo && held.allowPush === write) {
				return false;
			}
		}
		await deliverGithub(name, repoName, write);
		return true;
	}


	// A project with no repository (deps.hasRepository) gets no credential:
	// nothing is minted, nothing is sent to the proxy, nothing can fail.
	function wantsGithub() {
		return deps.hasRepository ? deps.hasRepository() : true;
	}


	// On open and on the heartbeat: a read credential with time left, never
	// replacing one a Publish has set to write. A failure is logged, not
	// thrown: the open's setNetworkAccess (applyNetworkPolicy) asks again and
	// throws, and a heartbeat must never fail for it.
	async function refreshGithub(name: string, repoName: string, why: string) {
		if (!wantsGithub()) {
			return;
		}
		await serialGithub(name, async () => {
			if (delivered.get(name)?.write) {
				return false;
			}
			return ensureGithub(name, repoName, false, false);
		}).catch((error) => {
			console.log(`---------- Docker Dev Env: GitHub credential not handed to the proxy (${why}; sandbox, reason): `, name, cut(error instanceof Error ? error.message : String(error)));
		});
	}






	////////////////////////////////////////////////////////////////////////////
	// One site's agent container
	////////////////////////////////////////////////////////////////////////////
	class DockerDevSandbox implements DevSandbox {


		// appFolder: the working copy on this machine, mounted at APP_DIR.
		constructor(readonly name: string, readonly start: DevSandboxStart, readonly appFolder: string) {}


		// stdin: given to the command (`docker exec --interactive`), for what
		// must not be one of its arguments (a private file's content).
		async exec({ cmd, args = [], cwd, env }: DevCommand, timeoutMs: number, stdin?: string) {
			refuseModelKey(env);
			touch(this.name);
			inFlight.set(this.name, (inFlight.get(this.name) ?? 0) + 1);
			try {
				if (stdin !== undefined) {
					return await runner.run(execArgs({ container: this.name, command: cmd, args, cwd, env, interactive: true }), { timeoutMs, stdin });
				}
				return await runner.run(execArgs({ container: this.name, command: cmd, args, cwd, env }), { timeoutMs });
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


		// `docker exec --detach`: it runs in the container until it ends or the
		// container stops; nothing is held in this process.
		async startCommand({ cmd, args = [], cwd, env }: DevCommand) {
			refuseModelKey(env);
			touch(this.name);
			await docker(execArgs({ container: this.name, command: cmd, args, cwd, env, detach: true }), `start ${cmd} in ${this.name}`);
		}


		// A file under APP_DIR is written here, on the host, into the mounted
		// folder. Anything else (TOOLS_DIR, the home folder) is written by a
		// command in the container (writeOutside): it never touches this
		// machine's files.
		async writeFiles(files: DevFile[]) {
			touch(this.name);
			for (const file of files) {
				if (typeof file.path !== "string" || !file.path.startsWith("/")) {
					throw new Error(`A file written to a sandbox needs an absolute path: ${JSON.stringify(file.path)}`);
				}
				if (file.path.split("/").includes("..")) {
					throw new Error(`A file path may not contain "..": ${JSON.stringify(file.path)}`);
				}
				const target = path.resolve(file.path);
				if (file.private) {
					// A credential never goes into the working copy (it would be
					// committed, and shown as a changed file).
					if (isInside(target, APP_DIR)) {
						throw new Error(`A private file is never written into the working copy: ${JSON.stringify(file.path)}`);
					}
					await this.writePrivate(target, file.content);
				} else if (isInside(target, APP_DIR) && target !== APP_DIR) {
					await this.writeInAppFolder(path.join(this.appFolder, path.relative(APP_DIR, target)), file.content);
				} else {
					await this.writeOutside(target, file.content);
				}
			}
			touch(this.name);
		}


		// No folder on the way may be a link that leads out of the working
		// copy (the agent can make links in it), and the file itself may not
		// be a link: checked on the real paths, before and after the folders
		// are made. As the sibling's writeInWorkspace.
		private async writeInAppFolder(target: string, content: string | Uint8Array) {
			await fs.mkdir(this.appFolder, { recursive: true });
			const realRoot = await fs.realpath(this.appFolder);
			const folder = path.dirname(target);


			let existing = folder;
			while (!(await exists(existing)) && isInside(existing, this.appFolder) && existing !== this.appFolder) {
				existing = path.dirname(existing);
			}
			if (!isInside(await fs.realpath(existing), realRoot)) {
				throw new Error(`Refused to write ${target}: a folder on its way leads out of the working copy.`);
			}


			await fs.mkdir(folder, { recursive: true });
			if (!isInside(await fs.realpath(folder), realRoot)) {
				throw new Error(`Refused to write ${target}: its folder leads out of the working copy.`);
			}
			const already = await fs.lstat(target).catch(() => null);
			if (already?.isSymbolicLink()) {
				throw new Error(`Refused to write ${target}: it is a link.`);
			}


			await fs.writeFile(target, content);
		}


		// Through commands, as the sibling's: make the folder, write the content
		// in base64 pieces to a temporary file next to it, then move that into
		// place. The content and the path go in as separate arguments to a
		// fixed `sh` script, never as script text.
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


		// A file that carries a credential (DevFile.private): ONE command in
		// the container, its content (base64) on stdin, never in an argument.
		// Written to a temporary file next to it with umask 077 (readable by
		// the agent's user only), then moved into place. The path goes in as
		// an argument to a fixed `sh` script, never as script text.
		private async writePrivate(target: string, content: string | Uint8Array) {
			const base64 = (typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content)).toString("base64");
			const temp = `${target}.harness-write-${process.pid}-${Date.now().toString(36)}`;
			const script = "umask 077 && mkdir -p \"$(dirname \"$1\")\" && base64 -d > \"$2\" && mv -f \"$2\" \"$1\"";
			const result = await this.exec({ cmd: "sh", args: ["-c", script, "sh", target, temp] }, WRITE_TIMEOUT_MS, base64);
			if (result.exitCode !== 0) {
				throw new Error(`Could not write ${target} (a private file): ${cut(result.stderr)}`);
			}
		}


		// The app on this machine, as the agent container reaches it: the
		// proxy's /host/ route (proxy.ts; it forwards only to the app's port,
		// and only under TOOL_SERVER_PATH_PREFIX), with the token the proxy
		// wants as x-api-key. The token is this container's own: agentEnv
		// gave it, and this process did not keep it, so it is read back from
		// the container's environment. It is worthless outside the project's
		// network. Its value is never logged or put in an error; anything not
		// shaped like a sandbox token (a real key above all) is never handed
		// on. null when it cannot be read.
		async hostApp(): Promise<DevHostApp | null> {
			const route = deps.hostRoute;
			if (!route) {
				return null;
			}
			const result = await this.exec({ cmd: "printenv", args: [route.tokenEnv] }, WRITE_TIMEOUT_MS);
			const token = result.stdout.trim();
			if (result.exitCode !== 0 || !route.isToken(token)) {
				console.log("---------- Docker Dev Env: no sandbox token to reach the app with (sandbox, exit): ", this.name, result.exitCode);
				return null;
			}
			return {
				url: `http://${namesFor(this.name).proxy}:${deps.proxyPort}${route.prefix.replace(/\/+$/, "")}`,
				headers: { "x-api-key": token },
			};
		}


		// The agent container is on an --internal network only, so its ports
		// are not published from it; the proxy container publishes
		// 127.0.0.1:<hostPort> for each of FORWARDED_PORTS and pipes it to the
		// agent (proxy.ts). Any other port has no address: it throws, as the
		// interface says.
		domain(port: number): string {
			const forward = forwardsFor(this.name).find((f) => f.port === port);
			if (!forward) {
				throw new Error(`Port ${port} of this sandbox is not published (only ${FORWARDED_PORTS.join(" and ")} are, through its proxy).`);
			}
			return `http://localhost:${forward.hostPort}`;
		}


		async stop() {
			await stopProject(this.name);
		}


	}


	function wrap(name: string, start: DevSandboxStart) {
		return new DockerDevSandbox(name, start, appFolderFor(name));
	}


	function ours(sandbox: DevSandbox): DockerDevSandbox {
		if (!(sandbox instanceof DockerDevSandbox)) {
			throw new Error("This sandbox was not made by the plain Docker provider.");
		}
		return sandbox;
	}






	////////////////////////////////////////////////////////////////////////////
	// The provider
	////////////////////////////////////////////////////////////////////////////


	// ============================================
	// 1. Get or create the site's network and containers
	// ============================================
	// "running"  both containers were up;
	// "restored" the agent container was there already, or the working copy
	//            on this machine was;
	// "lost"     neither is, though the site had one (saved.checkpointImageId
	//            is only ever set from checkpoint below) and no Rebuild says so;
	// "fresh"    otherwise. Never "checkpoint": there is no copy to start from.
	//
	// The token: a new one each time an agent container is made, and the two
	// containers must hold the same one, so a new agent always comes with a
	// new proxy, and a missing proxy means a new agent too.
	async function open(repoName: string, saved: DevSavedCopy = {}): Promise<DevSandbox> {


		await ensureDocker();
		const name = sandboxNameFor(repoName);
		const names = namesFor(name);


		const appFolder = appFolderFor(name);
		const hadWork = await hasFiles(appFolder);
		await fs.mkdir(appFolder, { recursive: true });


		let { agent, proxy } = await look(name);
		const wasRunning = up(agent) && up(proxy) && proxy?.labels[LABEL_FORWARDS] === forwardsLabel(forwardsFor(name));
		const hadAgent = agent !== undefined;


		// The network. Containers left from a network that is gone cannot
		// start again: they are made anew.
		const networks = await listOwned("network", name);
		if (!networks.some((n) => n.name === names.network)) {
			const stale = [agent, proxy].filter((c): c is DockerListed => c !== undefined).map((c) => c.name);
			if (stale.length > 0) {
				await docker(removeContainersArgs(stale), `remove ${name}'s containers left without their network`);
			}
			agent = undefined;
			proxy = undefined;
			await docker(networkCreateArgs(name), `create the network ${names.network}`);
		}


		// A proxy that does not publish this version's ports (made before the
		// proxy forwarded them, or for other ports): made anew, and so its
		// agent too (below), whose environment is fixed when it is made.
		if (proxy && proxy.labels[LABEL_FORWARDS] !== forwardsLabel(forwardsFor(name))) {
			await docker(removeContainersArgs([proxy.name]), `remove ${proxy.name}, made without this version's port forwards`);
			proxy = undefined;
		}


		// An agent whose proxy is gone: its token is in no proxy, so it is made anew.
		if (agent && !proxy) {
			await docker(removeContainersArgs([agent.name]), `remove ${agent.name}, whose proxy is gone`);
			agent = undefined;
		}


		if (!agent) {


			// A proxy left from an earlier agent holds that agent's token.
			if (proxy) {
				await docker(removeContainersArgs([proxy.name]), `remove ${proxy.name}, made for an earlier agent`);
			}
			const token = deps.newSandboxToken();
			await startNewProxy(name, token);
			await waitForProxy(name);


			await docker(volumeCreateArgs(name, names.toolsVolume), `create the volume ${names.toolsVolume}`);
			await docker(volumeCreateArgs(name, names.homeVolume), `create the volume ${names.homeVolume}`);
			await docker(agentRunArgs({
				project: name,
				image: deps.agentImage,
				user: deps.agentUser,
				hostAppFolder: appFolder,
				appDir: APP_DIR,
				toolsDir: TOOLS_DIR,
				home: deps.agentHome,
				memory: settings.memory,
				cpus: settings.cpus,
				pidsLimit: AGENT_PIDS_LIMIT,
				env: { ...deps.agentEnv(names.proxy, token), HOME: deps.agentHome },
			}), `start ${name}`, RUN_TIMEOUT_MS);


		} else {


			// Both there: started again as they were (same token in both).
			await writeProxyScript(name);
			if (!up(proxy)) {
				// A started proxy remembers no GitHub credential.
				delivered.delete(name);
				await dockerPublishing(name, startArgs([names.proxy]), `start ${names.proxy}`, DOCKER_CALL_TIMEOUT_MS);
			}
			await waitForProxy(name);
			if (!up(agent)) {
				await docker(startArgs([names.agent]), `start ${name}`);
			}


		}


		touch(name);


		// The GitHub credential: given to a new or restarted proxy, and renewed
		// when it is getting old, so every way into the site (the editor's
		// open, an agent run's) finds git working. Not on a fit, so a running
		// site's open costs nothing here.
		await refreshGithub(name, repoName, "open");


		const start: DevSandboxStart =
			wasRunning ? "running"
			: hadAgent || hadWork ? "restored"
			: saved.checkpointImageId && !saved.expectFresh ? "lost"
			: "fresh";


		console.log("---------- Docker Dev Env Opened (sandbox, start): ", name, start);
		return wrap(name, start);


	}


	// Never makes one and never starts one: a list, nothing more.
	async function running(repoName: string): Promise<DevSandbox | null> {
		await ensureDocker();
		const name = sandboxNameFor(repoName);
		return (await isRunning(name)) ? wrap(name, "running") : null;
	}


	// The editor's heartbeat: counts as use, so the idle timer starts over.
	// It also renews a read credential that is getting old (only one this
	// process delivered, so the source is known; never one set to write), so
	// a long agent run that the editor watches does not lose git at the hour.
	async function keepAlive(repoName: string) {
		await ensureDocker();
		const name = sandboxNameFor(repoName);
		const isUp = await isRunning(name);
		if (isUp) {
			touch(name);
			const current = delivered.get(name);
			if (current && !current.write && current.expiresAt !== null && current.expiresAt - Date.now() < GITHUB_RENEW_MARGIN_MS) {
				await refreshGithub(name, repoName, "heartbeat");
			}
		}
		return { running: isUp };
	}


	// What the agent may reach is fixed when its network is made (--internal,
	// so only the proxy) and in the proxy's script. What changes is the
	// GitHub credential the proxy adds: called on every open
	// (applyNetworkPolicy) and around a Publish's push, as on Modal. A
	// credential of the kind asked for is handed to the proxy unless the one
	// it holds still fits (checked against the proxy itself); allowPush
	// switches between read-only and write (a new token from the App, or the
	// proxy's push gate for a plain token). Throws when it cannot: a Publish
	// must not push without it.
	// A project with no repository: nothing to give (wantsGithub).
	async function setNetworkAccess(sandbox: DevSandbox, { repoName, allowPush = false }: DevNetworkAccess): Promise<void> {
		const name = ours(sandbox).name;
		if (!wantsGithub()) {
			return;
		}
		await serialGithub(name, () => ensureGithub(name, repoName, Boolean(allowPush), true));
	}






	// ============================================
	// The recorded copy: nothing to do here
	// ============================================
	// The site's files are in its folder on this machine and its volumes,
	// which outlive the containers. The id only records that this site has
	// had containers (open reads it for "lost").
	async function checkpoint(sandbox: DevSandbox): Promise<{ imageId: string }> {
		return { imageId: `host-workspace:${ours(sandbox).name}` };
	}


	async function deleteCheckpoint(_imageId: string): Promise<void> {
		// Nothing was copied (checkpoint above), so nothing to delete.
	}






	// ============================================
	// Rebuild: throw the site away
	// ============================================
	// Its containers, volumes and network (only those listed with this
	// harness's label and this project's name), then its folder, deleted only
	// when it is exactly <DOCKER_WORKSPACES>/<sandbox name>.
	async function remove(repoName: string, _saved: DevSavedCopy = {}) {


		await ensureDocker();
		const name = sandboxNameFor(repoName);
		const names = namesFor(name);
		const workspace = workspaceFor(name);


		// Only the names this project's objects have, in a fixed order.
		const present = (listed: DockerListed[], wanted: string[]) => wanted.filter((want) => listed.some((entry) => entry.name === want));
		const containers = present(await listOwned("container", name), [names.agent, names.proxy]);
		const volumes = present(await listOwned("volume", name), [names.toolsVolume, names.homeVolume]);
		const networks = present(await listOwned("network", name), [names.network]);
		const hadFolder = await exists(workspace);


		forgetIdle(name);
		delivered.delete(name);
		if (containers.length > 0) {
			await docker(removeContainersArgs(containers), `remove ${name}'s containers`);
		}
		if (volumes.length > 0) {
			await docker(volumeRemoveArgs(volumes), `remove ${name}'s volumes`);
		}
		for (const network of networks) {
			await docker(networkRemoveArgs(network), `remove ${network}`);
		}


		const root = path.resolve(settings.workspacesRoot);
		if (hadFolder && path.dirname(path.resolve(workspace)) === root && path.basename(workspace) === name) {
			await fs.rm(workspace, { recursive: true, force: true });
		}


		return { existed: containers.length > 0 || volumes.length > 0 || networks.length > 0 || hadFolder };


	}






	// ============================================
	// A look at a running site that can never start it
	// ============================================
	// Only after the list says both containers are up; the script runs as
	// Modal's does (bash -c). It does not count as use: it is how an unused
	// site is found (restWhenUnused in steps/run-helper.ts).
	async function inspectRunning(sandboxName: string, script: string) {


		try {
			assertSandboxName(sandboxName);
		} catch {
			return null;
		}
		await ensureDocker();
		if (!(await isRunning(sandboxName).catch(() => false))) {
			return null;
		}


		const result = await runner.run(execArgs({ container: sandboxName, command: "bash", args: ["-c", script] }), { timeoutMs: COMMAND_TIMEOUT_MS });


		return {
			stdout: result.stdout,
			stop: () => stopProject(sandboxName),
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
