// @/services/dev-environment/index.ts
//
// The dev environment: ONE sandbox per repo that plays the role of the
// developer's laptop. It holds the git working copy, `next dev` (hot
// reload), the harness proxy (preview + selection tools) and `opencode serve`
// (the coding agent). Edits are uncommitted until Publish.
//
// The sandboxes run on Modal (providers/modal/; providers/types.ts is what
// this file asks of the service). A sandbox that ends has its files saved
// and the next open starts a new one from them; its processes do not survive
// and are started again by ensureProcesses(). Until 2026-11-26 they ran on
// Vercel Sandbox (legacy/dev-environment-vercel/, MIGRATION-DEV-ENVIRONMENT.md).

import "server-only";

import { after } from "next/server";

import { BRIDGE_SCRIPT } from "@/services/dev-environment/bridge-script";
import { reportSandboxEvent } from "@/services/dev-environment/report-sandbox-event";
import { type SandboxEventKind, siteOfSandboxName } from "@/services/dev-environment/sandbox-events";
import { type RunStep, SLOW_STEP_SECONDS, slowestStep } from "@/services/dev-environment/run-steps";
import { FRESH_STYLES_FILE, FRESH_STYLES_SCRIPT } from "@/services/dev-environment/fresh-styles-script";
import { abandonOpenAgentRuns, clearSiteCheckpoint, createAgentRun, finishAgentRun, getSiteCheckpoint, saveSiteCheckpoint } from "@/lib/db/queries";
import {
	AGENT_RUN_BUDGET_MS,
	AGENT_SHELL_ALLOWED,
	APP_DIR,
	EDITABLE_PATHS,
	HOME_DIR,
	NEXT_PORT,
	OPENCODE_BIN,
	OPENCODE_MODEL,
	OPENCODE_PORT,
	OPENCODE_VERSION,
	opencodePasswordFor,
	PROTECTED_PATHS,
	PUBLISH_AUTHOR_EMAIL,
	PUBLISH_AUTHOR_NAME,
	PUBLISH_TRAILER,
	PREVIEW_PORT,
	PREVIEW_RESTART_ATTEMPTS,
	PREVIEW_RESTART_COOLDOWN_MS,
	repoUrlFor,
	RUN_LOCK_GRACE_MS,
	RUN_LOCK_STALE_MS,
	sandboxNameFor,
	SERVER_CODE_PATHS,
	TOOLS_DIR,
} from "@/services/dev-environment/config";
import { PAGE_SEO_HELPER } from "@/services/dev-environment/helpers/page-seo";
import * as timeline from "@/services/dev-environment/history";
import type { HistoryFile, HistoryShell } from "@/services/dev-environment/history";
import { RUN_GUARD_HELPER } from "@/services/dev-environment/helpers/run-guard";
import { TEXT_EDIT_HELPER } from "@/services/dev-environment/helpers/text-edit";
import { isCommitSha, loadVersionScript, VERSION_NOT_FOUND, VERSION_NOT_ON_MAIN, VERSION_OTHER_LAYOUT, versionDay } from "@/services/dev-environment/versions";
import { PROXY_SCRIPT } from "@/services/dev-environment/proxy-script";
import { devSandboxes } from "@/services/dev-environment/providers";
import { type DevSandbox, DevSandboxStuckError } from "@/services/dev-environment/providers/types";
import { PREVIEW_UNSEEN_LIMIT_MS } from "@/services/renderer/preview-idle";
import { editorMarkName, parseIdleEditorCheck, UNKNOWN_EDITOR, parseRestCheck, REST_DELAY_MS, shouldRest, shouldStopIdleEditor } from "@/services/dev-environment/rest";
import type {
	AgentRunResult,
	BlogResult,
	RunStatus,
	DevEnvironmentChanges,
	DevEnvironmentInfo,
	DevEnvironmentStartNote,
	HistoryView,
	LoadVersionResult,
	PublishResult,
	SyncResult,
	TextEditResult
} from "@/services/dev-environment/types";






// The Accessibility Audit's checker, installed into the tools folder.
const AXE_CORE_VERSION = "4.10.2";
const SETUP_MARKER = `${TOOLS_DIR}/.setup-complete`;
// Installs the pinned opencode release unless it is already the one installed.
const OPENCODE_INSTALL = `[ "$(${OPENCODE_BIN} --version 2>/dev/null)" = "${OPENCODE_VERSION}" ] || (curl -fsSL https://opencode.ai/install | bash -s -- --version ${OPENCODE_VERSION})`;
const SETUP_LOCK = `${TOOLS_DIR}/.setup.lock`;
const RUN_LOCK = `${TOOLS_DIR}/run.lock`;
// Who touched the sandbox last (see restWhenUnused).
const USE_MARK = `${TOOLS_DIR}/last-use`;
// When an editor last opened the site or sent a heartbeat (see heartbeat).
const BEAT_MARK = `${TOOLS_DIR}/last-beat`;
// The same, kept apart for each editor: one empty file per editor, named by
// its id, whose age is how long ago that editor opened the site or sent a
// heartbeat. An editor that goes idle is stopped unless ANOTHER one has shown
// itself lately, so its own file is left out (see heartbeat, and rest.ts).
// BEAT_MARK stays: the watchdogs inside the sandbox read it.
const BEAT_DIR = `${TOOLS_DIR}/beats`;
// The working copy as it was just before the current agent run (see
// saveCheckpoint). Exists only while a run is in flight or was left unfinished.
const CHECKPOINT = `${TOOLS_DIR}/checkpoint`;
const PREVIEW_RESTART_MARKER = `${TOOLS_DIR}/.preview-restarted`;
// Left in a sandbox that could not be started from the site's latest files,
// until an editor has been told (see "The recorded copy").
const START_NOTE = `${TOOLS_DIR}/start-note`;
const SESSIONS_DIR = `${TOOLS_DIR}/sessions`;


const LOCKFILES = ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"];

const MAX_DIFF_CHARS = 200_000;

const AGENT_BUSY_MESSAGE = "The agent is still working on a change. Wait for it to finish, then try again.";

const DEV_ENV_STOPPED_MESSAGE = "The dev environment is stopped. Refresh the preview to start it, then try again.";






// ============================================
// Shell helper
// ============================================
async function sh(sandbox: DevSandbox, script: string, opts: { cwd?: string; env?: Record<string, string> } = {}) {
	const result = await sandbox.runCommand({
		cmd: "bash",
		args: ["-c", script],
		cwd: opts.cwd,
		env: opts.env,
	});
	return {
		exitCode: result.exitCode,
		// trimEnd, not trim: leading whitespace is meaningful in some output
		// (`git status --porcelain` starts with " M path").
		stdout: (await result.stdout()).trimEnd(),
		stderr: (await result.stderr()).trim(),
	};
}


async function shOrThrow(sandbox: DevSandbox, label: string, script: string, opts: { cwd?: string; env?: Record<string, string> } = {}) {
	const result = await sh(sandbox, script, opts);
	if (result.exitCode !== 0) {
		throw new Error(`${label} failed (exit ${result.exitCode}): ${result.stderr || result.stdout}`.slice(0, 2000));
	}
	return result;
}






// ============================================
// 1. Get or create the sandbox
// ============================================
// The sandbox service itself is behind providers/ (providers/types.ts says
// what is asked of it; providers/modal/ is the provider). Nothing in this
// file names a provider.
export async function getDevSandbox(repoName: string) {


	// What to fall back on if the last sandbox's own files are not there
	// (see "The recorded copy" below). Not being able to read it must not
	// stop a site from opening.
	const saved = await getSiteCheckpoint(repoName).catch(() => null);


	const sandbox = await devSandboxes().open(repoName, {
		checkpointImageId: saved?.imageId ?? null,
		expectFresh: saved?.expectFresh ?? false,
	});
	sandboxRepos.set(sandbox, repoName);


	// The site did not come back as it was left. Whoever started it may be
	// an agent run or a dashboard page, so the note waits in the sandbox for
	// the next editor that opens the site (openDevEnvironment).
	if (sandbox.start === "lost" || sandbox.start === "checkpoint") {
		console.log("---------- Dev Env Started Without Its Latest Files (sandbox, from, copy recorded at): ", sandbox.name, sandbox.start, saved?.savedAt ?? null);
		noteEvent(repoName, "setup", "Started without its latest files", { from: sandbox.start, copyRecordedAt: saved?.savedAt ?? null });
		const note: DevEnvironmentStartNote = {
			kind: sandbox.start,
			savedAt: sandbox.start === "checkpoint" && saved ? saved.savedAt.toISOString() : null,
		};
		await sandbox.writeFiles([{ path: START_NOTE, content: JSON.stringify(note) }]).catch(() => undefined);
	}


	return sandbox;


}


// Look the sandbox up WITHOUT waking it. getDevSandbox() resumes a stopped
// sandbox (a new billed session), which is right for open / agent / publish
// but not for a heartbeat, a stop or a read. Returns null when there is no
// sandbox yet or its session isn't running.
async function getRunningSandbox(repoName: string) {
	const sandbox = await devSandboxes().running(repoName);
	if (sandbox) {
		sandboxRepos.set(sandbox, repoName);
	}
	return sandbox ? { sandbox } : null;
}






// ============================================
// The recorded copy: a second copy of a site's unpublished work
// ============================================
// A site's unpublished work lives in its sandbox. When the sandbox ends the
// sandbox service saves its files, and the next open starts from them: that
// is the first copy, and on Modal it rests on an experimental feature. If
// that save fails or is gone, the work would be gone with it.
//
// So the dev environment also asks for a copy itself (the provider's
// checkpoint: an ordinary snapshot of the running sandbox) and records which
// image it is in the database (SiteCheckpoint). getDevSandbox hands that to
// the provider on every open, and the provider starts from it only when the
// first copy is definitely not there.
//
// When one is taken:
//   - after anything that changes the site has finished (releaseRunLock:
//     an agent run, a direct edit, Publish, Discard, a blog or SEO save),
//     once the answer has gone out, and at most once per RECORD_COPY_EVERY_MS
//     for a site;
//   - before the server stops a sandbox itself (an editor gone idle, Stop).
// A sandbox that Modal ends (its idle limit, its 24 hours) gets no copy at
// that moment: the last one taken is what there is.
//
// A site has one recorded copy: the one a new copy replaces is deleted, and
// the one there is kept until then, however long the site is left alone.
// Two copies taken at the same moment by two server processes can leave one
// image behind that nothing points at; it costs storage only.
//
// Taking a copy never fails or delays the change it follows.
//
// Tried on Modal by scripts/modal-trial/copy-trial.ts (results beside it): a
// copy of a site with its packages installed took 2.8 s, the next 0.7 s; an
// open started from the last sandbox's own files, from the copy when those
// were gone, and said "lost" when both were; deleting the image a running
// sandbox was started from did it no harm. Not tried: with the preview's
// servers running, and through these functions and the database.
const RECORD_COPY_EVERY_MS = 5 * 60 * 1000;


