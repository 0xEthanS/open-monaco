// @/services/harness/providers/docker/settings.ts
//
// The settings of the plain Docker provider, read from the environment. The
// only file of this provider that reads process.env; everything else is
// handed the result (core.ts takes it as an argument, so tests pass their
// own and never touch the environment).
//
//   DOCKER_PATH         full path to the docker CLI (default "docker", found on PATH).
//   DOCKER_WORKSPACES   required. An absolute folder on this machine; each site's files are
//                       in <that folder>/<sandbox name>. No space, ":", "," or "=".
//   DOCKER_HOST_PORT    the app's own port on this machine, which the proxy forwards
//                       HOST_PATH_PREFIX requests to (default 3000).
//   DOCKER_IDLE_MS      how long a site's containers nobody uses stay up (default 15 minutes).
//   DOCKER_MEMORY       the agent container's memory limit (default "4g").
//   DOCKER_CPUS         the agent container's CPU limit (default "2").
//
// The model key: SANDBOX_ANTHROPIC_API_KEY, falling back to ANTHROPIC_API_KEY,
// chosen exactly as Modal's provider chooses it (an empty value counts as
// unset). Only WHICH of the two names is set is kept here, never the value:
// core.ts reads the value at the one moment it is handed to the proxy.
//
// GitHub: the GitHub App (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY; read by
// git/github-app.ts, which core.ts is handed through provider.ts) makes a
// one-hour token for one repository. Without it, a plain token can be given:
//
//   GITHUB_TOKEN_FOR_SANDBOXES   a GitHub token used as the credential for
//                       every repository in GITHUB_ORGANIZATION. WEAKER than
//                       the App: not per repository, not short-lived, and
//                       able to write whenever the token can, so "push only
//                       during a Publish" then rests on the proxy's
//                       allowPush gate alone. The App wins when both are set.
//
// As for the model key, only whether it is set is kept here, never the value.

import path from "node:path";

import { assertCpus, assertMemory, assertMountPath, assertPort, DOCKER_PROGRAM } from "./docker";






export type DockerSettings = {
	// The program run for every docker call.
	dockerPath: string;
	// The folder holding every site's folder.
	workspacesRoot: string;
	// The app's port on this machine (the proxy's HOST_APP_PORT).
	hostPort: number;
	// A site's containers nothing has used for this long are stopped.
	idleMs: number;
	// The agent container's limits.
	memory: string;
	cpus: string;
	// The NAME of the variable holding the model key. Never its value.
	keyEnvName: "SANDBOX_ANTHROPIC_API_KEY" | "ANTHROPIC_API_KEY";
	// The NAME of the variable holding a plain GitHub token, when it is set
	// (non-empty); null when it is not. Never its value.
	githubTokenEnvName: typeof GITHUB_TOKEN_ENV | null;
};


export const GITHUB_TOKEN_ENV = "GITHUB_TOKEN_FOR_SANDBOXES";


export const DEFAULT_HOST_PORT = 3000;
export const DEFAULT_IDLE_MS = 15 * 60 * 1000;
export const DEFAULT_MEMORY = "4g";
export const DEFAULT_CPUS = "2";




// Which variable holds the key: the same choice as providers/modal/provider.ts
// (`SANDBOX_ANTHROPIC_API_KEY || ANTHROPIC_API_KEY`). Names only in the error.
export function modelKeyEnvName(env: Record<string, string | undefined>): DockerSettings["keyEnvName"] {
	if (env.SANDBOX_ANTHROPIC_API_KEY) {
		return "SANDBOX_ANTHROPIC_API_KEY";
	}
	if (env.ANTHROPIC_API_KEY) {
		return "ANTHROPIC_API_KEY";
	}
	throw new Error("No model key is set for sandboxes: set SANDBOX_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY). It is given only to each site's proxy container, never to the container the agent runs in.");
}




// Throws one clear message per mistake; the message names the variable.
export function readDockerSettings(env: Record<string, string | undefined> = process.env): DockerSettings {


	const dockerPath = (env.DOCKER_PATH ?? "").trim() || DOCKER_PROGRAM;


	const rawRoot = (env.DOCKER_WORKSPACES ?? "").trim();
	if (!rawRoot) {
		throw new Error("DOCKER_WORKSPACES is not set. It must be an absolute folder on this machine that holds each site's files (for example /Users/you/harness-workspaces).");
	}
	if (!rawRoot.startsWith("/")) {
		throw new Error(`DOCKER_WORKSPACES must be an absolute path; it is ${JSON.stringify(rawRoot)}.`);
	}
	if (/[\s:,=]/.test(rawRoot)) {
		throw new Error(`DOCKER_WORKSPACES may not contain a space, ":", "," or "=" (docker reads them in a mount); it is ${JSON.stringify(rawRoot)}.`);
	}
	// "/a/b/" and "/a/./b" are the same folder as "/a/b".
	const workspacesRoot = path.resolve(rawRoot);
	if (workspacesRoot === "/") {
		throw new Error("DOCKER_WORKSPACES may not be the root folder.");
	}
	assertMountPath(workspacesRoot);


	const rawPort = (env.DOCKER_HOST_PORT ?? "").trim();
	const hostPort = rawPort === "" ? DEFAULT_HOST_PORT : Number(rawPort);
	try {
		assertPort(hostPort);
	} catch {
		throw new Error(`DOCKER_HOST_PORT must be a port number (1-65535); it is ${JSON.stringify(rawPort)}.`);
	}


	const rawIdle = (env.DOCKER_IDLE_MS ?? "").trim();
	const idleMs = rawIdle === "" ? DEFAULT_IDLE_MS : Number(rawIdle);
	if (!Number.isInteger(idleMs) || idleMs <= 0) {
		throw new Error(`DOCKER_IDLE_MS must be a whole number of milliseconds above 0; it is ${JSON.stringify(rawIdle)}.`);
	}


	const memory = (env.DOCKER_MEMORY ?? "").trim() || DEFAULT_MEMORY;
	try {
		assertMemory(memory);
	} catch {
		throw new Error(`DOCKER_MEMORY must be a size like "4g" or "512m"; it is ${JSON.stringify(memory)}.`);
	}


	const cpus = (env.DOCKER_CPUS ?? "").trim() || DEFAULT_CPUS;
	try {
		assertCpus(cpus);
	} catch {
		throw new Error(`DOCKER_CPUS must be a number above 0, like "2" or "1.5"; it is ${JSON.stringify(cpus)}.`);
	}


	const keyEnvName = modelKeyEnvName(env);


	const githubTokenEnvName = (env[GITHUB_TOKEN_ENV] ?? "").trim() ? GITHUB_TOKEN_ENV : null;


	return { dockerPath, workspacesRoot, hostPort, idleMs, memory, cpus, keyEnvName, githubTokenEnvName };


}
