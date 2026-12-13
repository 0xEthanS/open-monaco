// @/services/harness/providers/docker-sandboxes/settings.ts
//
// The settings of the Docker Sandboxes provider, read from the environment.
// The only file of this provider that reads process.env; everything else is
// handed the result (core.ts takes it as an argument, so tests pass their
// own and never touch the environment).
//
//   SBX_PATH                    full path to Docker's sbx (default "sbx", found on PATH).
//                               Vercel's sandbox CLI is also called sbx: core.ts checks which one it is.
//   DOCKER_SANDBOX_WORKSPACES   required. An absolute folder on this machine; each site's
//                               workspace is <that folder>/<sandbox name>. No space or ":".
//   DOCKER_SANDBOX_HOST_PORT    the port on this machine the sandbox may reach: the app's own
//                               compiler endpoint (default 3000). Goes into the allow-list.
//   DOCKER_SANDBOX_IDLE_MS      how long a sandbox nobody uses stays up (default 15 minutes).
//
// There is no model key here, on purpose: it is stored on this machine once,
// by hand, with `sbx secret set anthropic`, and this code never sees it.

import path from "node:path";

import { assertPort, assertWorkspacePath, SBX_PROGRAM } from "./sbx";






export type DockerSandboxSettings = {
	// The program run for every sbx call.
	sbxPath: string;
	// The folder holding every site's workspace folder.
	workspacesRoot: string;
	// The host port the sandbox may reach (localhost:<port> in its allow-list).
	hostPort: number;
	// A sandbox nothing has used for this long is stopped.
	idleMs: number;
};


export const DEFAULT_HOST_PORT = 3000;
export const DEFAULT_IDLE_MS = 15 * 60 * 1000;




// Throws one clear message per mistake; the message names the variable.
export function readDockerSandboxSettings(env: Record<string, string | undefined> = process.env): DockerSandboxSettings {


	const sbxPath = (env.SBX_PATH ?? "").trim() || SBX_PROGRAM;


	const rawRoot = (env.DOCKER_SANDBOX_WORKSPACES ?? "").trim();
	if (!rawRoot) {
		throw new Error("DOCKER_SANDBOX_WORKSPACES is not set. It must be an absolute folder on this machine that holds each site's workspace (for example /Users/you/harness-workspaces).");
	}
	if (!rawRoot.startsWith("/")) {
		throw new Error(`DOCKER_SANDBOX_WORKSPACES must be an absolute path; it is ${JSON.stringify(rawRoot)}.`);
	}
	if (/[\s:]/.test(rawRoot)) {
		throw new Error(`DOCKER_SANDBOX_WORKSPACES may not contain a space or ":" (sbx reads ":" in a mount path); it is ${JSON.stringify(rawRoot)}.`);
	}
	// "/a/b/" and "/a/./b" are the same folder as "/a/b".
	const workspacesRoot = assertWorkspacePath(path.resolve(rawRoot));
	if (workspacesRoot === "/") {
		throw new Error("DOCKER_SANDBOX_WORKSPACES may not be the root folder.");
	}


	const rawPort = (env.DOCKER_SANDBOX_HOST_PORT ?? "").trim();
	const hostPort = rawPort === "" ? DEFAULT_HOST_PORT : Number(rawPort);
	try {
		assertPort(hostPort);
	} catch {
		throw new Error(`DOCKER_SANDBOX_HOST_PORT must be a port number (1-65535); it is ${JSON.stringify(rawPort)}.`);
	}


	const rawIdle = (env.DOCKER_SANDBOX_IDLE_MS ?? "").trim();
	const idleMs = rawIdle === "" ? DEFAULT_IDLE_MS : Number(rawIdle);
	if (!Number.isInteger(idleMs) || idleMs <= 0) {
		throw new Error(`DOCKER_SANDBOX_IDLE_MS must be a whole number of milliseconds above 0; it is ${JSON.stringify(rawIdle)}.`);
	}


	return { sbxPath, workspacesRoot, hostPort, idleMs };


}
