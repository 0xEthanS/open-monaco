// @/services/harness/providers/index.ts
//
// Which service runs the dev environment's sandboxes.
//
// This is the only place that chooses; the rest of the dev environment asks
// devSandboxes() and never names a provider.
//
// DEV_ENV_PROVIDER chooses (read in config.ts, devSandboxProviderName):
//   unset or "modal":    Modal (providers/modal/provider.ts), what every site
//                        runs on.
//   "docker-sandboxes":  sandboxes on this machine with Docker Sandboxes
//                        (providers/docker-sandboxes/provider.ts). Built from
//                        Docker's documentation; not yet run against a real sbx.
//   "docker":            containers on this machine with the plain `docker`
//                        CLI (providers/docker/provider.ts). Not yet run
//                        against a real Docker; its domain() is not
//                        available yet (see providers/docker/core.ts).
// Any other value throws.
//
// Vercel Sandbox was the first provider, and was retired on 2026-11-26 once
// every site had been opened on Modal in production; its provider is kept,
// unused, in legacy/dev-environment-vercel/ (legacy/README.md says what
// bringing it back takes).

import "server-only";

import { devSandboxProviderName } from "../config";
import { MODAL_MAIN_PID_FILE } from "./modal/image";
import type { DevNetworkAccess, DevSandbox, DevSandboxProvider, DevSavedCopy } from "./types";


export { devSandboxProviderName };




// A provider whose module (and SDK) is loaded the first time a sandbox is
// asked for, not when this file is. So choosing one never loads the other.
// The two settings read without waiting are given here instead.
function loadedOnFirstUse(
	load: () => Promise<DevSandboxProvider>,
	settings: { endsWithoutHeartbeats: boolean; mainPidFile: string | null },
): DevSandboxProvider {
	let ready: Promise<DevSandboxProvider> | null = null;
	const provider = () => {
		ready ??= load();
		return ready;
	};
	return {
		endsWithoutHeartbeats: settings.endsWithoutHeartbeats,
		mainPidFile: settings.mainPidFile,
		open: async (repoName: string, saved?: DevSavedCopy) => (await provider()).open(repoName, saved),
		running: async (repoName: string) => (await provider()).running(repoName),
		keepAlive: async (repoName: string) => (await provider()).keepAlive(repoName),
		setNetworkAccess: async (sandbox: DevSandbox, access: DevNetworkAccess) => (await provider()).setNetworkAccess(sandbox, access),
		checkpoint: async (sandbox: DevSandbox) => (await provider()).checkpoint(sandbox),
		deleteCheckpoint: async (imageId: string) => (await provider()).deleteCheckpoint(imageId),
		remove: async (repoName: string, saved?: DevSavedCopy) => (await provider()).remove(repoName, saved),
		inspectRunning: async (sandboxName: string, script: string) => (await provider()).inspectRunning(sandboxName, script),
	};
}


const modalSandboxes = loadedOnFirstUse(
	() => import("./modal/provider").then((loaded) => loaded.modalSandboxes),
	{ endsWithoutHeartbeats: false, mainPidFile: MODAL_MAIN_PID_FILE },
);


// A sandbox on this machine has no main command whose end ends it, and no
// session that runs out: a host-side idle timer will stop it.
const dockerSandboxes = loadedOnFirstUse(
	() => import("./docker-sandboxes/provider").then((loaded) => loaded.dockerSandboxes),
	{ endsWithoutHeartbeats: false, mainPidFile: null },
);


// The same for plain Docker containers: a host-side idle timer stops them.
const dockerContainers = loadedOnFirstUse(
	() => import("./docker/provider").then((loaded) => loaded.dockerContainers),
	{ endsWithoutHeartbeats: false, mainPidFile: null },
);




export function devSandboxes(): DevSandboxProvider {
	const name = devSandboxProviderName();
	return name === "docker-sandboxes" ? dockerSandboxes
		: name === "docker" ? dockerContainers
		: modalSandboxes;
}
