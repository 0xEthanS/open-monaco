// @/services/harness/steps/project-versions.ts
//
// Saved versions of a project that is a folder of files
// (HARNESS_PROJECT=files), bound to a sandbox: save one, list them, read
// one. The scripts and what they mean are in ../project-versions.ts.

import "server-only";

import { APP_DIR, projectKind, PUBLISH_AUTHOR_EMAIL, PUBLISH_AUTHOR_NAME } from "../config";
import { CHECKPOINT } from "../constants";
import { FILES_ONLY_MESSAGE } from "../project-files";
import {
	FILES_VERSION_MAX_FILE_BYTES,
	FILES_VERSIONS_PER_PAGE,
	isVersionId,
	isVersionPath,
	listVersionsScript,
	parseSaveOutput,
	parseVersionFile,
	parseVersionFiles,
	parseVersionList,
	saveVersionScript,
	VERSION_FILE_BINARY,
	VERSION_FILE_NOT_FOUND,
	VERSION_FILE_TOO_LARGE,
	VERSION_NOT_A_REPOSITORY,
	VERSION_NOT_FOUND,
	VERSION_NOT_ON_MAIN,
	versionFileScript,
	versionFilesScript,
} from "../project-versions";
import type { DevSandbox } from "../providers/types";
import type { ProjectVersionFile, ProjectVersionFiles, ProjectVersionsPage, PublishResult } from "../types";
import { sh } from "./shell";






// The reads below are for a folder of files only: a site's versions are
// read from GitHub (services/ci-cd/lib/site-history.ts). Said plainly,
// before anything is touched.
export function refuseUnlessFiles() {
	if (projectKind() !== "files") {
		throw new Error(FILES_ONLY_MESSAGE);
	}
}


// What a refusing script's exit code means, in the user's words.
function refusal(exitCode: number, stderr: string, doing: string) {
	if (exitCode === VERSION_NOT_FOUND || exitCode === VERSION_NOT_ON_MAIN) {
		return new Error("That version could not be found in this project's history.");
	}
	if (exitCode === VERSION_NOT_A_REPOSITORY) {
		return new Error("This project's folder has no version history yet. Open it again, then try again.");
	}
	if (exitCode === VERSION_FILE_NOT_FOUND) {
		return new Error("That file is not in that version.");
	}
	if (exitCode === VERSION_FILE_TOO_LARGE) {
		return new Error(`That file is larger than ${Math.round(FILES_VERSION_MAX_FILE_BYTES / (1024 * 1024))} MB, so it can't be read here.`);
	}
	if (exitCode === VERSION_FILE_BINARY) {
		return new Error("That file is not text, so it can't be read here.");
	}
	return new Error(`Could not ${doing}: ${stderr}`.slice(0, 1500));
}






// ============================================
// Save a version (publish() in files mode)
// ============================================
// The caller holds the run lock, as Publish does. One commit on main, or
// none when nothing changed.
//
// A checkpoint left behind by a run that died (steps/run-checkpoint.ts)
// is dropped once the version is saved: nothing else holds the lock, so no
// run is in flight, and restoring it later (Stop & restore does when it
// finds one) would move main back to before this version.
export async function saveVersion(sandbox: DevSandbox, label: string): Promise<PublishResult> {


	const result = await sh(sandbox, saveVersionScript(APP_DIR, label, { name: PUBLISH_AUTHOR_NAME, email: PUBLISH_AUTHOR_EMAIL }));
	if (result.exitCode !== 0) {
		throw refusal(result.exitCode, result.stderr || result.stdout, "save the version");
	}


	const saved = parseSaveOutput(result.stdout);
	if (!saved.saved) {
		return { published: false, message: "Nothing to save: no file has changed since the last saved version." };
	}


	await sh(sandbox, `rm -f ${CHECKPOINT}`);


	console.log("---------- Dev Env Version Saved (sandbox, id, files): ", sandbox.name, saved.id.slice(0, 7), saved.files.length);
	return {
		published: true,
		sha: saved.id.slice(0, 7),
		files: saved.files,
		message: `Saved ${saved.files.length} file(s) as a new version.`,
	};


}






// ============================================
// List versions
// ============================================
// A page of main's commits, newest first. `from` is 1 for the newest page,
// or the `next` of the page before, as the site's list takes it.
export async function listVersions(sandbox: DevSandbox, from = 1): Promise<ProjectVersionsPage> {
	const page = Number.isInteger(from) && from >= 1 ? from : 1;
	const result = await sh(sandbox, listVersionsScript(APP_DIR, { skip: (page - 1) * FILES_VERSIONS_PER_PAGE, count: FILES_VERSIONS_PER_PAGE }));
	if (result.exitCode !== 0) {
		throw refusal(result.exitCode, result.stderr, "list the versions");
	}
	const { versions, more } = parseVersionList(result.stdout, FILES_VERSIONS_PER_PAGE);
	return { versions, next: more ? page + 1 : null };
}






// ============================================
// Read a version
// ============================================
// Neither touches the working copy or the index.
export async function versionFiles(sandbox: DevSandbox, sha: string): Promise<ProjectVersionFiles> {
	if (!isVersionId(sha)) {
		throw new Error("That version could not be found.");
	}
	const result = await sh(sandbox, versionFilesScript(APP_DIR, sha));
	if (result.exitCode !== 0) {
		throw refusal(result.exitCode, result.stderr, "read the version");
	}
	return { sha, ...parseVersionFiles(result.stdout) };
}


export async function versionFile(sandbox: DevSandbox, sha: string, path: string): Promise<ProjectVersionFile> {
	if (!isVersionId(sha)) {
		throw new Error("That version could not be found.");
	}
	if (!isVersionPath(path)) {
		throw new Error("That is not a file path in this project.");
	}
	const result = await sh(sandbox, versionFileScript(APP_DIR, sha, path));
	if (result.exitCode !== 0) {
		throw refusal(result.exitCode, result.stderr, "read the file");
	}
	const text = parseVersionFile(result.stdout);
	if (text === null) {
		throw new Error("Could not read the file: its text came back incomplete.");
	}
	return { sha, path, text };
}
