// @/services/harness/extras/tracking/tracking.ts
//
// The server half of the tracking extra: read and replace the Google tags a
// site loads and its Search Console verification codes, with no agent. Not
// exported from the harness's index.ts until you add it; README.md says how.

import "server-only";

import { AGENT_BUSY_MESSAGE } from "../../constants";
import { restoreProtectedPaths, syncWithMain } from "../../steps/git";
import { alignHistory, historySafe, recordHistoryStep } from "../../steps/history";
import { runHelper } from "../../steps/run-helper";
import { acquireRunLock, releaseRunLock } from "../../steps/run-lock";
import { getDevSandbox } from "../../steps/sandbox";
import { ensureSetup } from "../../steps/setup";
import type { BlogResult, SyncResult } from "../../types";
import { TRACKING_HELPER } from "./helper";






// What a site loads, as the helper reads and writes it.
export type TrackingInfo = {
	// Google Analytics (G-), Google Ads (AW-), Floodlight (DC-), Google tag (GT-).
	googleTags: string[];
	// Google Tag Manager containers (GTM-).
	tagManagers: string[];
	// Google Search Console verification codes: the content of the
	// google-site-verification meta tag, which the site writes itself.
	siteVerification: string[];
};


// ============================================
// Google tags (no agent)
// ============================================
// The Google tags a site loads (Analytics, Ads, Tag Manager) and its Google
// Search Console verification codes, read and changed from the "Google"
// dialog on the site's dashboard page. The
// site keeps its IDs in the file its harness.config.json names, and its own
// service decides when they load; the injected helper (helper.ts, beside this)
// reads and writes that file. Only IDs are ever written, never a script.
//
// A site with no "tracking" section in harness.config.json answers
// { ok: false }, which is how the UI learns the site has no support for it.
export async function getTrackingInfo(repoName: string): Promise<BlogResult<TrackingInfo>> {


	const sandbox = await getDevSandbox(repoName);


	await ensureSetup(sandbox, repoName);


	// As the blog form does: bring the working copy up to date with main first
	// when nothing else holds it, so the answer is what is on GitHub now.
	if (await acquireRunLock(sandbox, "edit")) {
		try {
			const sync = await syncWithMain(sandbox).catch((): SyncResult => ({ status: "error" }));
			console.log("---------- Tracking Info Sync: ", sync);
		} finally {
			await releaseRunLock(sandbox);
		}
	}


	return runHelper<TrackingInfo>(sandbox, TRACKING_HELPER, "info");


}


// Replace the site's Google tags. Like an agent edit, the result is an
// unpublished change: it is a step on the undo timeline, shows under
// Changes, and Publish ships it. No agent runs.
export async function setTracking(
	{
		repoName,
		googleTags,
		tagManagers,
		siteVerification,
	}: {
		repoName: string;
		googleTags: string[];
		tagManagers: string[];
		siteVerification: string[];
	}
): Promise<BlogResult<TrackingInfo>> {


	const sandbox = await getDevSandbox(repoName);


	await ensureSetup(sandbox, repoName);


	// The same lock as the agent, Publish and Discard.
	if (!(await acquireRunLock(sandbox, "edit"))) {
		return { ok: false, error: AGENT_BUSY_MESSAGE, busy: true };
	}


	try {


		const sync = await syncWithMain(sandbox).catch((): SyncResult => ({ status: "error" }));
		console.log("---------- Tracking Sync: ", sync);


		await historySafe(() => alignHistory(sandbox));


		// What the site has now, to say in the undo step which part changed.
		const before = await runHelper<TrackingInfo>(sandbox, TRACKING_HELPER, "info");


		const result = await runHelper<TrackingInfo>(sandbox, TRACKING_HELPER, "set", { googleTags, tagManagers, siteVerification });
		if (!result.ok) {
			return result;
		}


		// Backstop: the helper only writes inside the site's content folder,
		// and this puts back anything that is not editable.
		await restoreProtectedPaths(sandbox);


		const ids = [...result.googleTags, ...result.tagManagers];
		const codes = result.siteVerification.length;
		const same = (a: string[], b: string[]) => a.join(" ") === b.join(" ");
		const tagsChanged = !before.ok || !same([...before.googleTags, ...before.tagManagers], ids);
		const codesChanged = !before.ok || !same(before.siteVerification, result.siteVerification);
		const parts = [
			...(tagsChanged ? [ids.length > 0 ? `Google tags: ${ids.join(", ")}` : "Google tags removed"] : []),
			...(codesChanged ? [codes > 0 ? `Search Console verification: ${codes} code${codes === 1 ? "" : "s"}` : "Search Console verification removed"] : []),
		];
		await historySafe(() => recordHistoryStep(sandbox, { label: parts.join("; ") || "Google settings saved", kind: "change" }));
		console.log("---------- Tracking Set: ", repoName, ids, codes);


		return result;


	} finally {


		await releaseRunLock(sandbox);


	}


}
