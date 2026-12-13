// @/services/harness/steps/run-helper.ts
//
// Running an injected helper (helpers/*.ts) inside a sandbox, and letting
// the sandbox stop afterwards when nothing else is using it.

import "server-only";

import { defer } from "../app";
import { APP_DIR, PREVIEW_PORT, projectKind, TOOLS_DIR } from "../config";
import { RUN_LOCK, USE_MARK } from "../constants";
import { devSandboxes } from "../providers";
import type { DevSandbox } from "../providers/types";
import { parseRestCheck, REST_DELAY_MS, shouldRest } from "../rest";
import { siteOfSandboxName } from "../sandbox-events";
import type { BlogResult } from "../types";
import { noteEvent } from "./sandbox";
import { sh } from "./shell";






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
export async function runHelper<T>(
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
// since and no editor has it open (services/harness/rest.ts). This
// is for the dashboard's pages: they wake a sandbox for a read that takes
// seconds, and it would otherwise run for its whole session.
//
// It runs after the answer has gone out (defer()), so no caller waits for
// it. Where that is not possible (no request around the call), nothing is
// scheduled and the sandbox stops at its time limit, as it always did.
//
// The look at the sandbox is the provider's inspectRunning, which can never
// wake one that has already stopped.
//
// Not for a folder of files (HARNESS_PROJECT=files): it has no preview
// proxy, so the check would always read "no editor here" and stop the
// sandbox under an editor that is using it (an undo runs a helper).
function restWhenUnused(sandboxName: string, stamp: string) {


	if (projectKind() === "files") {
		return;
	}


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
		defer(async () => {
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
