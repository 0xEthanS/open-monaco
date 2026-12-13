// @/services/harness/steps/processes.ts
//
// Starting what isn't running in a sandbox (next dev, the proxy, opencode),
// and restarting a preview that came up broken or after a bulk change.

import "server-only";

import { PREVIEW_UNSEEN_LIMIT_MS } from "../preview/preview-idle";
import { BRIDGE_SCRIPT } from "../sandbox-scripts/bridge-script";
import {
	agentName,
	APP_DIR,
	NEXT_PORT,
	OPENCODE_BIN,
	OPENCODE_PORT,
	opencodePasswordFor,
	PREVIEW_PORT,
	PREVIEW_RESTART_ATTEMPTS,
	PREVIEW_RESTART_COOLDOWN_MS,
	projectKind,
	TOOLS_DIR,
} from "../config";
import { AXE_CORE_VERSION, OPENCODE_INSTALL, PREVIEW_RESTART_MARKER } from "../constants";
import { FRESH_STYLES_FILE, FRESH_STYLES_SCRIPT } from "../sandbox-scripts/fresh-styles-script";
import { devSandboxes } from "../providers";
import type { DevSandbox } from "../providers/types";
import { PROXY_SCRIPT } from "../sandbox-scripts/proxy-script";
import { noteEvent } from "./sandbox";
import { writeOpencodeConfig } from "./setup";
import { sh, shOrThrow } from "./shell";






// ============================================
// 3. Start whatever isn't running (idempotent)
//    Processes don't survive a stop/resume. They are started with
//    startCommand (a detached command); shell backgrounding proved unreliable.
// ============================================
async function startNextDev(sandbox: DevSandbox) {
	// Loaded into the dev server so a stylesheet change always shows
	// (fresh-styles-script.ts says why). Written here, every time: the dev
	// server would not start if the file it is told to load were missing.
	const freshStyles = `${TOOLS_DIR}/${FRESH_STYLES_FILE}`;
	await sandbox.writeFiles([{ path: freshStyles, content: FRESH_STYLES_SCRIPT }]);
	await sandbox.startCommand({
		cmd: "npm",
		args: ["run", "dev"],
		cwd: APP_DIR,
		env: { PORT: String(NEXT_PORT), NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: `--require ${freshStyles}` },
	});
}