// Which site each sandbox object belongs to (set where one is fetched), so
// code that is only handed the sandbox can record a copy for the right site.
const sandboxRepos = new WeakMap<DevSandbox, string>();


// A failure the harness logs and carries on from is also kept as a sandbox
// event, for the admin's dashboard (sandbox-events.ts). Called beside the
// log line, never in place of it. `site` is the sandbox, the site's name,
// or null where neither is to hand. It never throws and nothing waits for it.
function noteEvent(site: DevSandbox | string | null, kind: SandboxEventKind, source: string, detail?: unknown) {
	try {
		const repoName = site === null ? siteOfSandboxName(null)
			: typeof site === "string" ? site
			: sandboxRepos.get(site) ?? siteOfSandboxName(site.name);
		reportSandboxEvent(repoName, kind, source, detail);
	} catch {
		// Reporting is never what fails.
	}
}


async function recordCopy(sandbox: DevSandbox, { force = false }: { force?: boolean } = {}) {


	const repoName = sandboxRepos.get(sandbox);
	if (!repoName) {
		return;
	}


	try {


		const last = await getSiteCheckpoint(repoName);
		if (!force && last?.imageId && Date.now() - last.savedAt.getTime() < RECORD_COPY_EVERY_MS) {
			return;
		}


		const started = Date.now();
		const { imageId } = await devSandboxes().checkpoint(sandbox);
		await saveSiteCheckpoint({ repoName, imageId });
		console.log("---------- Dev Env Copy Recorded (sandbox, image, ms): ", sandbox.name, imageId, Date.now() - started);


		// Only once the new one is recorded, so there is never none.
		if (last?.imageId && last.imageId !== imageId) {
			await devSandboxes().deleteCheckpoint(last.imageId)
				.catch((error) => {
					console.log("---------- Dev Env Replaced Copy Not Deleted: ", sandbox.name, last.imageId, String(error).slice(0, 300));
					noteEvent(sandbox, "copy", "Replaced copy not deleted", error);
				});
		}


	} catch (error) {
		// Not fatal: the files the sandbox saves as it ends are still there.
		console.log("---------- Dev Env Copy Not Recorded: ", sandbox.name, String(error).slice(0, 300));
		noteEvent(sandbox, "copy", "Copy not recorded", error);
	}


}


// After the answer has gone out, so nobody waits for it. Where there is no
// request to run after (a script), no copy is taken.
function recordCopySoon(sandbox: DevSandbox) {
	try {
		after(() => recordCopy(sandbox));
	} catch {
		// No request around this call: leave it.
	}
}


// The note getDevSandbox left, for the editor. Read once: it is removed as
// it is read, so only the first editor to open the site is told.
async function takeStartNote(sandbox: DevSandbox): Promise<DevEnvironmentStartNote | null> {
	const read = await sh(sandbox, `cat ${START_NOTE} 2>/dev/null && rm -f ${START_NOTE}`).catch(() => null);
	if (!read?.stdout) {
		return null;
	}
	try {
		const note = JSON.parse(read.stdout) as DevEnvironmentStartNote;
		return note.kind === "lost" || note.kind === "checkpoint" ? note : null;
	} catch {
		return null;
	}
}


// A sandbox that already exists does not pick up a changed allowlist by
// itself. Re-apply the egress policy on open so changes reach it.
async function applyNetworkPolicy(sandbox: DevSandbox, repoName: string) {
	await devSandboxes().setNetworkAccess(sandbox, { repoName });


}






// ============================================
// 2. One-time setup (clone, install, tools)
//    Guarded by a marker file instead of onCreate, so a setup that died
//    halfway is finished on the next open rather than left broken.
// ============================================
async function ensureSetup(sandbox: DevSandbox, repoName: string) {


	const marker = await sh(sandbox, `test -f ${SETUP_MARKER} && echo yes || echo no`);
	if (marker.stdout === "yes") {
		return;
	}


	// Only one request sets up; others wait for the marker.
	const lock = await sh(sandbox, `mkdir -p ${TOOLS_DIR} && mkdir ${SETUP_LOCK} 2>/dev/null && echo got || echo busy`);
	if (lock.stdout !== "got") {
		await shOrThrow(
			sandbox,
			"Waiting for setup",
			`for i in $(seq 1 280); do test -f ${SETUP_MARKER} && exit 0; sleep 1; done; exit 1`
		);
		return;
	}


	try {


		console.log("---------- Dev Env Setup: ", sandbox.name);


		// git identity only; credentials are injected by the network policy
		await shOrThrow(sandbox, "git config", [
			`git config --global user.name "${PUBLISH_AUTHOR_NAME}"`,
			`git config --global user.email "${PUBLISH_AUTHOR_EMAIL}"`,
		].join(" && "));


		await shOrThrow(
			sandbox,
			"git clone",
			`test -d ${APP_DIR}/.git || git clone -q ${repoUrlFor(repoName)} ${APP_DIR}`
		);


		await installDependencies(sandbox);


		// Selection tools live outside the repo so they never show up in git.
		await shOrThrow(
			sandbox,
			"Install react-grab",
			`cd ${TOOLS_DIR} && (test -f package.json || echo '{"private":true}' > package.json) && npm install --no-audit --no-fund --silent react-grab && test -f node_modules/react-grab/dist/index.global.js`
		);


		await shOrThrow(
			sandbox,
			"Install opencode",
			`${OPENCODE_INSTALL} && ${OPENCODE_BIN} --version`
		);


		await writeOpencodeConfig(sandbox);


		await sh(sandbox, `mkdir -p ${SESSIONS_DIR} && touch ${SETUP_MARKER}`);


	} finally {


		await sh(sandbox, `rmdir ${SETUP_LOCK} 2>/dev/null || true`);


	}


}


// opencode's config. Written during setup, and again whenever opencode is
// (re)started, so a sandbox set up before a model change picks up the new
// model instead of keeping the one it was created with.
// The real key is injected by the firewall; opencode only needs a value.
async function writeOpencodeConfig(sandbox: DevSandbox) {
	await sandbox.writeFiles([{
		path: `${HOME_DIR}/.config/opencode/opencode.json`,
		content: JSON.stringify({
			$schema: "https://opencode.ai/config.json",
			enabled_providers: ["anthropic"],
			provider: {
				anthropic: {
					options: { apiKey: "injected-by-sandbox-firewall" },
					models: { [OPENCODE_MODEL.modelID]: {} },
				},
			},
			model: `${OPENCODE_MODEL.providerID}/${OPENCODE_MODEL.modelID}`,
			// The agent's question tool waits for an answer, and nobody is
			// there to give one: a run that asked "which page?" held the site's
			// lock until the request died. Denied, the agent says what it needs
			// in its reply instead, and the chat relays that to the user.
			//
			// The rest narrows the agent to UI edits (see EDITABLE_PATHS in
			// config.ts). For a pattern list, the last matching rule wins.
			// These make the agent decline out-of-scope work; the boundary
			// itself is restoreProtectedPaths, which undoes it regardless.
			permission: {
				question: "deny",
				webfetch: "deny",
				websearch: "deny",
				external_directory: "deny",
				edit: {
					"*": "deny",
					...Object.fromEntries(EDITABLE_PATHS.map((root) => [`${root}/**`, "allow"])),
					...Object.fromEntries(SERVER_CODE_PATHS.flatMap((root) => [[root, "deny"], [`${root}/**`, "deny"]])),
					...Object.fromEntries(PROTECTED_PATHS.flatMap((root) => [[root, "deny"], [`${root}/**`, "deny"]])),
				},
				bash: {
					"*": "deny",
					...Object.fromEntries(AGENT_SHELL_ALLOWED.map((pattern) => [pattern, "allow"])),
				},
			},
			autoupdate: false,
		}, null, 2),
	}]);
}


