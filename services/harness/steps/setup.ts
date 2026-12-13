// @/services/harness/steps/setup.ts
//
// One-time setup of a sandbox: clone, install, opencode and its config.

import "server-only";

import {
	AGENT_SHELL_ALLOWED,
	agentName,
	APP_DIR,
	EDITABLE_PATHS,
	HOME_DIR,
	OPENCODE_BIN,
	OPENCODE_MODEL,
	PROTECTED_PATHS,
	PUBLISH_AUTHOR_EMAIL,
	PUBLISH_AUTHOR_NAME,
	projectKind,
	repoUrlFor,
	SERVER_CODE_PATHS,
	TOOLS_DIR,
} from "../config";
import { OPENCODE_INSTALL, SESSIONS_DIR, SETUP_LOCK, SETUP_MARKER } from "../constants";
import { FILES_NEEDS_CLAUDE_CODE_MESSAGE, filesRepoInitScript } from "../project-files";
import type { DevSandbox } from "../providers/types";
import { sh, shOrThrow } from "./shell";






// ============================================
// 2. One-time setup (clone, install, tools)
//    Guarded by a marker file instead of onCreate, so a setup that died
//    halfway is finished on the next open rather than left broken.
// ============================================
export async function ensureSetup(sandbox: DevSandbox, repoName: string) {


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


		if (projectKind() === "files") {


			// A folder of files (HARNESS_PROJECT=files): no clone, no packages,
			// no preview to select in. Its own repository instead, so the
			// checkpoint, changed files and undo have a HEAD to compare with
			// (project-files.ts says what is and is not committed). No agent
			// server runs for it, so only Claude Code can be its agent.
			if (agentName() !== "claude-code") {
				throw new Error(FILES_NEEDS_CLAUDE_CODE_MESSAGE);
			}
			await shOrThrow(
				sandbox,
				"git init (a folder of files)",
				filesRepoInitScript(APP_DIR, { name: PUBLISH_AUTHOR_NAME, email: PUBLISH_AUTHOR_EMAIL })
			);


		} else {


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


		}


		// Claude Code (HARNESS_AGENT=claude-code) comes with the sandbox, and
		// takes its settings as flags on each run (steps/claude-code-args.ts):
		// nothing to install or write, only a check that it is there.
		if (agentName() === "opencode") {
			await shOrThrow(
				sandbox,
				"Install opencode",
				`${OPENCODE_INSTALL} && ${OPENCODE_BIN} --version`
			);


			await writeOpencodeConfig(sandbox);
		} else {
			await shOrThrow(sandbox, "Claude Code (`claude`) in the sandbox", "claude --version");
		}


		await sh(sandbox, `mkdir -p ${SESSIONS_DIR} && touch ${SETUP_MARKER}`);


	} finally {


		await sh(sandbox, `rmdir ${SETUP_LOCK} 2>/dev/null || true`);


	}


}


// opencode's config. Written during setup, and again whenever opencode is
// (re)started, so a sandbox set up before a model change picks up the new
// model instead of keeping the one it was created with.
// The real key is injected by the firewall; opencode only needs a value.
export async function writeOpencodeConfig(sandbox: DevSandbox) {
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
// A folder of files (HARNESS_PROJECT=files) has no packages to install,
// whatever files it holds (an undo that touches a package.json in it must
// not start npm).
export async function installDependencies(sandbox: DevSandbox) {
	if (projectKind() === "files") {
		return;
	}
	await shOrThrow(sandbox, "Install dependencies", [
		`cd ${APP_DIR}`,
		`if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --silent || (npm install --no-audit --no-fund --silent && git checkout -- package-lock.json);`,
		`elif [ -f pnpm-lock.yaml ]; then corepack pnpm install --frozen-lockfile;`,
		`elif [ -f yarn.lock ]; then corepack yarn install --frozen-lockfile;`,
		`else npm install --no-audit --no-fund --silent; fi`,
	].join("\n"));
}
