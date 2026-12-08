// @/services/dev-environment/providers/modal/image.ts
//
// The image a dev environment sandbox starts from on Modal, and its main
// command. Data only: this file does not talk to Modal (the Modal provider,
// and scripts/modal-trial/image-trial.mjs, build the image from it).
//
// What is in it, and why it is there instead of being installed on first
// open as on Vercel: everything that is the same for every site. Node, git,
// the pinned opencode release, react-grab, and the supervisor. A new site's
// first open then only has to clone the site and install its packages.
//
// The paths are the ones config.ts already names (APP_DIR, TOOLS_DIR,
// HOME_DIR). They say "vercel" because that is where the dev environment
// started; here they are just folders made in the image, so the shared code
// in index.ts runs unchanged. HOME is set to HOME_DIR for the same reason:
// git's identity and opencode's config are written under it.

import { createHash } from "node:crypto";

import { APP_DIR, HOME_DIR, OPENCODE_BIN, OPENCODE_VERSION, TOOLS_DIR } from "@/services/dev-environment/config";
import { SUPERVISOR_SCRIPT } from "@/services/dev-environment/providers/modal/supervisor-script";
import type { DevCommand, DevFile } from "@/services/dev-environment/providers/types";






// Node 24, as the Vercel sandbox's "node24" runtime.
export const MODAL_IMAGE_BASE = "node:24-slim";


// Where the supervisor lives. Outside the site's folders and outside
// TOOLS_DIR, so nothing the dev environment or the coding agent does to
// those touches it.
export const MODAL_SUPERVISOR_DIR = "/opt/harness";
export const MODAL_SUPERVISOR_FILE = `${MODAL_SUPERVISOR_DIR}/supervisor.mjs`;
export const MODAL_QUEUE_DIR = `${MODAL_SUPERVISOR_DIR}/queue`;
export const MODAL_LOG_DIR = `${MODAL_SUPERVISOR_DIR}/logs`;


// The supervisor, as it travels inside a command: there is no folder of
// files to copy from, when the image is built through the SDK or when a
// sandbox is started.
const SUPERVISOR_BASE64 = Buffer.from(SUPERVISOR_SCRIPT.trimStart(), "utf8").toString("base64");


// The sandbox's own command. tini is process 1: it passes signals on and
// collects the processes a stopped server leaves behind (`next dev` starts
// others; without it they pile up as defunct entries).
//
// The supervisor is written again before it is run. A sandbox started from
// saved files has the supervisor it was saved with, so a change to it (the
// watchdog added on 2026-12-04) would otherwise never reach a site that
// already exists. If the write fails, the one that is there is run.
export const MODAL_MAIN_COMMAND = [
	"tini",
	"--",
	"sh",
	"-c",
	`(echo ${SUPERVISOR_BASE64} | base64 -d > ${MODAL_SUPERVISOR_FILE}.new && mv ${MODAL_SUPERVISOR_FILE}.new ${MODAL_SUPERVISOR_FILE}); exec node ${MODAL_SUPERVISOR_FILE}`,
];
// Where the supervisor writes its own process id as it starts. Ending that
// process ends the sandbox, and its files are saved as it does.
export const MODAL_MAIN_PID_FILE = `${MODAL_SUPERVISOR_DIR}/supervisor.pid`;




// The image, as Dockerfile lines on top of MODAL_IMAGE_BASE.
export function modalImageCommands(): string[] {


	// The supervisor travels inside a command (SUPERVISOR_BASE64 above).
	const supervisor = SUPERVISOR_BASE64;


	return [
		// git and curl for the site and for opencode's installer (which also
		// unpacks an archive); procps for the pkill / pgrep index.ts uses.
		"RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates procps tini unzip && rm -rf /var/lib/apt/lists/*",
		// pnpm and yarn, for a site whose lockfile is theirs (installDependencies).
		"RUN corepack enable",
		`RUN mkdir -p ${APP_DIR.slice(0, APP_DIR.lastIndexOf("/"))} ${TOOLS_DIR} ${HOME_DIR} ${MODAL_QUEUE_DIR} ${MODAL_LOG_DIR}`,
		`ENV HOME=${HOME_DIR}`,
		"ENV NEXT_TELEMETRY_DISABLED=1",
		// The same installer and the same pinned release as on Vercel
		// (OPENCODE_INSTALL in index.ts, which then finds it already there).
		`RUN curl -fsSL https://opencode.ai/install | bash -s -- --version ${OPENCODE_VERSION} && ${OPENCODE_BIN} --version`,
		// The selection tools, where ensureSetup looks for them.
		`RUN cd ${TOOLS_DIR} && echo '{"private":true}' > package.json && npm install --no-audit --no-fund --silent react-grab && test -f node_modules/react-grab/dist/index.global.js`,
		`RUN echo ${supervisor} | base64 -d > ${MODAL_SUPERVISOR_FILE} && node --check ${MODAL_SUPERVISOR_FILE}`,
		`WORKDIR ${APP_DIR.slice(0, APP_DIR.lastIndexOf("/"))}`,
	];


}


// Changes whenever anything that goes into the image does (the lines above,
// so also the opencode release and the supervisor). The provider names the
// published image with it, so a change builds a new image and sandboxes made
// before it keep the one they started from.
export function modalImageVersion(): string {
	return createHash("sha256").update([MODAL_IMAGE_BASE, ...modalImageCommands()].join("\n")).digest("hex").slice(0, 12);
}




// A "start this and leave it running" request for the supervisor: the file
// the provider's startCommand writes. The name sorts by time, so requests
// are started in the order they were made.
export function modalStartRequest(command: DevCommand, id: string = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`): DevFile {
	return {
		path: `${MODAL_QUEUE_DIR}/${id}.json`,
		content: JSON.stringify({ cmd: command.cmd, args: command.args ?? [], cwd: command.cwd, env: command.env ?? {} }),
	};
}