// Install with the repo's own lockfile so the working tree stays clean.
async function installDependencies(sandbox: DevSandbox) {
	await shOrThrow(sandbox, "Install dependencies", [
		`cd ${APP_DIR}`,
		`if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --silent || (npm install --no-audit --no-fund --silent && git checkout -- package-lock.json);`,
		`elif [ -f pnpm-lock.yaml ]; then corepack pnpm install --frozen-lockfile;`,
		`elif [ -f yarn.lock ]; then corepack yarn install --frozen-lockfile;`,
		`else npm install --no-audit --no-fund --silent; fi`,
	].join("\n"));
}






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


	if (!isUp("opencode")) {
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
		`wait_for 10 -u opencode:${password} http://localhost:${OPENCODE_PORT}/global/health`,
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
async function previewStatus(sandbox: DevSandbox) {
	// Straight to Next, past the proxy. The page is already compiled by now.
	const probe = await sh(sandbox, `curl -s -o /dev/null -m 120 -w "%{http_code}" http://localhost:${NEXT_PORT}/`);
	return Number(probe.stdout) || 0;
}


async function ensurePreviewHealthy(sandbox: DevSandbox, hasLocalChanges: boolean) {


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
const BULK_CHANGE_FILES = 50;


async function restartPreviewClean(sandbox: DevSandbox) {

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
// 4. Open: the single entry point the preview uses
// ============================================
export async function openDevEnvironment(repoName: string, editor?: unknown): Promise<DevEnvironmentInfo> {


	const started = Date.now();
	const timings: Record<string, number> = {};
	const mark = (step: string) => { timings[step] = Date.now() - started; };


	const sandbox = await getDevSandbox(repoName);
	mark("get");


	try {
		return await openSteps(sandbox, repoName, editor, started, timings);
	} catch (error) {
		await stopIfStuck(sandbox, repoName, error);
		throw error;
	}


}


// An open that failed because the sandbox stopped answering (a file write or
// a command that never came back, DevSandboxStuckError): stop the sandbox,
// when this open is what started it. Whatever is stuck inside would otherwise
// hold it up: on 2026-12-03 a write hung during an open, before the servers
// were started, and the sandbox ran for its whole 24 hours with nothing in
// it. Its files are saved as it ends, and the next open starts from them.
//
// One that was already running is left alone: someone else may be working in
// it, and its own watchdogs are there (the proxy's, and the supervisor's).
async function stopIfStuck(sandbox: DevSandbox, repoName: string, error: unknown) {
	if (!(error instanceof DevSandboxStuckError) || sandbox.start === "running") {
		return;
	}
	console.log("---------- Dev Env Stopped (its open got no answer): ", sandbox.name, error.message);
	noteEvent(repoName, "setup", "Open got no answer, sandbox stopped", error);
	await sandbox.stop().catch((stopError) => {
		console.log("---------- Dev Env Stop Error (after an open that got no answer): ", sandbox.name, stopError);
	});
}


async function openSteps(sandbox: DevSandbox, repoName: string, editor: unknown, started: number, timings: Record<string, number>): Promise<DevEnvironmentInfo> {


	const mark = (step: string) => { timings[step] = Date.now() - started; };


	// An editor is opening this sandbox: a dashboard page that used it a
	// moment ago must not stop it now (restWhenUnused), and the preview is
	// not being served yet to tell it so.
	// And an editor is here now: another editor going idle must not stop
	// the sandbox under this one (heartbeat, BEAT_MARK and this editor's
	// own mark in BEAT_DIR).
	// Not being able to write them does not stop the open; a write that
	// never came back does (stopIfStuck).
	await sandbox.writeFiles([
		{ path: USE_MARK, content: `open-${crypto.randomUUID()}` },
		{ path: BEAT_MARK, content: String(Date.now()) },
		{ path: `${BEAT_DIR}/${editorMarkName(editor)}`, content: String(Date.now()) },
	]).catch((error) => {
		if (error instanceof DevSandboxStuckError) {
			throw error;
		}
	});


	await applyNetworkPolicy(sandbox, repoName);
	mark("policy");


	await ensureSetup(sandbox, repoName);
	mark("setup");


	await ensureProcesses(sandbox);
	mark("processes");


	const sync = await syncWithMain(sandbox).catch((error): SyncResult => ({
		status: "error",
		message: error instanceof Error ? error.message : String(error),
	}));
	mark("sync");


	const changes = await listChangedFiles(sandbox);
	mark("changes");


	// After the sync, so it judges the code the user is about to see.
	await ensurePreviewHealthy(sandbox, changes.length > 0);
	mark("health");


	console.log("---------- Dev Env Open (ms, cumulative): ", timings);


	// Last, so a note is only used up by an open that reaches the editor.
	const startNote = await takeStartNote(sandbox);


	return {
		sandboxName: sandbox.name,
		previewUrl: sandbox.domain(PREVIEW_PORT),
		changedFiles: changes,
		sync,
		...(startNote ? { startNote } : {}),
	};


}


// Keep a RUNNING sandbox alive; never wake a stopped one (only open does
// that, because it also restarts the processes). extendTimeout ADDS to the
// time left, so top the session back up to SESSION_TIMEOUT_MS instead of
// adding a fixed amount per beat -- otherwise every beat banks extra time and
// the sandbox outlives the tab by far more than the session timeout.
//
// idle: the editor has had no activity for its idle limit and says so, once,
// in place of a heartbeat. Where a sandbox ends by itself without heartbeats
// that needs nothing done. Where it does not (Modal), this is what stops it:
// unless ANOTHER editor has shown itself lately (BEAT_DIR: every open and
// every heartbeat touches the file named after its editor, and the idle
// editor's own is left out) or something is changing the site (the run lock).
//
// Its own is left out because it is always recent: heartbeats come every
// four minutes until the editor goes idle, so the last one is about four
// minutes old when it says so. While one mark stood for every editor
// (BEAT_MARK alone, until 2026-12-04) that counted as "another editor
// lately", and an editor left on screen was never stopped.
//
// editor: the id the editor sent with the call (editorMarkName in rest.ts).
export async function heartbeat(repoName: string, { idle = false, editor }: { idle?: boolean; editor?: unknown } = {}) {


	const provider = devSandboxes();


	if (provider.endsWithoutHeartbeats) {
		// Nothing to do for an idle editor: it has stopped sending heartbeats,
		// and that is what ends the sandbox.
		return idle ? { running: true } : provider.keepAlive(repoName);
	}


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return { running: false };
	}


	// A file name and a shell word: letters, digits and dashes only.
	const own = editorMarkName(editor);


	if (!idle) {
		await sh(running.sandbox, `mkdir -p ${BEAT_DIR} && touch ${BEAT_DIR}/${own} ${BEAT_MARK}`);
		return { running: true };
	}


	// An editor without an id shares its mark with every other one without:
	// nothing is left out for it ("-" is no editor's name), as before ids.
	const leaveOut = own === UNKNOWN_EDITOR ? "-" : own;


	// The newest mark that is not this editor's own. No other mark at all is
	// "nobody else, ever". A sandbox from before the marks were kept apart
	// has no BEAT_DIR until its next open or heartbeat: the one mark is read
	// there, as it used to be. Marks older than a day are cleared on the way.
	const seen = await sh(running.sandbox, [
		`if [ -d ${BEAT_DIR} ]; then newest=$(find ${BEAT_DIR} -type f ! -name "${leaveOut}" -printf "%T@\\n" 2>/dev/null | sort -n | tail -1 | cut -d. -f1); else newest=$(stat -c %Y ${BEAT_MARK} 2>/dev/null); fi`,
		`[ -z "$newest" ] && newest=0`,
		`echo "beat=$(( $(date +%s) - newest ))"`,
		`echo "lock=$([ -d ${RUN_LOCK} ] && echo held || echo free)"`,
		`find ${BEAT_DIR} -type f -mmin +1440 -delete 2>/dev/null || true`,
	].join("\n"));
	if (!shouldStopIdleEditor(parseIdleEditorCheck(seen.stdout))) {
		return { running: true };
	}


	console.log("---------- Dev Env Rested (its editor went idle): ", running.sandbox.name);
	// Nobody is waiting: take the recorded copy before the sandbox goes.
	await recordCopy(running.sandbox, { force: true });
	await running.sandbox.stop();
	return { running: false };


}


export async function stopDevEnvironment(repoName: string) {
	// Already stopped (or never created): nothing to do, and don't wake it.
	const running = await getRunningSandbox(repoName);
	if (!running) {
		return;
	}
	await recordCopy(running.sandbox, { force: true });
	await running.sandbox.stop();
}






// ============================================
// 5. Git workflow: sync, changes, publish, discard
// ============================================
// Both reads below run `git status` with --no-optional-locks. A plain status
// quietly rewrites git's index (to refresh it) and holds the index lock
// while it does. These reads now happen alongside changes (the Photos page
// re-reads its list while an Undo may be clicked), and a change that finds
// the lock taken fails. With the flag, status only reads.
async function listChangedFiles(sandbox: DevSandbox) {
	const status = await shOrThrow(sandbox, "git status", `cd ${APP_DIR} && git --no-optional-locks status --porcelain=v1 -uall`);
	return status.stdout
		.split("\n")
		.filter(Boolean)
		.map((line) => line.slice(3).replace(/^"|"$/g, ""));
}





// ============================================
// Protected paths
// ============================================
// What the agent must not change (config.ts): everything outside
// EDITABLE_PATHS, plus SERVER_CODE_PATHS and PROTECTED_PATHS inside them.
// This is enforced here rather than asked of the agent: after every run, and
// again before every publish, whatever changed outside the rule is put back
// to what HEAD has. Publish checks again because a run can leave something
// behind that writes later. Gitignored files are left alone; git never
// publishes those anyway.
function isUnder(name: string, roots: string[]) {
	return roots.some((root) => name === root || name.startsWith(`${root}/`));
}


function isProtected(file: string) {
	// A staged rename is listed as "old -> new"; either side counts.
	return file.split(" -> ").some((name) =>
		isUnder(name, PROTECTED_PATHS) || isUnder(name, SERVER_CODE_PATHS) || !isUnder(name, EDITABLE_PATHS)
	);
}


// For use inside single quotes in a shell script.
function shellQuote(value: string) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}


async function restoreProtectedPaths(sandbox: DevSandbox) {

	const touched = (await listChangedFiles(sandbox)).filter(isProtected);
	if (touched.length === 0) {
		return [];
	}

	console.log("---------- Protected Paths Restored: ", touched);

	// File by file: unstage, restore if tracked (checkout fails harmlessly
	// for a new file), then remove if new.
	const names = [...new Set(touched.flatMap((file) => file.split(" -> ")))].filter(isProtected);
	await shOrThrow(sandbox, "restore protected paths", [
		`cd ${APP_DIR}`,
		...names.flatMap((name) => [
			`git reset -q -- ${shellQuote(name)} 2>/dev/null || true`,
			`git checkout -q HEAD -- ${shellQuote(name)} 2>/dev/null || true`,
			`git clean -fdq -- ${shellQuote(name)}`,
		]),
	].join("\n"));

	// Anything still listed could not be put back; fail loudly rather than
	// let it be published.
	const remaining = (await listChangedFiles(sandbox)).filter(isProtected);
	if (remaining.length > 0) {
		throw new Error(`Could not restore protected files: ${remaining.join(", ")}`.slice(0, 2000));
	}

	return touched;

}




// ---- Pre-publish check ----
// Does the site, with the unpublished changes, still type-check and build?
// Run in a throwaway copy of the working copy (TOOLS_DIR/publish-check), so
// the build can't disturb the dev server's own .next: the files as they are
// now, plus node_modules hard-linked rather than copied.
//
// Only what would fail the deploy is checked. Lint is left out: a lint error
// already on main would otherwise block every publish. The build is tried
// twice, because a build can fail for reasons outside the code (a font or
// network hiccup).
//
// A site with no build script is not checked.
async function checkBeforePublish(sandbox: DevSandbox): Promise<{ ok: true } | { ok: false; step: "typecheck" | "build"; detail: string }> {


	const dir = `${TOOLS_DIR}/publish-check`;
	const result = await sh(sandbox, [
		`cd ${APP_DIR}`,
		`node -e "process.exit(require('./package.json').scripts?.build ? 0 : 1)" 2>/dev/null || { echo SKIP; exit 0; }`,
		`rm -rf ${dir} ${dir}.index ${dir}.log && mkdir -p ${dir}`,
		// -p keeps the index's timestamp, so git still sees a same-size edit
		// made in the second it last looked (see readHistory in history.ts).
		`cp -p .git/index ${dir}.index && GIT_INDEX_FILE=${dir}.index git add -A && TREE=$(GIT_INDEX_FILE=${dir}.index git write-tree); rm -f ${dir}.index`,
		`git archive "$TREE" | tar -x -C ${dir}`,
		`cp -al node_modules ${dir}/node_modules`,
		`cd ${dir}`,
		`if [ -f tsconfig.json ]; then npx --no-install tsc --noEmit --incremental false > ${dir}.log 2>&1 || { echo FAIL-typecheck; exit 0; }; fi`,
		`export NEXT_TELEMETRY_DISABLED=1`,
		`npm run build > ${dir}.log 2>&1 || npm run build > ${dir}.log 2>&1 || { echo FAIL-build; exit 0; }`,
		`echo PASS`,
	].join("\n"));


	const verdict = result.stdout.split("\n").pop() ?? "";
	//console.log("---------- Dev Env Publish Check: ", verdict);
	if (verdict === "PASS" || verdict === "SKIP") {
		await sh(sandbox, `rm -rf ${dir} ${dir}.log`);
		return { ok: true };
	}
	if (verdict !== "FAIL-typecheck" && verdict !== "FAIL-build") {
		// The check itself could not run (copy failed, out of disk). Say so
		// rather than publish unchecked.
		await sh(sandbox, `rm -rf ${dir} ${dir}.log`);
		throw new Error(`The pre-publish check could not run: ${result.stderr || result.stdout}`.slice(0, 1000));
	}


	// The first lines that look like errors, with the copy's path taken out.
	const log = await sh(sandbox, `grep -iE "error|failed|cannot|not found" ${dir}.log | head -6 | cut -c1-240; rm -rf ${dir} ${dir}.log`);
	console.log("---------- Dev Env Publish Check Failed: ", verdict, log.stdout);
	noteEvent(sandbox, "publish", "Publish check failed", `${verdict}: ${log.stdout.slice(-400)}`);
	return {
		ok: false,
		step: verdict === "FAIL-typecheck" ? "typecheck" : "build",
		detail: log.stdout.split(`${dir}/`).join("").replace(/\s+/g, " ").trim() || "no error text was captured",
	};


}


// Pull main into the working copy, like `git pull` on a laptop. Uncommitted
// work is kept. If main changed a file the user also changed, nothing is
// touched and the conflict is reported instead.
export async function syncWithMain(sandbox: DevSandbox): Promise<SyncResult> {


	await shOrThrow(sandbox, "git fetch", `cd ${APP_DIR} && git fetch -q origin main`);


	const ahead = await sh(sandbox, `cd ${APP_DIR} && git rev-list --count origin/main..HEAD`);
	if (ahead.stdout !== "0") {
		return { status: "diverged", message: "The working copy has local commits that are not on main." };
	}


	const upstream = await shOrThrow(sandbox, "git diff upstream", `cd ${APP_DIR} && git diff --name-only HEAD origin/main`);
	const upstreamFiles = upstream.stdout.split("\n").filter(Boolean);
	if (upstreamFiles.length === 0) {
		return { status: "up-to-date" };
	}


	const localFiles = await listChangedFiles(sandbox);
	const overlapping = upstreamFiles.filter((file) => localFiles.includes(file));
	if (overlapping.length > 0) {
		return {
			status: "conflict",
			files: overlapping,
			message: "main has updates to files with unpublished changes. Publish or discard them to pick up main.",
		};
	}


	await shOrThrow(sandbox, "git merge", [
		`cd ${APP_DIR}`,
		// Clear intent-to-add entries left by getChanges before stashing.
		"git reset -q",
		localFiles.length > 0 ? "git stash push -q -u" : "true",
		"git merge -q --ff-only origin/main",
		localFiles.length > 0 ? "git stash pop -q" : "true",
	].join(" && "));


	if (upstreamFiles.some((file) => LOCKFILES.includes(file))) {
		await installDependencies(sandbox);
	}


	// The undo steps were recorded on the old main (see resetHistory).
	await historySafe(() => resetHistory(sandbox));


	return { status: "updated", files: upstreamFiles };


}


export async function getChanges(repoName: string): Promise<DevEnvironmentChanges> {


	// A read must not wake a stopped sandbox. The chat page opens the
	// environment before this is reachable, so it is normally running.
	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	const files = await listChangedFiles(sandbox);


	// Mark untracked files intent-to-add so they show up in the diff. This
	// only touches the index; syncWithMain/publish/discard reset it.
	const diff = files.length === 0
		? { stdout: "" }
		: await shOrThrow(
			sandbox,
			"git diff",
			`cd ${APP_DIR} && git ls-files -o --exclude-standard -z | xargs -0 -r git add -N && git diff HEAD`
		);


	return {
		files,
		diff: diff.stdout.length > MAX_DIFF_CHARS ? `${diff.stdout.slice(0, MAX_DIFF_CHARS)}\n… diff truncated …` : diff.stdout,
	};


}


// Commit everything and push straight to main -- the equivalent of
// `git push` on a laptop, which hands over to the Vercel CI/CD pipeline.
export async function publish(repoName: string, message: string): Promise<PublishResult> {


	const sandbox = await getDevSandbox(repoName);


	// Take the agent's run lock so we never commit half-finished edits, and
	// so no agent run starts while the commit/push is in flight.
	if (!(await acquireRunLock(sandbox, "publish"))) {
		throw new Error(AGENT_BUSY_MESSAGE);
	}


	try {


		const sync = await syncWithMain(sandbox);
		if (sync.status === "conflict" || sync.status === "diverged") {
			throw new Error(sync.message ?? "Could not sync with main before publishing.");
		}


		// Backstop: nothing outside the editable part of the site reaches
		// main, whatever changed it.
		const heldBack = await restoreProtectedPaths(sandbox);



		const files = await listChangedFiles(sandbox);
		const heldBackNote = (heldBack.length > 0
			? ` ${heldBack.length} change(s) outside the editable part of the site were not published and were undone: ${heldBack.slice(0, 8).join(", ")}${heldBack.length > 8 ? "…" : ""}.`
			: "")
		if (files.length === 0) {
			return { published: false, message: `Nothing to publish.${heldBackNote}` };
		}


		// A new page still showing its starter hero's placeholder line must
		// not reach main either: that line would be live, in the menu and
		// open to search engines. A site not set up for the page helper has
		// no such pages, and a helper that fails does not block a publish.
		const starters = await runHelper<{ pages: { path: string; title: string }[] }>(sandbox, PAGE_SEO_HELPER, "starters")
			.catch(() => null);
		if (starters?.ok && starters.pages.length > 0) {
			const names = starters.pages.slice(0, 5).map((page) => `"${page.title}" (${page.path})`).join(", ");
			const more = starters.pages.length > 5 ? ` and ${starters.pages.length - 5} more` : "";
			const several = starters.pages.length > 1;
			throw new Error(`Nothing was published: ${names}${more} still ${several ? "have" : "has"} the starter text a new page comes with. Replace it in the editor or delete the ${several ? "pages" : "page"}, then publish again.`);
		}


		// A change that doesn't build must not reach main: main deploys.
		const check = await checkBeforePublish(sandbox);
		if (!check.ok) {
			throw new Error(`These changes can't be published yet: the site ${check.step === "typecheck" ? "has a code error" : "doesn't build"} with them. Nothing was published. Ask for the problem to be fixed, or discard the changes. Details: ${check.detail}`.slice(0, 1500));
		}


		await shOrThrow(sandbox, "git add", `cd ${APP_DIR} && git add -A`);


		// No shell: the message is passed as a single argument.
		const commit = await sandbox.runCommand({
			cmd: "git",
			// The trailer marks the commit as a publish (see PUBLISH_TRAILER).
			args: ["commit", "-q", "-m", `${message.trim() || "Update from Harness"}\n\n${PUBLISH_TRAILER}`],
			cwd: APP_DIR,
		});
		if (commit.exitCode !== 0) {
			throw new Error(`git commit failed: ${await commit.stderr()}`);
		}


		// The sandbox can normally only read its repository. Let it push for
		// the length of this one command (the provider's setNetworkAccess).
		await devSandboxes().setNetworkAccess(sandbox, { repoName, allowPush: true });
		let push: Awaited<ReturnType<typeof sh>>;
		try {
			push = await sh(sandbox, `cd ${APP_DIR} && git push -q origin HEAD:main`);
		} finally {
			await devSandboxes().setNetworkAccess(sandbox, { repoName })
				.catch((error) => {
					console.log("---------- Dev Env Push Access Not Removed: ", error);
					noteEvent(sandbox, "publish", "Push access not removed", error);
				});
		}
		if (push.exitCode !== 0) {
			// Undo the local commit so the changes go back to being unpublished.
			await sh(sandbox, `cd ${APP_DIR} && git reset -q --soft HEAD~1 && git reset -q`);
			throw new Error(`git push failed: ${push.stderr}`.slice(0, 2000));
		}


		const sha = await sh(sandbox, `cd ${APP_DIR} && git rev-parse --short HEAD`);

		return { published: true, sha: sha.stdout, files, message: `Published ${files.length} file(s) to main.${heldBackNote}` };


	} finally {
		await releaseRunLock(sandbox);
	}


}


export async function discard(
	repoName: string,
	// false: the discard is not an undo step (fixDoctorFinding's own clean-up).
	{ record = true }: { record?: boolean } = {}
) {


	const sandbox = await getDevSandbox(repoName);


	// Same lock as publish: don't wipe files the agent is in the middle of writing.
	if (!(await acquireRunLock(sandbox, "discard"))) {
		throw new Error(AGENT_BUSY_MESSAGE);
	}


	try {
		// A discard is a step on the timeline, so it can be undone.
		if (record) {
			await historySafe(() => alignHistory(sandbox));
		}
		// node_modules etc. are gitignored, so `clean -fd` (no -x) leaves them.
		await shOrThrow(sandbox, "git discard", `cd ${APP_DIR} && git reset -q --hard && git clean -fdq`);
		if (record) {
			await historySafe(() => recordHistoryStep(sandbox, { label: "Discard changes", kind: "discard" }));
		}
	} finally {
		await releaseRunLock(sandbox);
	}

	return { discarded: true };


}






// ============================================
// 6. The coding agent (opencode) running in place
// ============================================
async function acquireRunLock(sandbox: DevSandbox, owner: string) {
	const take = () => sh(sandbox, `mkdir ${RUN_LOCK} 2>/dev/null && echo got || echo busy`);


	let result = await take();
	if (!result.stdout.endsWith("got")) {
		// Held. Before reporting "busy", check the holder is really alive.
		const lock = await readRunLock(sandbox);
		if (lock && !(await runLockIsDead(sandbox, lock))) {
			return false;
		}
		if (lock) {
			await reclaimRunLock(sandbox, lock);
		}
		result = await take();
		if (!result.stdout.endsWith("got")) {
			return false;
		}
	}


	await sandbox.writeFiles([{ path: `${RUN_LOCK}/owner`, content: owner }]);
	return true;
}


// Who holds the run lock and for how long, or null when it is free.
async function readRunLock(sandbox: DevSandbox) {
	const result = await sh(sandbox, `[ -d ${RUN_LOCK} ] && echo "$(( $(date +%s) - $(stat -c %Y ${RUN_LOCK}) )) $(cat ${RUN_LOCK}/owner 2>/dev/null)"`);
	if (!result.stdout) {
		return null;
	}
	const [age, ...owner] = result.stdout.split(" ");
	return { ageSeconds: Number(age) || 0, owner: owner.join(" ") };
}


// Publish, Discard, undo / redo ("history"), a direct text edit ("edit"),
// blog writes and Stop & restore hold the lock without an agent session
// behind them. Every other owner is an agent run (a chat id).
function isAgentLockOwner(owner: string) {
	return owner !== "publish" && owner !== "discard" && owner !== "history" && owner !== "edit" && owner !== "stop" && !owner.startsWith("blog:");
}


// A lock is only as good as the request that took it. If that request was
// killed (platform timeout, crash) its cleanup never ran, and the lock used
// to block the site for RUN_LOCK_STALE_MS. So ask the agent server: a lock
// held for an agent run only counts while the agent is working, and only
// within the run budget. One small HTTP request, made only when someone
// finds the lock held.
async function runLockIsDead(sandbox: DevSandbox, lock: { ageSeconds: number; owner: string }) {
	const ageMs = lock.ageSeconds * 1000;
	if (ageMs > RUN_LOCK_STALE_MS) {
		return true;
	}
	if (ageMs < RUN_LOCK_GRACE_MS) {
		return false;
	}
	if (lock.owner === "stop") {
		return true;
	}
	if (!isAgentLockOwner(lock.owner)) {
		return false;
	}
	// Only a clear "nothing is working" frees the lock early. If the agent
	// server could not be asked (null), the run is assumed to be alive:
	// guessing "dead" would stop a live run and undo its edits.
	if ((await agentIsBusy(sandbox)) === false) {
		return true;
	}
	// Still working (or unknown), but past the budget: its request can no
	// longer be alive.
	return ageMs > AGENT_RUN_BUDGET_MS + RUN_LOCK_GRACE_MS;
}


// Clear a dead lock: stop whatever the agent is still doing and undo the
// unfinished run's edits, so the next holder starts from a known state.
async function reclaimRunLock(sandbox: DevSandbox, lock: { ageSeconds: number; owner: string }) {
	console.log("---------- Dev Env Run Lock Reclaimed (owner, age seconds): ", lock.owner, lock.ageSeconds);
	if (isAgentLockOwner(lock.owner) || lock.owner === "stop") {
		await stopAgent(sandbox);
		await restoreCheckpoint(sandbox).catch((error) => {
			console.log("---------- Checkpoint Restore Error: ", error);
			noteEvent(sandbox, "copy", "Checkpoint not restored", error);
		});
	}
	await sh(sandbox, `rm -rf ${RUN_LOCK}`);
}


// With an owner, the lock is only removed if that owner still holds it: a
// run that was stopped or reclaimed must not release its successor's lock.
//
// Whatever held the lock may have changed the site, and has now finished:
// this is where a recorded copy is asked for (see "The recorded copy").
async function releaseRunLock(sandbox: DevSandbox, owner?: string) {
	if (owner === undefined) {
		await sh(sandbox, `rm -rf ${RUN_LOCK}`);
	} else {
		await sh(sandbox, `[ "$(cat ${RUN_LOCK}/owner 2>/dev/null)" = "${owner.replace(/[^a-zA-Z0-9:_-]/g, "")}" ] && rm -rf ${RUN_LOCK}; true`);
	}
	recordCopySoon(sandbox);
}


// ---- Checkpoint: the working copy just before an agent run ----
// Everything git can see (tracked edits, staged changes, untracked files),
// stored as tree objects in the repo's own object store. Saving it does not
// touch the working copy or the index. Restoring puts files, index and HEAD
// back exactly, even if the agent committed. Ignored files (node_modules,
// .next) are left alone both ways.
async function saveCheckpoint(sandbox: DevSandbox) {
	await shOrThrow(sandbox, "Save checkpoint", [
		`cd ${APP_DIR}`,
		// -p: see readHistory in history.ts.
		`cp -p .git/index ${CHECKPOINT}.index`,
		`GIT_INDEX_FILE=${CHECKPOINT}.index git add -A`,
		`echo "$(git rev-parse HEAD) $(GIT_INDEX_FILE=${CHECKPOINT}.index git write-tree) $(git write-tree)" > ${CHECKPOINT}`,
		`rm -f ${CHECKPOINT}.index`,
	].join(" && "));
}


// true if there was a checkpoint and the working copy is back to it.
async function restoreCheckpoint(sandbox: DevSandbox) {
	const result = await sh(sandbox, [
		`cd ${APP_DIR}`,
		`test -f ${CHECKPOINT} || { echo none; exit 0; }`,
		`read HEAD_SHA TREE INDEX_TREE < ${CHECKPOINT}`,
		`git reset -q --soft "$HEAD_SHA" && git read-tree "$INDEX_TREE" && git clean -fdq && git restore --source="$TREE" --worktree -- . && rm -f ${CHECKPOINT} && echo restored`,
	].join("\n"));
	if (result.stdout.endsWith("none")) {
		return false;
	}
	if (!result.stdout.endsWith("restored")) {
		throw new Error(`Could not restore the working copy: ${result.stderr || result.stdout}`.slice(0, 1000));
	}
	console.log("---------- Dev Env Checkpoint Restored ----------");
	return true;
}


// ---- History: undo and redo ----
// The timeline itself is in ./history.ts, which knows nothing about the
// sandbox (so it can be tested against a plain git repository). These bind
// it to one: where the working copy is and how to run a command there.
function historyShell(sandbox: DevSandbox): HistoryShell {
	return {
		appDir: APP_DIR,
		toolsDir: TOOLS_DIR,
		run: (script) => sh(sandbox, script),
		writeFile: (path, content) => sandbox.writeFiles([{ path, content }]),
	};
}


const readHistory = (sandbox: DevSandbox, options: { snapshot: boolean }) => timeline.readHistory(historyShell(sandbox), options);
const alignHistory = (sandbox: DevSandbox) => timeline.alignHistory(historyShell(sandbox));
const recordHistoryStep = (sandbox: DevSandbox, step: Parameters<typeof timeline.recordHistoryStep>[1]) => timeline.recordHistoryStep(historyShell(sandbox), step);
const resetHistory = (sandbox: DevSandbox) => timeline.resetHistory(historyShell(sandbox));
const { emptyHistory, historyView } = timeline;


async function historySafe<T>(work: () => Promise<T>): Promise<T | null> {
	try {
		return await work();
	} catch (error) {
		console.log("---------- Dev Env History Error: ", error);
		noteEvent(null, "harness", "Undo history error", error);
		return null;
	}
}


// What an agent session has to be told before its next run: the undos,
// redos and discards since its last one. Its memory of the files is out of
// date after any of them. A session's first run is told nothing.
async function historyNote(sandbox: DevSandbox, chatId: string, history: HistoryFile) {
	const file = `${SESSIONS_DIR}/${chatId.replace(/[^a-zA-Z0-9-]/g, "")}.history-seen`;
	const seen = await sh(sandbox, `mkdir -p ${SESSIONS_DIR}; SEEN=$(cat ${file} 2>/dev/null); echo ${history.seq} > ${file}; echo "$SEEN"`);
	if (!/^\d+$/.test(seen.stdout)) {
		return null;
	}
	return timeline.historyNoteText(history, Number(seen.stdout));
}


// ---- The agent server's state ----
// Small requests with their own timeout: these must never hang a caller.
// true or false when the agent server answered; null when it could not be
// asked (unreachable, timed out, an error status, an answer in another shape).
async function agentIsBusy(sandbox: DevSandbox): Promise<boolean | null> {
	try {
		const response = await opencodeFetch(sandbox, "/session/status", { signal: AbortSignal.timeout(10_000) });
		if (!response.ok) {
			return null;
		}
		const sessions = (await response.json()) as Record<string, { type?: string }> | null;
		if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) {
			return null;
		}
		return Object.values(sessions).some((session) => Boolean(session?.type) && session.type !== "idle");
	} catch {
		return null;
	}
}


