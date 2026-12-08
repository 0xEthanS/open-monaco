// @/services/dev-environment/providers/index.ts
//
// Which service runs the dev environment's sandboxes.
//
// This is the only place that chooses; the rest of the dev environment asks
// devSandboxes() and never names a provider.
//
// There is one provider: Modal (providers/modal/provider.ts). Vercel Sandbox
// was the first, and was retired on 2026-11-26 once every site had been
// opened on Modal in production; its provider is kept, unused, in
// legacy/dev-environment-vercel/ (legacy/README.md says what bringing it
// back takes).
//
// DEV_ENV_PROVIDER chose between the two while both were here. It is no
// longer read: whatever it is set to, the answer is Modal.

import "server-only";

import { MODAL_MAIN_PID_FILE } from "@/services/dev-environment/providers/modal/image";
import type { DevNetworkAccess, DevSandbox, DevSandboxProvider, DevSavedCopy } from "@/services/dev-environment/providers/types";




export function devSandboxProviderName(): "modal" {
	return "modal";
}




// The Modal provider (and the Modal SDK with it) is loaded the first time a
// sandbox is asked for, not when this file is.
let modalReady: Promise<DevSandboxProvider> | null = null;

function modal(): Promise<DevSandboxProvider> {
	modalReady ??= import("@/services/dev-environment/providers/modal/provider").then((loaded) => loaded.modalSandboxes);
	return modalReady;
}

const modalSandboxes: DevSandboxProvider = {
	endsWithoutHeartbeats: false,
	mainPidFile: MODAL_MAIN_PID_FILE,
	open: async (repoName: string, saved?: DevSavedCopy) => (await modal()).open(repoName, saved),
	running: async (repoName: string) => (await modal()).running(repoName),
	keepAlive: async (repoName: string) => (await modal()).keepAlive(repoName),
	setNetworkAccess: async (sandbox: DevSandbox, access: DevNetworkAccess) => (await modal()).setNetworkAccess(sandbox, access),
	checkpoint: async (sandbox: DevSandbox) => (await modal()).checkpoint(sandbox),
	deleteCheckpoint: async (imageId: string) => (await modal()).deleteCheckpoint(imageId),
	remove: async (repoName: string, saved?: DevSavedCopy) => (await modal()).remove(repoName, saved),
	inspectRunning: async (sandboxName: string, script: string) => (await modal()).inspectRunning(sandboxName, script),
};




export function devSandboxes(): DevSandboxProvider {
	return modalSandboxes;
}
