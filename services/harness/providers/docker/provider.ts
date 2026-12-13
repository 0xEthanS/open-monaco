// @/services/harness/providers/docker/provider.ts
//
// The dev environment on plain Docker (the ordinary `docker` CLI): each site
// runs in containers on this machine. Chosen with DEV_ENV_PROVIDER=docker
// (providers/index.ts).
//
// A thin wrapper: the logic is in core.ts (makeDockerProvider), which this
// hands the real runner (docker-sandboxes/run.ts, shared with the sibling),
// the settings from the environment (settings.ts) and the proxy and image
// values (proxy.ts, image.ts). All are made on the first call, not when this
// file is loaded, so a missing setting is reported by the call that needs it.
//
// The setup by hand (services/harness/README.md): install Docker and start
// it, set DOCKER_WORKSPACES and SANDBOX_ANTHROPIC_API_KEY (or
// ANTHROPIC_API_KEY); for private repositories and Publish, the GitHub App
// (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY) or GITHUB_TOKEN_FOR_SANDBOXES.

import "server-only";

import { GITHUB_ORG, HOME_DIR, projectKind } from "../../config";
import { githubAppReady, mintRepoToken } from "../../git/github-app";
import { makeSbxRunner } from "../docker-sandboxes/run";
import type { DevNetworkAccess, DevSandbox, DevSandboxProvider, DevSavedCopy } from "../types";
import { type DockerProcessState, makeDockerProvider, newDockerProcessState } from "./core";
import { AGENT_DOCKERFILE, AGENT_IMAGE_TAG, AGENT_UID } from "./image";
import { ADMIN_CLIENT_SCRIPT, AGENT_TOKEN_ENV, agentEnv, HOST_PATH_PREFIX, isSandboxToken, newAdminSecret, newSandboxToken, PROXY_ADMIN_SECRET_ENV, PROXY_AGENT_ENV, PROXY_FORWARD_PORTS_ENV, PROXY_HOST_PORT_ENV, PROXY_IMAGE, PROXY_KEY_ENV, PROXY_PORT, PROXY_SCRIPT, PROXY_SCRIPT_PATH, PROXY_TOKEN_ENV, proxyEnvNames } from "./proxy";
import { readDockerSettings } from "./settings";






// The agent's --user, by number (image.ts's AGENT_USER, made with uid and
// gid AGENT_UID), so the check that it is not root needs no lookup inside
// the image.
const AGENT_UID_GID = `${AGENT_UID}:${AGENT_UID}`;


// The agent's HOME, and where its home volume is mounted: config.ts's
// HOME_DIR, which image.ts also sets as HOME (the steps write under it:
// opencode's config, Claude Code's ~/.claude). Not image.ts's AGENT_HOME,
// the user's own passwd home, which nothing writes to.
const AGENT_HOME_FOR_HARNESS = HOME_DIR;


// One per process, kept on globalThis and not in this module: `next dev`
// loads the module again after an edit, and a second set of idle timers
// would stop a site the first set cannot see being used.
const PROCESS_STATE_KEY = Symbol.for("harness.docker.processState");
function processState(): DockerProcessState {
	const holder = globalThis as unknown as Record<symbol, DockerProcessState | undefined>;
	holder[PROCESS_STATE_KEY] ??= newDockerProcessState();
	return holder[PROCESS_STATE_KEY];
}


let made: DevSandboxProvider | null = null;


function provider(): DevSandboxProvider {
	if (!made) {
		const settings = readDockerSettings();
		made = makeDockerProvider(makeSbxRunner(settings.dockerPath), settings, {
			agentImage: AGENT_IMAGE_TAG,
			agentDockerfile: AGENT_DOCKERFILE,
			agentUser: AGENT_UID_GID,
			agentHome: AGENT_HOME_FOR_HARNESS,
			proxyImage: PROXY_IMAGE,
			proxyPort: PROXY_PORT,
			proxyScriptPath: PROXY_SCRIPT_PATH,
			proxyScript: PROXY_SCRIPT,
			proxyKeyEnv: PROXY_KEY_ENV,
			proxyTokenEnv: PROXY_TOKEN_ENV,
			proxyHostPortEnv: PROXY_HOST_PORT_ENV,
			proxyAgentEnv: PROXY_AGENT_ENV,
			proxyForwardPortsEnv: PROXY_FORWARD_PORTS_ENV,
			proxyAdminSecretEnv: PROXY_ADMIN_SECRET_ENV,
			proxyAdminScript: ADMIN_CLIENT_SCRIPT,
			newSandboxToken,
			newAdminSecret,
			agentEnv,
			proxyEnvNames,
			githubOrg: GITHUB_ORG,
			githubAppReady,
			mintRepoToken: ({ repoName, write }) => mintRepoToken({ repoName, write }),
			// A folder of files has no repository: no GitHub credential at all.
			hasRepository: () => projectKind() !== "files",
			hostRoute: { prefix: HOST_PATH_PREFIX, tokenEnv: AGENT_TOKEN_ENV, isToken: isSandboxToken },
			processState: processState(),
		});
	}
	return made;
}




export const dockerContainers: DevSandboxProvider = {
	// No main command whose end ends the containers, and no session that runs
	// out: the host-side idle timer in core.ts stops them.
	endsWithoutHeartbeats: false,
	mainPidFile: null,
	open: async (repoName: string, saved?: DevSavedCopy) => provider().open(repoName, saved),
	running: async (repoName: string) => provider().running(repoName),
	keepAlive: async (repoName: string) => provider().keepAlive(repoName),
	setNetworkAccess: async (sandbox: DevSandbox, access: DevNetworkAccess) => provider().setNetworkAccess(sandbox, access),
	checkpoint: async (sandbox: DevSandbox) => provider().checkpoint(sandbox),
	deleteCheckpoint: async (imageId: string) => provider().deleteCheckpoint(imageId),
	remove: async (repoName: string, saved?: DevSavedCopy) => provider().remove(repoName, saved),
	inspectRunning: async (sandboxName: string, script: string) => provider().inspectRunning(sandboxName, script),
};