// Reject every pending question and abort every working session. Returns
// the ids of the sessions it aborted.
async function stopAgent(sandbox: DevSandbox) {
	const aborted: string[] = [];
	const quick = () => AbortSignal.timeout(10_000);
	try {
		const questions = await opencodeFetch(sandbox, "/question", { signal: quick() });
		if (questions.ok) {
			for (const question of (await questions.json()) as { id: string }[]) {
				await opencodeFetch(sandbox, `/question/${question.id}/reject`, { method: "POST", signal: quick() }).catch(() => null);
			}
		}
		const status = await opencodeFetch(sandbox, "/session/status", { signal: quick() });
		if (status.ok) {
			for (const [id, session] of Object.entries((await status.json()) as Record<string, { type?: string }>)) {
				if (session?.type && session.type !== "idle") {
					await opencodeFetch(sandbox, `/session/${id}/abort`, { method: "POST", signal: quick() }).catch(() => null);
					aborted.push(id);
				}
			}
		}
	} catch (error) {
		console.log("---------- Dev Env Stop Agent Error: ", error);
		noteEvent(sandbox, "agent", "Agent could not be stopped", error);
	}
	//console.log("---------- Dev Env Agent Stopped (sessions): ", aborted);
	return aborted;
}


async function opencodeFetch(sandbox: DevSandbox, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}) {
	const auth = Buffer.from(`opencode:${opencodePasswordFor(sandbox.name)}`).toString("base64");
	const response = await fetch(`${sandbox.domain(OPENCODE_PORT)}${path}`, {
		method: init.method ?? "GET",
		headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
		body: init.body === undefined ? undefined : JSON.stringify(init.body),
		signal: init.signal,
	});
	return response;
}


