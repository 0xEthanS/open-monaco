// @/services/harness/steps/recorded-copy.ts
//
// The recorded copy: a second copy of a site's unpublished work, taken by
// the harness itself and recorded in the store (app.ts).

import "server-only";

import { defer, store } from "../app";
import { devSandboxes } from "../providers";
import type { DevSandbox } from "../providers/types";
import { noteEvent, sandboxRepos } from "./sandbox";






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


export async function recordCopy(sandbox: DevSandbox, { force = false }: { force?: boolean } = {}) {


	const repoName = sandboxRepos.get(sandbox);
	if (!repoName) {
		return;
	}


	try {


		const last = await store.getSiteCheckpoint(repoName);
		if (!force && last?.imageId && Date.now() - last.savedAt.getTime() < RECORD_COPY_EVERY_MS) {
			return;
		}


		const started = Date.now();
		const { imageId } = await devSandboxes().checkpoint(sandbox);
		await store.saveSiteCheckpoint({ repoName, imageId });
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
export function recordCopySoon(sandbox: DevSandbox) {
	try {
		defer(() => recordCopy(sandbox));
	} catch {
		// No request around this call: leave it.
	}
}
