// @/services/harness/flows/publish.ts
//
// The unpublished changes: list them, publish them to main, or discard them.
// For a folder of files (HARNESS_PROJECT=files) Publish saves a version in
// the folder's own repository instead (project-versions.ts).

import "server-only";

import { APP_DIR, projectKind, PUBLISH_TRAILER } from "../config";
import { AGENT_BUSY_MESSAGE, DEV_ENV_STOPPED_MESSAGE, MAX_DIFF_CHARS } from "../constants";
import { PAGE_SEO_HELPER } from "../helpers/page-seo";
import { devSandboxes } from "../providers";
import { checkBeforePublish, listChangedFiles, restoreProtectedPaths, syncWithMain } from "../steps/git";
import { alignHistory, historySafe, recordHistoryStep } from "../steps/history";
import { saveVersion } from "../steps/project-versions";
import { runHelper } from "../steps/run-helper";
import { acquireRunLock, releaseRunLock } from "../steps/run-lock";
import { getDevSandbox, getRunningSandbox, noteEvent } from "../steps/sandbox";
import { sh, shOrThrow } from "../steps/shell";
import type { DevEnvironmentChanges, PublishResult } from "../types";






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
//
// A folder of files (HARNESS_PROJECT=files) has nowhere to push to: the
// same lock is taken, and everything changed is committed to main in the
// folder's own repository as a saved version (saveVersion), `message` its
// label. No sync, build check or push, and nothing leaves the sandbox. As
// after a Publish, the changed-file list and Discard then measure from the
// new commit, and the undo steps stay as they are (Undo can still go back
// past it, as an unsaved change).
export async function publish(repoName: string, message: string): Promise<PublishResult> {


	const sandbox = await getDevSandbox(repoName);


	// Take the agent's run lock so we never commit half-finished edits, and
	// so no agent run starts while the commit/push is in flight.
	if (!(await acquireRunLock(sandbox, "publish"))) {
		throw new Error(AGENT_BUSY_MESSAGE);
	}


	try {


		// The working copy as it is now is the timeline's current step, so
		// the step the version saves is the one marked as saved (`published`
		// in getHistory). Files edited from outside the app become a step of
		// their own here, as before any change.
		if (projectKind() === "files") {
			await historySafe(() => alignHistory(sandbox));
			return await saveVersion(sandbox, message);
		}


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