// opencode answers a server-side failure with only a reference
// ({"message":"Unexpected server error...","ref":"err_..."}); the real error is
// in its log inside the sandbox. Look the reference up there so the failure
// that reaches our logs says what actually went wrong.
async function opencodeErrorCause(sandbox: DevSandbox, body: string) {
	const ref = /"ref":"(err_[A-Za-z0-9]+)"/.exec(body)?.[1];
	if (!ref) {
		return null;
	}
	const line = await sh(
		sandbox,
		`grep -h "ref=${ref}" ${HOME_DIR}/.local/share/opencode/log/*.log 2>/dev/null | tail -1`
	).catch(() => null);
	const error = /error="((?:[^"\\]|\\.)*)"/.exec(line?.stdout ?? "")?.[1];
	return error ? `${error} (${ref})` : null;
}


// opencode writes one assistant message per model step, each with its own
// cost, so a run's real cost is the sum over the messages it added. Returns
// every assistant message in the session as id -> cost (USD).
async function listSessionCosts(sandbox: DevSandbox, sessionId: string) {
	const response = await opencodeFetch(sandbox, `/session/${sessionId}/message`);
	if (!response.ok) {
		throw new Error(`opencode message list failed: ${response.status}`);
	}
	const messages = (await response.json()) as { info?: { id?: string; role?: string; cost?: number } }[];
	const costs = new Map<string, number>();
	for (const { info } of messages) {
		if (info?.id && info.role === "assistant") {
			costs.set(info.id, info.cost ?? 0);
		}
	}
	return costs;
}


