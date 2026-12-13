// @/services/harness/flows/versions.ts
//
// The saved versions of a project that is a folder of files
// (HARNESS_PROJECT=files): the list, and reading what one holds. Saving a
// version is publish() and going back to one is loadSiteVersion(), as for
// a site; what a version is: project-versions.ts.
//
// A site has neither of these here: its list is read from GitHub
// (services/ci-cd/lib/site-history.ts, outside this folder), and so are its
// old files. In website mode each refuses in plain words.
//
// All three only read: no lock, nothing in the working copy or the index
// is touched, and none of them wakes a stopped sandbox (the project's page
// opens it before these are reachable, as for getChanges).

import "server-only";

import { DEV_ENV_STOPPED_MESSAGE } from "../constants";
import { listVersions as listSavedVersions, refuseUnlessFiles, versionFile, versionFiles } from "../steps/project-versions";
import { getRunningSandbox } from "../steps/sandbox";
import type { ProjectVersionFile, ProjectVersionFiles, ProjectVersionsPage } from "../types";






async function runningSandbox(repoName: string) {
	refuseUnlessFiles();
	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	return running.sandbox;
}






// ============================================
// The list
// ============================================
// Newest first, a page at a time: `from` is 1 (or omitted) for the newest,
// or the `next` of the page before. The same shape as the site's list
// (sha, title, date, current, plus the files each version changed).
export async function listVersions(repoName: string, from = 1): Promise<ProjectVersionsPage> {
	return await listSavedVersions(await runningSandbox(repoName), from);
}






// ============================================
// What a version holds
// ============================================
// Every file in version `sha` (a full id from the list).
export async function readVersionFiles(repoName: string, sha: string): Promise<ProjectVersionFiles> {
	return await versionFiles(await runningSandbox(repoName), sha);
}


// One file's text as version `sha` has it. `path` is relative to the
// project's folder. A file that is not text, or is very large, is refused.
export async function readVersionFile(repoName: string, sha: string, path: string): Promise<ProjectVersionFile> {
	return await versionFile(await runningSandbox(repoName), sha, path);
}
