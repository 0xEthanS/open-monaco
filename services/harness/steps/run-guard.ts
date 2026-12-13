// @/services/harness/steps/run-guard.ts
//
// The run guard (helpers/run-guard.ts): record the site before an agent run,
// check it after, and undo the run if it broke something.

import "server-only";

import { RUN_GUARD_HELPER } from "../helpers/run-guard";
import { NEXT_PORT, projectKind } from "../config";
import type { DevSandbox } from "../providers/types";
import { runHelper } from "./run-helper";
import { noteEvent } from "./sandbox";






// ---- Run guard (helpers/run-guard.ts) ----
// "before" records the working copy and whether it type-checks and its home
// page loads; "after" reports every check the run made worse; "undo" puts
// the working copy back to the recorded tree.
export type GuardBefore = { tree: string; typecheck: string; home: number };
export type GuardAfter = { tree: string; changedFiles: string[]; reasons: string[]; details: string[] };

// The helper words its lint findings "Lint reports new errors in <file> ...".
export function isLintFinding(reason: string) {
	return reason.startsWith("Lint reports new errors in ");
}

// The guard must be finished this long after the run started (the chat
// route allows 300s), and is skipped when less than RUN_GUARD_MIN_MS is left.
export const RUN_GUARD_DEADLINE_MS = 285 * 1000;
export const RUN_GUARD_MIN_MS = 15 * 1000;


// null when the helper could not run or reported an error: the guard is a
// safety net, and a net that failed to open must not fail the run.
export async function runGuard<T>(sandbox: DevSandbox, command: "before" | "after" | "undo", payload: unknown): Promise<T | null> {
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



// "before", for an agent run. The guard's checks are a website's (the
// type-check, lint and pages answered by `next dev`): a folder of files
// (HARNESS_PROJECT=files) has none of them, so its runs are not judged
// (null, as when the guard could not run).
export async function guardBeforeRun(sandbox: DevSandbox): Promise<GuardBefore | null> {
	if (projectKind() === "files") {
		return null;
	}
	return runGuard<GuardBefore>(sandbox, "before", { port: NEXT_PORT });
}



// Did this run break the site? Compared with how it was before, so a problem
// that was already there is not blamed on the run. It only runs while there
// is time left in the request: if the platform kills the request, nothing
// after this point happens at all.
//
// Lint findings are logged, not acted on. A run was undone for
// "react/no-unescaped-entities": two apostrophes in new page text. The site
// type-checked and loaded; nothing was broken. Only the type-check and a page
// that stops loading count (the same line the pre-publish check draws).
//
// null: not judged, or nothing broken. Otherwise what broke, and the detail
// for the run record.
export async function checkRunAfter(sandbox: DevSandbox, before: GuardBefore | null, startedAt: number, repoName: string) {
	const timeLeft = RUN_GUARD_DEADLINE_MS - (Date.now() - startedAt);
	if (!before || timeLeft <= RUN_GUARD_MIN_MS) {
		return null;
	}
	const verdict = await Promise.race([
		runGuard<GuardAfter>(sandbox, "after", { port: NEXT_PORT, before }),
		new Promise<null>((resolve) => setTimeout(() => resolve(null), timeLeft)),
	]);
	const lintFindings = verdict ? verdict.reasons.filter(isLintFinding) : [];
	if (lintFindings.length > 0) {
		console.log("---------- Dev Env Run Lint Findings (not undone): ", repoName, lintFindings);
	}
	const breakages = verdict ? verdict.reasons.filter((reason) => !isLintFinding(reason)) : [];
	if (!verdict || breakages.length === 0) {
		return null;
	}
	return {
		breakages,
		detail: [...breakages, ...verdict.details.filter((entry) => !entry.startsWith("Lint errors in "))].join("\n").slice(0, 2000),
	};
}