// Each chat keeps its own opencode session (like a Claude Code session), so
// follow-up messages carry the agent's context. The mapping lives on the
// sandbox filesystem and survives snapshots.
async function getOrCreateSession(sandbox: DevSandbox, chatId: string) {


	const file = `${SESSIONS_DIR}/${chatId.replace(/[^a-zA-Z0-9-]/g, "")}`;


	const existing = await sh(sandbox, `cat ${file} 2>/dev/null`);
	if (existing.stdout) {
		const check = await opencodeFetch(sandbox, `/session/${existing.stdout}`);
		if (check.ok) {
			return existing.stdout;
		}
	}


	const created = await opencodeFetch(sandbox, "/session", { method: "POST", body: { title: `chat ${chatId}` } });
	if (!created.ok) {
		throw new Error(`opencode session create failed: ${created.status} ${await created.text()}`);
	}
	const session = (await created.json()) as { id: string };


	await sandbox.writeFiles([{ path: file, content: session.id }]);


	return session.id;


}


export async function runAgent(
	{
		repoName,
		chatId,
		prompt,
		userId,
		guard = true,
		history,
	}: {
		repoName: string;
		chatId: string;
		prompt: string;
		// The undo step a finished run becomes: what the user asked for, and
		// the chat tool call that asked. false: the run is not a step.
		history?: { label: string; ref?: string } | false;
		// Who asked for the run, for the run record. Optional.
		userId?: string;
		// Check the site after the run and undo the run if it broke something
		// (helpers/run-guard.ts). Callers with checks of their own turn it off.
		guard?: boolean;
	}
): Promise<AgentRunResult> {


	const startedAt = Date.now();


	const sandbox = await getDevSandbox(repoName);


	await ensureSetup(sandbox, repoName);


	await ensureProcesses(sandbox);


	// What the lock file holds for this run (same cleaning as the session file).
	const lockOwner = chatId.replace(/[^a-zA-Z0-9-]/g, "");


	if (!(await acquireRunLock(sandbox, lockOwner))) {
		const lock = await readRunLock(sandbox).catch(() => null);
		await recordRun(() => createAgentRun({
			repoName,
			chatId,
			userId,
			outcome: "busy",
			detail: lock ? `Lock held by ${lock.owner || "unknown"} for ${lock.ageSeconds}s` : "Lock held",
		}));
		return { status: "busy", summary: "", changedFiles: await listChangedFiles(sandbox) };
	}


	// We hold the lock, so any earlier run of this site still marked as
	// running never finished.
	await recordRun(() => abandonOpenAgentRuns({ repoName, outcome: "abandoned", detail: "The request ended before the run did" }));
	const runId = await recordRun(() => createAgentRun({ repoName, chatId, userId, outcome: "running" }));


	let restored = false;
	let outcome: "done" | "timeout" | "cancelled" | "failed" | "reverted" = "failed";
	let detail: string | undefined;
	let cost: number | undefined;
	// The run's longest tool call, for the run record (run-steps.ts).
	// (Asserted, not annotated: it is set inside a function, which the
	// type-checker does not follow, and would otherwise read as always null.)
	let slowest = null as RunStep | null;
	let readSlowest: (() => Promise<void>) | null = null;
	let changedFiles: string[] | undefined;


	try {


		// Start from the latest main where possible; a conflict just means the
		// agent works on the current working copy.
		const sync = await syncWithMain(sandbox).catch((): SyncResult => ({ status: "error" }));
		console.log("---------- Dev Env Sync: ", sync);


		// What to go back to if the run is stopped, times out or fails. A run
		// still goes ahead without one; it just can't be undone.
		await saveCheckpoint(sandbox).catch((error) => {
			console.log("---------- Checkpoint Save Error: ", error);
			noteEvent(sandbox, "copy", "Checkpoint not saved", error);
		});
		// Kept here as well: Stop & restore uses the file up, and this run may
		// need to go back to it once more (see "cancelled" below).
		const checkpoint = (await sh(sandbox, `cat ${CHECKPOINT}`).catch(() => null))?.stdout.trim() || null;


		// Undo / redo: the timeline's current step is the site as it is now.
		const aligned = history === false ? null : await historySafe(() => alignHistory(sandbox));


		// How the site is doing before the run, for the run guard to compare
		// against afterwards. null: the guard could not run, so this run is
		// not judged.
		const before = guard ? await runGuard<GuardBefore>(sandbox, "before", { port: NEXT_PORT }) : null;


		const sessionId = await getOrCreateSession(sandbox, chatId);


		// Anything undone, redone or discarded since this session's last run.
		const note = aligned ? await historySafe(() => historyNote(sandbox, chatId, aligned.history)) : null;
		//console.log("---------- Dev Env History Note: ", note);


		// What the session had cost before this run (null if it can't be read).
		const costsBefore = await listSessionCosts(sandbox, sessionId).catch(() => null);
		// The run's real cost: every assistant message added since costsBefore.
		// Falls back to the final message's own cost if the list can't be read.
		// The same list also says how long each tool call took. Read once
		// the run has ended, however it ended; never fails a run.
		readSlowest = async () => {
			if (!costsBefore) {
				return;
			}
			const response = await opencodeFetch(sandbox, `/session/${sessionId}/message`);
			if (response.ok) {
				slowest = slowestStep(await response.json(), costsBefore);
			}
		};
		const runCost = async (fallback?: number) => {
			const costsAfter = costsBefore ? await listSessionCosts(sandbox, sessionId).catch(() => null) : null;
			if (!costsBefore || !costsAfter) {
				return fallback;
			}
			let total = 0;
			for (const [id, messageCost] of costsAfter) {
				if (!costsBefore.has(id)) {
					total += messageCost;
				}
			}
			return total;
		};


		// A stop that lands while the run is still getting ready (the steps
		// above take a few seconds) finds no agent to stop. It takes the lock
		// away, so check before starting the agent: without this the agent
		// started after the stop and the change landed anyway.
		const lockBeforeStart = await readRunLock(sandbox);
		if (!lockBeforeStart || lockBeforeStart.owner !== lockOwner) {
			// Nobody else has started since: the checkpoint is this run's and
			// has nothing left to undo.
			if (!lockBeforeStart) {
				await sh(sandbox, `rm -f ${CHECKPOINT}`);
			}
			outcome = "cancelled";
			detail = "Stopped by the user before the agent started";
			console.log("---------- Dev Env Run Cancelled Before Start: ", repoName, chatId);
			return { status: "cancelled", summary: "", changedFiles: await listChangedFiles(sandbox), cost };
		}


		// The agent call returns when the agent is done. It gets a deadline of
		// its own: without one, a run that never returns holds this request
		// until the platform kills it, and then no cleanup runs.
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), AGENT_RUN_BUDGET_MS);
		let response: Response | null = null;
		try {
			response = await opencodeFetch(sandbox, `/session/${sessionId}/message`, {
				method: "POST",
				body: {
					model: OPENCODE_MODEL,
					parts: [{ type: "text", text: note ? `${note}\n\n${prompt}` : prompt }],
				},
				signal: deadline.signal,
			});
		} catch (error) {
			if (!deadline.signal.aborted) {
				throw error;
			}
		} finally {
			clearTimeout(timer);
		}


		// Stop & restore takes the lock away from a run it stops. If it isn't
		// ours any more, the working copy has already been put back.
		const lock = await readRunLock(sandbox);
		if (!lock || lock.owner !== lockOwner) {
			// The stop can also land in the moment between the check above
			// and the agent starting. The agent then ran after the working
			// copy was put back, so put it back again. Only when nobody holds
			// the lock: a newer run's work must not be undone.
			if (!lock && checkpoint) {
				await stopAgent(sandbox).catch(() => []);
				await sandbox.writeFiles([{ path: CHECKPOINT, content: `${checkpoint}\n` }]);
				await restoreCheckpoint(sandbox).catch((error) => {
			console.log("---------- Checkpoint Restore Error: ", error);
			noteEvent(sandbox, "copy", "Checkpoint not restored", error);
		});
			}
			outcome = "cancelled";
			detail = "Stopped by the user";
			cost = await runCost();
			return { status: "cancelled", summary: "", changedFiles: await listChangedFiles(sandbox), cost };
		}


		if (!response) {
			// Over budget: stop the agent and undo what it had done so far.
			await stopAgent(sandbox);
			await restoreCheckpoint(sandbox);
			outcome = "timeout";
			detail = `Stopped after ${Math.round(AGENT_RUN_BUDGET_MS / 1000)}s`;
			cost = await runCost();
			console.log("---------- Dev Env Run Timed Out: ", repoName, chatId);
			return { status: "timeout", summary: "", changedFiles: await listChangedFiles(sandbox), cost };
		}


		if (!response.ok) {
			const body = await response.text();
			const cause = await opencodeErrorCause(sandbox, body);
			throw new Error(`opencode message failed: ${response.status} ${cause ?? body}`.slice(0, 2000));
		}


		const result = (await response.json()) as {
			parts?: { type: string; text?: string; content?: string }[];
			info?: { cost?: number; tokens?: { total?: number } };
		};


		cost = await runCost(result.info?.cost);
		console.log("---------- Dev Env Run Cost (USD): ", cost);


		const summary = (result.parts ?? [])
			.filter((part) => part.type === "text")
			.map((part) => part.text ?? part.content ?? "")
			.join("")
			.trim();


		// Put back anything the agent changed under a protected path before
		// reporting what changed.
		const revertedFiles = await restoreProtectedPaths(sandbox);
		restored = true;


		// Run guard: did this run break the site? Compared with how it was
		// before, so a problem that was already there is not blamed on the
		// run. A broken change is undone here, so the user never sits looking
		// at a preview that stopped working. It only runs while there is time
		// left in the request: if the platform kills the request, nothing
		// after this point happens at all.
		const timeLeft = RUN_GUARD_DEADLINE_MS - (Date.now() - startedAt);
		if (before && timeLeft > RUN_GUARD_MIN_MS) {
			const verdict = await Promise.race([
				runGuard<GuardAfter>(sandbox, "after", { port: NEXT_PORT, before }),
				new Promise<null>((resolve) => setTimeout(() => resolve(null), timeLeft)),
			]);
			// Lint findings are logged, not acted on. A run was undone for
			// "react/no-unescaped-entities": two apostrophes in new page text.
			// The site type-checked and loaded; nothing was broken. Only the
			// type-check and a page that stops loading undo a run (the same
			// line the pre-publish check draws).
			const lintFindings = verdict ? verdict.reasons.filter(isLintFinding) : [];
			if (lintFindings.length > 0) {
				console.log("---------- Dev Env Run Lint Findings (not undone): ", repoName, lintFindings);
			}
			const breakages = verdict ? verdict.reasons.filter((reason) => !isLintFinding(reason)) : [];
			if (verdict && breakages.length > 0) {
				console.log("---------- Dev Env Run Undone (guard): ", repoName, breakages);
				// The guard's own undo; the checkpoint is the fallback.
				const undone = await runGuard<{ restored: string[] }>(sandbox, "undo", { tree: before.tree });
				if (!undone) {
					await restoreCheckpoint(sandbox);
				}
				await sh(sandbox, `rm -f ${CHECKPOINT}`);
				outcome = "reverted";
				detail = [...breakages, ...verdict.details.filter((entry) => !entry.startsWith("Lint errors in "))].join("\n").slice(0, 2000);
				return {
					status: "reverted",
					summary,
					changedFiles: await listChangedFiles(sandbox),
					cost,
					reasons: breakages,
				};
			}
		}


		// The run stands: it becomes a step the user can undo (nothing is
		// recorded if it changed no file).
		// Whether the run changed any file: false only when the timeline
		// says so outright (the agent declined, or had nothing to do).
		let changed: boolean | undefined;
		if (history !== false) {
			const recorded = await historySafe(() => recordHistoryStep(sandbox, {
				label: history?.label || "Change",
				kind: "change",
				ref: history?.ref,
				chatId,
			}));
			changed = recorded !== false;
			// The assistant may have added or removed an image.
		}


		// The run stands, so there is nothing to roll back to any more.
		await sh(sandbox, `rm -f ${CHECKPOINT}`);


		changedFiles = await listChangedFiles(sandbox);
		outcome = "done";


		return {
			status: "done",
			summary,
			changedFiles,
			changed,
			revertedFiles,
			cost,
			tokens: result.info?.tokens?.total,
		};


	} catch (error) {


		detail = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
		// A failed run must not leave half a change in the preview.
		await restoreCheckpoint(sandbox).catch((restoreError) => {
			console.log("---------- Checkpoint Restore Error: ", restoreError);
			noteEvent(sandbox, "copy", "Checkpoint not restored", restoreError);
		});
		throw error;


	} finally {


		// A run that failed part-way may still have touched protected paths.
		if (!restored) {
			await restoreProtectedPaths(sandbox).catch((error) => {
				console.log("---------- Protected Paths Restore Error: ", error);
				noteEvent(sandbox, "harness", "Protected files not restored", error);
			});
		}


		await releaseRunLock(sandbox, lockOwner);


		if (runId) {
			await readSlowest?.().catch((error) => console.log("---------- Dev Env Slowest Step Not Read: ", String(error).slice(0, 200)));
			if (slowest && slowest.seconds >= SLOW_STEP_SECONDS) {
				console.log("---------- Dev Env Slow Step (sandbox, step): ", sandbox.name, slowest);
				noteEvent(sandbox, "agent", "Slow step in a run", `${slowest.tool} took ${slowest.seconds}s: ${slowest.what}`);
			}
			await recordRun(() => finishAgentRun({ id: runId, outcome, detail, costUsd: cost, changedFiles, slowestStep: slowest }));
		}


	}


}


