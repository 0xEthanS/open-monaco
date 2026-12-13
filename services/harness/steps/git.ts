// @/services/harness/steps/git.ts
//
// The working copy and git: changed files, protected paths, the build check
// before a publish, and syncing with main.

import "server-only";

import { APP_DIR, EDITABLE_PATHS, projectKind, PROTECTED_PATHS, SERVER_CODE_PATHS, TOOLS_DIR } from "../config";
import { LOCKFILES } from "../constants";
import type { DevSandbox } from "../providers/types";
import type { SyncResult } from "../types";
import { historySafe, resetHistory } from "./history";
import { noteEvent } from "./sandbox";
import { installDependencies } from "./setup";
import { sh, shellQuote, shOrThrow } from "./shell";






// ============================================
// 5. Git workflow: sync, changes, publish, discard
// ============================================
// Both reads below run `git status` with --no-optional-locks. A plain status
// quietly rewrites git's index (to refresh it) and holds the index lock
// while it does. These reads now happen alongside changes (the Photos page
// re-reads its list while an Undo may be clicked), and a change that finds
// the lock taken fails. With the flag, status only reads.
export async function listChangedFiles(sandbox: DevSandbox) {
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


// A folder of files (HARNESS_PROJECT=files) has no such rule: the agent may
// change any file in it, and .git (the only thing off limits) never shows
// in `git status`, so nothing is put back.
function isProtected(file: string) {
	if (projectKind() === "files") {
		return false;
	}
	// A staged rename is listed as "old -> new"; either side counts.
	return file.split(" -> ").some((name) =>
		isUnder(name, PROTECTED_PATHS) || isUnder(name, SERVER_CODE_PATHS) || !isUnder(name, EDITABLE_PATHS)
	);
}


export async function restoreProtectedPaths(sandbox: DevSandbox) {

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
export async function checkBeforePublish(sandbox: DevSandbox): Promise<{ ok: true } | { ok: false; step: "typecheck" | "build"; detail: string }> {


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
//
// A folder of files (HARNESS_PROJECT=files) has no main to pull: its own
// repository is the only one (project-files.ts), so there is never anything
// new, and nothing is fetched.
export async function syncWithMain(sandbox: DevSandbox): Promise<SyncResult> {


	if (projectKind() === "files") {
		return { status: "up-to-date", message: "A folder of files has no remote to sync with." };
	}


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



// Before an agent run: start from the latest main where possible. A conflict
// (or any failure) just means the agent works on the current working copy.
export async function syncBeforeRun(sandbox: DevSandbox) {
	const sync = await syncWithMain(sandbox).catch((): SyncResult => ({ status: "error" }));
	console.log("---------- Dev Env Sync: ", sync);
}