export async function ensureProcesses(sandbox: DevSandbox) {


	// A folder of files (HARNESS_PROJECT=files) has nothing to run: no dev
	// server, so no preview proxy, and Claude Code (the only agent it can
	// have, see ensureSetup) needs no server either.
	if (projectKind() === "files") {
		return;
	}


	// Refresh the tool scripts every time so code changes reach existing envs.
	await sandbox.writeFiles([
		{ path: `${TOOLS_DIR}/proxy.mjs`, content: PROXY_SCRIPT },
		{ path: `${TOOLS_DIR}/bridge.js`, content: BRIDGE_SCRIPT },
	]);


	const password = opencodePasswordFor(sandbox.name);


	const running = await sh(sandbox, [
		// A site without a .gitignore would count its installed packages and
		// build output as unpublished changes (and Discard would delete them,
		// Publish would push them). Ignore them in this clone only:
		// .git/info/exclude is local and never committed. It only hides
		// untracked files, so a lockfile the repo does track is unaffected;
		// package-lock.json is listed for repos without one, where the
		// install step creates it.
		`for p in node_modules/ .next/ next-env.d.ts package-lock.json; do grep -qxF "$p" ${APP_DIR}/.git/info/exclude 2>/dev/null || echo "$p" >> ${APP_DIR}/.git/info/exclude; done`,
		`code() { curl -s -o /dev/null -m 3 -w "%{http_code}" "$@"; }`,
		`echo "next=$(code http://localhost:${NEXT_PORT}/_next/static/)"`,
		`echo "proxy=$(code http://localhost:${PREVIEW_PORT}/__harness/bridge.js)"`,
		`echo "opencode=$(code -u opencode:${password} http://localhost:${OPENCODE_PORT}/global/health)"`,
		// The Accessibility Audit's checker (see "Page tools" in bridge-script.ts).
		`echo "axe=$(test -f ${TOOLS_DIR}/node_modules/axe-core/axe.min.js && echo 200 || echo 000)"`,
		// Whether the proxy that is running knows to serve it: one started
		// before the audit existed answers 404 for a file that is there.
		`echo "proxyaxe=$(code http://localhost:${PREVIEW_PORT}/__harness/axe.js)"`,
	].join("\n"));
	const isUp = (key: string) => {
		const match = running.stdout.match(new RegExp(`${key}=(\\d+)`));
		return Boolean(match && match[1] !== "000");
	};
	console.log("---------- Dev Env Processes: ", running.stdout.replace(/\n/g, " "));


	if (!isUp("next")) {
		await startNextDev(sandbox);
	}


	// axe-core, for the Accessibility Audit. Sandboxes set up before the
	// audit existed do not have it, so it is put in here, once, without
	// holding up the open: the audit says "not ready" until it is there.
	if (!isUp("axe")) {
		await sandbox.startCommand({
			cmd: "npm",
			args: ["install", "--no-audit", "--no-fund", "--silent", `axe-core@${AXE_CORE_VERSION}`],
			cwd: TOOLS_DIR,
		});
	}


	// A proxy from before the audit: its script on disk is the new one (it
	// is refreshed above), but the process is the old one. Start it again,
	// once. The preview reconnects by itself.
	const staleProxy = isUp("proxy") && isUp("axe") && /proxyaxe=404/.test(running.stdout);
	if (staleProxy) {
		// [p]roxy: so the pattern doesn't match this script's own command line.
		await sh(sandbox, `pkill -f "[p]roxy.mjs"; sleep 1; true`);
		console.log("---------- Dev Env Proxy Restarted (new script): ", sandbox.name);
	}


	if (!isUp("proxy") || staleProxy) {
		// The proxy also ends a sandbox nobody is looking at (the watchdog in
		// proxy-script.ts), where the provider's sandboxes can end themselves.
		const mainPidFile = devSandboxes().mainPidFile;
		await sandbox.startCommand({
			cmd: "node",
			args: ["proxy.mjs"],
			cwd: TOOLS_DIR,
			...(mainPidFile ? { env: { HARNESS_WATCHDOG_PID_FILE: mainPidFile, HARNESS_WATCHDOG_LIMIT_MS: String(PREVIEW_UNSEEN_LIMIT_MS) } } : {}),
		});
	}


	// Claude Code (HARNESS_AGENT=claude-code) has no server: each run starts
	// `claude` and waits for it (steps/claude-code.ts).
	if (agentName() === "opencode" && !isUp("opencode")) {
		// A sandbox set up before the version was pinned (or before it was
		// raised) moves to the pinned release here, while opencode is down.
		// If the download fails it starts on the release it already has.
		const install = await sh(sandbox, OPENCODE_INSTALL);
		if (install.exitCode !== 0) {
			console.log("---------- Dev Env Opencode Install Error: ", install.stderr || install.stdout);
			noteEvent(sandbox, "setup", "Agent program not installed", install.stderr || install.stdout);
		}
		await writeOpencodeConfig(sandbox);
		await sandbox.startCommand({
			cmd: OPENCODE_BIN,
			args: ["serve", "--hostname", "0.0.0.0", "--port", String(OPENCODE_PORT)],
			cwd: APP_DIR,
			env: { OPENCODE_SERVER_PASSWORD: password },
		});
	}


	// Wait until each is serving. The first request to Next also triggers
	// the first compile, so the preview is warm when the iframe loads.
	await shOrThrow(sandbox, "Waiting for services", [
		// wait_for <max seconds per attempt> <curl args...>
		`wait_for() { m=$1; shift; for i in $(seq 1 90); do c=$(curl -s -o /dev/null -m $m -w "%{http_code}" "$@"); [ "$c" != "000" ] && return 0; sleep 1; done; echo "timeout: $*" >&2; return 1; }`,
		`wait_for 5 http://localhost:${PREVIEW_PORT}/__harness/bridge.js`,
		agentName() === "opencode" ? `wait_for 10 -u opencode:${password} http://localhost:${OPENCODE_PORT}/global/health` : "",
		// The first page request triggers Next's compile; allow it time.
		`wait_for 120 http://localhost:${PREVIEW_PORT}/`,
	].join("\n"));


}






// ============================================
// 3b. Restart a preview that came up broken
//     "Up" in ensureProcesses only means the port answers. A dev server can
//     answer with a server error for a reason that isn't in the code.
//     The known one: Google Fonts sometimes hands next/font/google file
//     URLs shaped /l/font?kit=..&skey=..&v=.. and the "&" breaks Turbopack
//     (Next 16.3.5), which then serves "Module not found: Can't resolve
//     '@vercel/turbopack-next/internal/font/google/font'" until it compiles
//     again from scratch. So when the home page answers 5xx and the working
//     copy has no edits (the code is what main has), restart `next dev`
//     with a clean .next, a few times if needed. If it is still broken the
//     preview is shown as it is.
// ============================================
export async function previewStatus(sandbox: DevSandbox) {
	// Straight to Next, past the proxy. The page is already compiled by now.
	const probe = await sh(sandbox, `curl -s -o /dev/null -m 120 -w "%{http_code}" http://localhost:${NEXT_PORT}/`);
	return Number(probe.stdout) || 0;
}