// ---- Run guard (helpers/run-guard.ts) ----
// "before" records the working copy and whether it type-checks and its home
// page loads; "after" reports every check the run made worse; "undo" puts
// the working copy back to the recorded tree.
type GuardBefore = { tree: string; typecheck: string; home: number };
type GuardAfter = { tree: string; changedFiles: string[]; reasons: string[]; details: string[] };

// The helper words its lint findings "Lint reports new errors in <file> ...".
function isLintFinding(reason: string) {
	return reason.startsWith("Lint reports new errors in ");
}

// The guard must be finished this long after the run started (the chat
// route allows 300s), and is skipped when less than RUN_GUARD_MIN_MS is left.
const RUN_GUARD_DEADLINE_MS = 285 * 1000;
const RUN_GUARD_MIN_MS = 15 * 1000;


// null when the helper could not run or reported an error: the guard is a
// safety net, and a net that failed to open must not fail the run.
async function runGuard<T>(sandbox: DevSandbox, command: "before" | "after" | "undo", payload: unknown): Promise<T | null> {
	try {
		const result = await runHelper<T>(sandbox, RUN_GUARD_HELPER, command, payload);
		if (!result.ok) {
			console.log("---------- Dev Env Run Guard Error: ", command, result);
			noteEvent(sandbox, "agent", "Run guard did not run", { command, result });
			return null;
		}
		return result as T;
	} catch (error) {
		console.log("---------- Dev Env Run Guard Error: ", command, error);
		noteEvent(sandbox, "agent", "Run guard did not run", `${command}: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}


// Run records are for the admin's view of what happened. Writing one must
// never fail a run, so errors are logged and swallowed.
async function recordRun<T>(write: () => Promise<T>): Promise<T | null> {
	try {
		return await write();
	} catch (error) {
		console.log("---------- Agent Run Record Error: ", error);
		return null;
	}
}


// ============================================
// Rebuild: throw the environment away
// ============================================
// The last resort, for when the sandbox itself is broken (not just a stuck
// run: Stop & restore covers that). Deletes the site's sandbox. The next
// open creates a new one from main: clone, install, start, about 1-2 min.
// Everything unpublished in the old working copy is lost.
export async function rebuildDevEnvironment(repoName: string) {


	// A session in flight is ended first, not left running (the provider's remove).
	// The recorded copy is thrown away with it, and the next start from
	// nothing is marked as expected (see "The recorded copy").
	const saved = await getSiteCheckpoint(repoName).catch(() => null);
	const removed = await devSandboxes().remove(repoName, { checkpointImageId: saved?.imageId ?? null });
	if (removed.existed || saved) {
		await clearSiteCheckpoint(repoName).catch((error) => {
			console.log("---------- Dev Env Recorded Copy Not Cleared: ", repoName, error);
			noteEvent(repoName, "copy", "Recorded copy not cleared", error);
		});
	}
	if (!removed.existed) {
		return { existed: false };
	}
	console.log("---------- Dev Env Rebuilt (sandbox deleted): ", sandboxNameFor(repoName));


	await recordRun(() => abandonOpenAgentRuns({ repoName, outcome: "abandoned", detail: "The environment was rebuilt" }));


	return { existed: true };


}






// ============================================
// Run status: is the site busy right now?
// ============================================
// What the chat page asks before letting the user send a change or publish.
// It reads the lock and, for a lock that looks old, checks that its holder
// is alive (same rule as acquireRunLock), so a dead lock never shows as
// busy. It never wakes a stopped sandbox: nothing can be running in one.
export async function getRunStatus(repoName: string): Promise<RunStatus> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return { busy: false };
	}


	const lock = await readRunLock(running.sandbox);
	if (!lock || (await runLockIsDead(running.sandbox, lock))) {
		return { busy: false };
	}


	const activity = lock.owner === "publish" || lock.owner === "discard" || lock.owner === "history" || lock.owner === "edit" || lock.owner === "stop"
		? lock.owner
		: lock.owner.startsWith("blog:") ? "blog" : "change";
	return { busy: true, activity, seconds: lock.ageSeconds };


}






// ============================================
// Undo and redo
// ============================================
// The site's timeline for the actions bar: whether there is a step to undo
// or redo and what each is called. It never wakes a stopped sandbox.
export async function getHistory(repoName: string): Promise<HistoryView> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return historyView(emptyHistory(), null);
	}


	const { history, headTree } = await readHistory(running.sandbox, { snapshot: false });
	return historyView(history, headTree);


}


// One step back or forward. Puts the working copy back to how that step
// recorded it; the preview hot-reloads. Nothing is committed or pushed, and
// no agent runs. Holds the run lock, so it never overlaps a change, a
// publish or a discard.
export async function stepHistory(repoName: string, direction: "undo" | "redo"): Promise<HistoryView> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	if (!(await acquireRunLock(sandbox, "history"))) {
		throw new Error("Something else is changing this site right now. Wait for it to finish, then try again.");
	}


	try {


		// The run guard's own restore: only the files that differ are
		// touched (so the dev server reloads just those), and it checks the
		// result is exactly the recorded step.
		const { history, headTree, moved, restored } = await timeline.stepTimeline(
			historyShell(sandbox),
			direction,
			async (tree) => (await runGuard<{ restored: string[] }>(sandbox, "undo", { tree }))?.restored ?? null
		);
		if (!moved) {
			return historyView(history, headTree);
		}
		if (restored.some((file) => LOCKFILES.includes(file))) {
			await installDependencies(sandbox);
		}
		console.log("---------- Dev Env History (direction, step, files): ", direction, moved.label, restored.length);
		// The step may have been an upload (the Photos page's list is cached).
		// A step that large is a loaded version being undone or redone:
		// see "Restart the preview after a bulk change".
		if (restored.length >= BULK_CHANGE_FILES) {
			await restartPreviewClean(sandbox);
		}


		return historyView(history, headTree);


	} finally {


		await releaseRunLock(sandbox);


	}


}






// ============================================
// Version history: load an earlier publish
// ============================================
// Makes the editable part of the working copy match an earlier commit on
// main (the "Version history" dialog; the list itself comes from GitHub, see
// services/ci-cd/lib/site-history.ts). The script is in versions.ts.
//
// It is an unpublished change: nothing is committed or pushed, and the live
// site stays as it is until the user publishes. It holds the run lock and is
// one step on the undo timeline, so Undo brings back whatever was in the
// editor before. No agent runs, so it costs no credits. It never wakes a
// stopped sandbox.
//
// Only EDITABLE_PATHS are loaded. The rest of the repo (packages, the site's
// backend code) stays at what main has now, as Publish would refuse an older
// copy of it anyway.
export async function loadSiteVersion(
	repoName: string,
	sha: string,
	// The user's time zone, for the day in the undo step's name.
	timeZone?: unknown
): Promise<LoadVersionResult> {


	if (!isCommitSha(sha)) {
		throw new Error("That version could not be found.");
	}


	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	if (!(await acquireRunLock(sandbox, "version"))) {
		throw new Error("Something else is changing this site right now. Wait for it to finish, then try again.");
	}


	try {


		// Also fetches main, so the version is there to load and the check
		// that it is one of main's commits is against main as it is now.
		const sync = await syncWithMain(sandbox);
		if (sync.status === "conflict" || sync.status === "diverged") {
			throw new Error(sync.message ?? "Could not sync with main before loading the version.");
		}


		// The working copy as it is now, as a step: what the load is rolled
		// back to if the version turns out not to run (see below).
		const aligned = await historySafe(() => alignHistory(sandbox));
		const beforeTree = aligned?.history.steps[aligned.history.pointer]?.tree ?? null;


		// What differs from main before the load, to tell how many files
		// the load itself moves.
		const before = await listChangedFiles(sandbox);


		const load = await sh(sandbox, loadVersionScript(APP_DIR, sha, EDITABLE_PATHS));
		if (load.exitCode === VERSION_NOT_FOUND || load.exitCode === VERSION_NOT_ON_MAIN) {
			throw new Error("That version could not be found in this site's history.");
		}
		if (load.exitCode === VERSION_OTHER_LAYOUT) {
			throw new Error("That version is from before this site was moved to its current layout, so it can't be loaded into the editor. Nothing was changed.");
		}
		if (load.exitCode !== 0) {
			throw new Error(`Could not load the version: ${load.stderr}`.slice(0, 1500));
		}


		// Backstop: the site's backend code inside the editable folders, and
		// anything else off limits, goes back to what main has.
		await restoreProtectedPaths(sandbox);


		const files = await listChangedFiles(sandbox);


		// A version far from the one in the editor swaps hundreds of files
		// under the running dev server: see "Restart the preview after a
		// bulk change". (A rough count is enough: files that differ from
		// main now, or did before.)
		const bulk = Math.max(files.length, before.length) >= BULK_CHANGE_FILES;
		if (bulk) {
			await restartPreviewClean(sandbox);
		}


		// An old version's pages run on today's packages and backend code,
		// and may not: the site then answers with a server error, or the dev
		// server does not come up at all. Such a version is not left in the
		// editor. The working copy goes back to how it was (the run guard's
		// restore, as Undo does) and the user is told.
		const status = await previewStatus(sandbox);
		if (!(status > 0 && status < 500)) {
			console.log("---------- Dev Env Load Version Rolled Back (repo, sha, status): ", repoName, sha.slice(0, 7), status);
			const back = beforeTree ? await runGuard<{ restored: string[] }>(sandbox, "undo", { tree: beforeTree }) : null;
			if (!back) {
				// Could not be put back: keep it as a step, so Undo can.
				await historySafe(() => recordHistoryStep(sandbox, { label: "Load version", kind: "change" }));
				throw new Error("That version doesn't run with the site as it is now, and the editor could not be put back automatically. Use Undo to go back.");
			}
			if (bulk) {
				await restartPreviewClean(sandbox);
			}
			throw new Error("That version doesn't run with the site as it is now, so it was not loaded. The editor is as it was.");
		}


		const when = await sh(sandbox, `cd ${APP_DIR} && git show -s --format=%cI ${sha}`);
		const day = versionDay(when.stdout.trim(), timeZone);
		await historySafe(() => recordHistoryStep(sandbox, { label: `Load version${day ? ` from ${day}` : ""}`, kind: "change" }));
		console.log("---------- Dev Env Load Version (repo, sha, files): ", repoName, sha.slice(0, 7), files.length);


		return { loaded: true, files: files.length, day };


	} finally {


		await releaseRunLock(sandbox);


	}


}






// ============================================
// Direct text edits (no agent)
// ============================================
// Change an image's alt text ("alt") or the words an element shows ("text")
// from the card that follows a selection in the preview. The injected
// helper (helpers/text-edit.ts) finds where the current text is written and
// replaces it, but only when exactly one place can be meant; otherwise it
// changes nothing and says why, and the chat page offers the agent instead.
//
// No agent runs, so it takes seconds and costs no credits. It holds the run
// lock, becomes a step on the undo timeline and shows up under Changes like
// any other edit. It never wakes a stopped sandbox.
export async function editSiteText(
	{
		repoName,
		kind,
		current,
		next,
		file,
		line,
	}: {
		repoName: string;
		kind: "alt" | "text";
		// The text the page shows now, and the text wanted.
		current: string;
		next: string;
		// Where the selected element comes from (react-grab's answer): a hint.
		file?: string;
		line?: number;
	}
): Promise<TextEditResult> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	if (!(await acquireRunLock(sandbox, "edit"))) {
		return { ok: false, reason: "busy", error: "Something else is changing this site right now. Wait for it to finish, then try again." };
	}


	try {


		await historySafe(() => alignHistory(sandbox));


		const result = await runHelper<{ file: string; line: number }>(sandbox, TEXT_EDIT_HELPER, kind, {
			current,
			next,
			file,
			line,
			editable: EDITABLE_PATHS,
			serverCode: SERVER_CODE_PATHS,
			protected: PROTECTED_PATHS,
		});
		if (!result.ok) {
			const reason = (result as { reason?: string }).reason;
			//console.log("---------- Dev Env Text Edit Declined: ", repoName, reason, result.error);
			return {
				ok: false,
				reason: reason === "not-found" || reason === "ambiguous" || reason === "special" || reason === "unchanged" ? reason : "invalid",
				error: result.error,
			};
		}


		// Backstop: the helper only writes inside the editable part of the
		// site, and this puts back anything that is not.
		await restoreProtectedPaths(sandbox);


		await historySafe(() => recordHistoryStep(sandbox, { label: `${kind === "alt" ? "Alt text" : "Text"}: ${next}`, kind: "change" }));
		console.log("---------- Dev Env Text Edit (kind, file, line): ", repoName, kind, result.file, result.line);


		return { ok: true, file: result.file, line: result.line };


	} finally {


		await releaseRunLock(sandbox);


	}


}






// ============================================
// Stop & restore: the user's way out
// ============================================
// Stops whatever the agent is doing for this site, undoes the unfinished
// run's edits and frees the lock. Finished, unpublished changes are kept
// (that is what Discard is for). It never wakes a stopped sandbox: nothing
// can be running in one.
export async function stopAndRestore(repoName: string) {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		return { running: false, stopped: false, restored: false };
	}
	const { sandbox } = running;


	const lock = await readRunLock(sandbox);


	// A Publish, Discard or blog write in flight takes seconds and must not
	// be cut in half.
	if (lock && lock.owner !== "stop" && !isAgentLockOwner(lock.owner) && lock.ageSeconds * 1000 < RUN_LOCK_STALE_MS) {
		return { running: true, stopped: false, restored: false, busyWith: lock.owner };
	}


	// Take the lock over first: the stopped run sees it is no longer the
	// owner and reports "cancelled" instead of carrying on.
	if (lock) {
		await sandbox.writeFiles([{ path: `${RUN_LOCK}/owner`, content: "stop" }]);
	}


	const sessions = await stopAgent(sandbox);
	const restored = await restoreCheckpoint(sandbox);
	await sh(sandbox, `rm -rf ${RUN_LOCK}`);


	await recordRun(() => abandonOpenAgentRuns({ repoName, outcome: "cancelled", detail: "Stopped by the user" }));
	console.log("---------- Dev Env Stop & Restore (sessions stopped, restored): ", sessions.length, restored);


	return { running: true, stopped: sessions.length > 0 || Boolean(lock), restored };


}










// ============================================
// 7. Injected helpers
// ============================================
// Logic that has to run next to a site's files (reading its content, adding a
// blog post) lives in ./helpers, not in the sandbox. Each call writes the
// helper and its input into a one-off folder under TOOLS_DIR (outside the git
// working copy, so it can never be committed), runs it with Node from the
// site's folder, and removes it again whether it worked or not.
//
// The input goes in as a file, never as part of the command, so nothing a
// person typed is ever interpreted by the shell.
async function runHelper<T>(
	sandbox: DevSandbox,
	source: string,
	command: string,
	payload?: unknown
): Promise<BlogResult<T>> {


	const dir = `${TOOLS_DIR}/run-${crypto.randomUUID()}`;
	const helper = `${dir}/helper.mjs`;
	const input = `${dir}/payload.json`;
	// This run's mark: the last one written is the last thing that used the
	// sandbox (restWhenUnused). Written with the helper's files, so it costs
	// no request of its own.
	const stamp = crypto.randomUUID();


	try {


		await sandbox.writeFiles([
			{ path: helper, content: source },
			{ path: input, content: JSON.stringify(payload ?? {}) },
			{ path: USE_MARK, content: stamp },
		]);


		// No shell: the command and both paths are separate arguments.
		const run = await sandbox.runCommand({
			cmd: "node",
			args: [helper, command, input],
			cwd: APP_DIR,
		});
		const stdout = (await run.stdout()).trim();


		try {
			return JSON.parse(stdout) as BlogResult<T>;
		} catch {
			throw new Error(`Helper "${command}" failed (exit ${run.exitCode}): ${(await run.stderr()).trim() || stdout}`.slice(0, 2000));
		}


	} finally {


		// Each file by name, then the (now empty) folder.
		await sh(sandbox, `rm -f ${helper} ${input}; rmdir ${dir} 2>/dev/null || true`).catch(() => undefined);


		restWhenUnused(sandbox.name, stamp);


	}


}


// Stop the sandbox a little after a helper run when nothing has used it
// since and no editor has it open (services/dev-environment/rest.ts). This
// is for the dashboard's pages: they wake a sandbox for a read that takes
// seconds, and it would otherwise run for its whole session.
//
// It runs after the answer has gone out (after()), so no caller waits for
// it. Where that is not possible (no request around the call), nothing is
// scheduled and the sandbox stops at its time limit, as it always did.
//
// The look at the sandbox is the provider's inspectRunning, which can never
// wake one that has already stopped.
function restWhenUnused(sandboxName: string, stamp: string) {


	const check = async () => {
		const seen = await devSandboxes().inspectRunning(sandboxName, [
			`echo "mark=$(cat ${USE_MARK} 2>/dev/null)"`,
			`echo "lock=$([ -d ${RUN_LOCK} ] && echo held || echo free)"`,
			`echo "proxy=$(curl -s -o /dev/null -m 3 -w "%{http_code}" http://localhost:${PREVIEW_PORT}/__harness/bridge.js)"`,
		].join("\n"));
		if (!seen) {
			return null;
		}
		return { stop: seen.stop, rest: shouldRest(parseRestCheck(seen.stdout, stamp)) };
	};


	try {
		after(async () => {
			try {
				// Once now: with an editor open there is nothing to wait for.
				const first = await check();
				if (!first?.rest) {
					return;
				}
				await new Promise((resolve) => setTimeout(resolve, REST_DELAY_MS));
				const second = await check();
				if (!second?.rest) {
					return;
				}
				console.log("---------- Dev Env Rested (unused since a dashboard read): ", sandboxName);
				await second.stop();
			} catch (error) {
				// Not fatal: the sandbox stops at its time limit instead.
				console.log("---------- Dev Env Rest Error: ", error);
				noteEvent(siteOfSandboxName(sandboxName), "harness", "Unused sandbox not stopped", error);
			}
		});
	} catch {
		// No request to run after (a cached read, a script): leave it.
	}


}










































