// @/services/harness/providers/docker-sandboxes/provider.ts
//
// The dev environment on Docker Sandboxes (`sbx`): sandboxes run on this
// machine. Chosen with DEV_ENV_PROVIDER=docker-sandboxes (providers/index.ts).
//
// A thin wrapper: the logic is in core.ts (makeDockerSandboxes), which this
// hands the real sbx runner (run.ts) and the settings from the environment
// (settings.ts). Both are made on the first call, not when this file is
// loaded, so a missing setting is reported by the call that needs it.
//
// The one-time setup by hand (services/harness/README.md): install Docker's
// sbx, `sbx policy init deny-all`, `sbx secret set anthropic`, and set
// DOCKER_SANDBOX_WORKSPACES.

import "server-only";

import type { DevNetworkAccess, DevSandbox, DevSandboxProvider, DevSavedCopy } from "../types";
import { type DockerSandboxesProcessState, makeDockerSandboxes, newDockerSandboxesProcessState } from "./core";
import { makeSbxRunner } from "./run";
import { readDockerSandboxSettings } from "./settings";






// One per process, kept on globalThis and not in this module: `next dev`
// loads the module again after an edit, and a second set of idle timers
// (and keep-ups, and started commands) would stop a sandbox the first set
// cannot see being used, or leave one up that nothing can stop.
const PROCESS_STATE_KEY = Symbol.for("harness.dockerSandboxes.processState");
function processState(): DockerSandboxesProcessState {
	const holder = globalThis as unknown as Record<symbol, DockerSandboxesProcessState | undefined>;
	holder[PROCESS_STATE_KEY] ??= newDockerSandboxesProcessState();
	return holder[PROCESS_STATE_KEY];
}


let made: DevSandboxProvider | null = null;


function provider(): DevSandboxProvider {
	if (!made) {
		const settings = readDockerSandboxSettings();
		made = makeDockerSandboxes(makeSbxRunner(settings.sbxPath), settings, undefined, processState());
	}
	return made;
}




export const dockerSandboxes: DevSandboxProvider = {
	// No main command whose end ends the sandbox, and no session that runs
	// out: the host-side idle timer in core.ts stops it.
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