export async function ensurePreviewHealthy(sandbox: DevSandbox, hasLocalChanges: boolean) {


	// No preview in a folder of files (HARNESS_PROJECT=files).
	if (projectKind() === "files") {
		return;
	}


	const status = await previewStatus(sandbox);
	if (status > 0 && status < 500) {
		return;
	}


	// With edits in the working copy the error is most likely in the edits,
	// which a restart can't fix. The user sees it and can fix or discard.
	const cooldownSeconds = Math.floor(PREVIEW_RESTART_COOLDOWN_MS / 1000);
	const recent = await sh(sandbox,
		`test -f ${PREVIEW_RESTART_MARKER} && [ $(( $(date +%s) - $(stat -c %Y ${PREVIEW_RESTART_MARKER}) )) -lt ${cooldownSeconds} ] && echo yes || echo no`
	);
	const lastErrors = await sh(sandbox, `grep -h '"level":"ERROR"' ${APP_DIR}/.next/dev/logs/next-development.log 2>/dev/null | tail -3 | cut -c1-400`);
	console.log("---------- Dev Env Preview Broken (status, local changes, restarted recently): ", status, hasLocalChanges, recent.stdout, lastErrors.stdout);
	if (hasLocalChanges || recent.stdout === "yes") {
		return;
	}


	let after = status;
	let attempts = 0;
	while (attempts < PREVIEW_RESTART_ATTEMPTS && !(after > 0 && after < 500)) {
		attempts += 1;
		// [n]ext: so the pattern doesn't match this script's own command line.
		await sh(sandbox, [
			`touch ${PREVIEW_RESTART_MARKER}`,
			`pkill -f "[n]ext dev"; pkill -f "[n]ext-server"; sleep 1`,
			// Only a .next that git ignores: it is a build cache, never site code.
			`cd ${APP_DIR} && git check-ignore -q .next && rm -rf .next`,
			`true`,
		].join("\n"));
		await startNextDev(sandbox);
		await sh(sandbox, `for i in $(seq 1 90); do c=$(curl -s -o /dev/null -m 120 -w "%{http_code}" http://localhost:${NEXT_PORT}/); [ "$c" != "000" ] && exit 0; sleep 1; done; exit 1`);
		after = await previewStatus(sandbox);
	}


	console.log("---------- Dev Env Preview Restarted (status before, after, attempts): ", status, after, attempts);


}






// ============================================
// 3c. Restart the preview after a bulk change
//     Loading an earlier version (and undoing or redoing that step) swaps
//     hundreds of files under a running dev server in one go: whole route
//     folders appear and disappear. Turbopack does not come out of that
//     reliably. Seen on a test site after a 398-file load and its undo: the
//     working copy was clean again, but the next time the dev server
//     started (from the cache it had saved in .next) it logged "route not
//     found /_not-found/page", decided node_modules had changed, and
//     full-reloaded the page every second or two, forever.
//     So after a change that large the dev server is restarted with a clean
//     .next, the same repair ensurePreviewHealthy does. It takes well under
//     a minute and only happens for these rare, large steps.
// ============================================
export const BULK_CHANGE_FILES = 50;


export async function restartPreviewClean(sandbox: DevSandbox) {

	// No dev server in a folder of files (HARNESS_PROJECT=files).
	if (projectKind() === "files") {
		return;
	}

	await sh(sandbox, [
		// [n]ext: so the pattern doesn't match this script's own command line.
		`pkill -f "[n]ext dev"; pkill -f "[n]ext-server"; sleep 1`,
		// Only a .next that git ignores: it is a build cache, never site code.
		`cd ${APP_DIR} && git check-ignore -q .next && rm -rf .next`,
		`true`,
	].join("\n"));
	await startNextDev(sandbox);
	// Back only when it answers, so the preview is reloaded onto a server
	// that is there. The first request also compiles the home page.
	await sh(sandbox, `for i in $(seq 1 90); do c=$(curl -s -o /dev/null -m 120 -w "%{http_code}" http://localhost:${NEXT_PORT}/); [ "$c" != "000" ] && exit 0; sleep 1; done; exit 1`);
	console.log("---------- Dev Env Preview Restarted After Bulk Change: ", sandbox.name);

}






// ============================================
// 3d. Where the preview is
//     A folder of files (HARNESS_PROJECT=files) has none: "" (an empty
//     address), so DevEnvironmentInfo keeps its shape and a caller that
//     checks the address before showing a frame shows nothing.
// ============================================
export function previewUrlFor(sandbox: DevSandbox) {
	return projectKind() === "files" ? "" : sandbox.domain(PREVIEW_PORT);
}
