// @/services/harness/project-versions.ts
//
// Saved versions of a project that is just a folder of files
// (HARNESS_PROJECT=files), the pure part: the checks on what a caller
// sends, the shell text that saves, lists and reads versions in the
// folder's own repository, and the parsers of what git prints.
//
// Plain data in, plain data out, no "server-only", so the unit tests can
// load it and run the scripts against a real git in a temporary folder
// (tests/unit/project-versions.test.ts). steps/project-versions.ts runs
// them in a sandbox.
//
// What a version is. A folder of files gets a local repository on its
// first open (project-files.ts), and its branch main is the project's
// version history, as main on GitHub is a site's:
//   - saving a version (publish() in files mode) commits everything that
//     changed to main, as a Publish commits and pushes for a site. Nothing
//     leaves the sandbox: there is no remote;
//   - the list of versions is main's commits, newest first, as a site's is
//     its publishes on main (services/ci-cd/lib/site-history.ts reads those
//     from GitHub; here `git log` reads them in the sandbox). The first
//     commit, the folder as it was first opened, is the oldest version;
//   - going back to a version (loadSiteVersion in files mode) makes the
//     working copy equal it, as loading a version does for a site: a change
//     in the working copy, saved or undone like any other. main is never
//     rewritten (versions.ts has that script, shared with the site);
//   - reading a version (its files, one file's text) has no site
//     equivalent: a site has GitHub for that.

import { PUBLISH_TRAILER } from "./config";
import { isCommitSha, VERSION_NOT_FOUND, VERSION_NOT_ON_MAIN } from "./versions";
import type { ProjectVersion } from "./types";






// ============================================
// Limits and exit codes
// ============================================
// Versions per page of the list, as the site's list aims for.
export const FILES_VERSIONS_PER_PAGE = 30;
// File names shown per version in the list; the rest are counted.
export const FILES_VERSION_FILES_SHOWN = 20;
// Files listed when reading a version.
export const FILES_VERSION_TREE_MAX = 2000;
// The largest file read back at a version, in bytes: 4 MiB, the same as the
// largest working file the app reads (EE-Harness's MAX_FILE_BYTES in
// services/projects/rules.ts; copied, not imported: this folder stands
// alone). A board or schematic over 1 MB is common. On its way the text
// meets the provider's output cap (providers/docker-sandboxes/run.ts's
// OUTPUT_CAP_BYTES, 8 MiB, which the plain Docker provider uses too; Modal
// reads the whole stream): raw text, not base64, so 4 MiB stays 4 MiB.
// Keep this under that cap if either changes.
export const FILES_VERSION_MAX_FILE_BYTES = 4 * 1024 * 1024;
// A message longer than this is cut.
export const FILES_VERSION_MESSAGE_CHARS = 500;
// What a version is called when the caller gives no label.
export const FILES_VERSION_DEFAULT_MESSAGE = "Saved version";


// The scripts' exit codes when they refuse (3 and 4 are versions.ts's,
// shared with loading a site's version).
export { VERSION_NOT_FOUND, VERSION_NOT_ON_MAIN };
export const VERSION_NOT_A_REPOSITORY = 6;
export const VERSION_FILE_NOT_FOUND = 7;
export const VERSION_FILE_TOO_LARGE = 8;
export const VERSION_FILE_BINARY = 9;


// The branch that is the project's history.
const MAIN = "refs/heads/main";
const FIELD = "\x1f";
const RECORD = "\x1e";
// After a file's text, so the shell's trailing newlines survive (sh() trims
// the end of what a command prints).
const END_OF_FILE = "\x1e-END-OF-FILE";






// ============================================
// Checks on what a caller sends
// ============================================
// A version's id is a full commit hash (hex only); whether it is one of
// main's commits is checked in the repository, by the scripts.
export const isVersionId = isCommitSha;


// A file's path inside the project: relative, plain, no way out of the
// folder and nothing of git's own.
export function isVersionPath(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 1024) {
		return false;
	}
	// Control characters (newline, NUL, …) and backslashes have no place
	// in a path a caller sends.
	if (/[\u0000-\u001f\u007f\\]/.test(value) || value.startsWith("/")) {
		return false;
	}
	return value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}


// The commit message for a saved version: the caller's label (one or more
// lines, control characters taken out, cut to FILES_VERSION_MESSAGE_CHARS)
// or FILES_VERSION_DEFAULT_MESSAGE, then the publish mark on a line of its
// own, as a site's publish carries it (PUBLISH_TRAILER in config.ts).
export function versionMessage(label: unknown) {
	const text = typeof label === "string"
		? label.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n").map((line) => line.trimEnd()).join("\n").trim().slice(0, FILES_VERSION_MESSAGE_CHARS).trim()
		: "";
	return `${text || FILES_VERSION_DEFAULT_MESSAGE}\n\n${PUBLISH_TRAILER}`;
}


// What the list shows for a commit message: its first line, without the
// publish mark (as services/ci-cd/lib/site-history.ts does for a site).
export function versionTitle(message: string) {
	return message.split("\n").map((line) => line.trim()).find((line) => line && line !== PUBLISH_TRAILER) ?? "";
}






// ============================================
// The scripts
// ============================================
function quote(value: string) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}


// Every script starts here: in the folder, on main, with a commit.
function onMain(appDir: string) {
	return [
		`cd ${quote(appDir)} || exit ${VERSION_NOT_A_REPOSITORY}`,
		`[ "$(git symbolic-ref -q HEAD)" = ${MAIN} ] || exit ${VERSION_NOT_A_REPOSITORY}`,
		`git rev-parse -q --verify HEAD >/dev/null || exit ${VERSION_NOT_A_REPOSITORY}`,
	];
}


// The version has to be one of main's commits: that is what makes it a
// version of this project, whatever the caller sent.
function versionOnMain(id: string) {
	if (!isVersionId(id)) {
		throw new Error("Not a version id.");
	}
	return [
		`git cat-file -e ${id}^{commit} 2>/dev/null || exit ${VERSION_NOT_FOUND}`,
		`git merge-base --is-ancestor ${id} ${MAIN} 2>/dev/null || exit ${VERSION_NOT_ON_MAIN}`,
	];
}



// ---- Save a version ----
// Commits everything git can see as changed (edits, new files, deletions;
// the folder's .gitignore is honoured) to main. Prints NOTHING when no file
// differs from the last version, and makes no commit; otherwise SAVED, the
// new commit's id and the files it changed, one per line.
//
// The index is reset first: getChanges marks new files intent-to-add, and
// a save must not depend on that. The identity is the one setup gives git
// (PUBLISH_AUTHOR_NAME), passed here too as the first commit does.
export function saveVersionScript(appDir: string, label: unknown, author: { name: string; email: string }) {
	return [
		...onMain(appDir),
		"git reset -q || exit 1",
		"git add -A || exit 1",
		`if git diff --cached --quiet; then echo NOTHING; exit 0; fi`,
		`git -c user.name=${quote(author.name)} -c user.email=${quote(author.email)} commit -q --no-verify -m ${quote(versionMessage(label))} || { git reset -q; exit 1; }`,
		`echo "SAVED $(git rev-parse HEAD)"`,
		"git -c core.quotePath=false diff-tree -r --root --no-commit-id --name-only --no-renames HEAD",
	].join("\n");
}


export function parseSaveOutput(stdout: string): { saved: false } | { saved: true; id: string; files: string[] } {
	const lines = stdout.split("\n");
	const at = lines.findIndex((line) => /^SAVED [0-9a-f]{40,64}$/.test(line));
	if (at === -1) {
		return { saved: false };
	}
	return { saved: true, id: lines[at].slice(6), files: lines.slice(at + 1).filter(Boolean) };
}



// ---- List versions ----
// main's commits, newest first, `count` of them after skipping `skip`: for
// each, its id, its committer date, its message and the files it changed.
// One more than asked for is read, to tell whether there are older ones.
export function listVersionsScript(appDir: string, { skip, count }: { skip: number; count: number }) {
	const whole = (value: number) => Math.max(0, Math.floor(Number(value) || 0));
	return [
		...onMain(appDir),
		`echo "TIP $(git rev-parse ${MAIN})"`,
		`git --no-optional-locks -c core.quotePath=false log ${MAIN} --skip=${whole(skip)} --max-count=${whole(count) + 1} --no-renames --name-only --format='%x1e%H%x1f%cI%x1f%B%x1f'`,
	].join("\n");
}


export function parseVersionList(stdout: string, count: number): { versions: ProjectVersion[]; more: boolean } {
	const tip = /^TIP ([0-9a-f]{40,64})$/m.exec(stdout)?.[1] ?? null;
	const records = stdout.split(RECORD).slice(1);
	const versions = records.flatMap((record): ProjectVersion[] => {
		const [id, date, message, rest] = record.split(FIELD);
		if (!/^[0-9a-f]{40,64}$/.test(id ?? "")) {
			return [];
		}
		const files = (rest ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
		return [{
			sha: id,
			title: versionTitle(message ?? ""),
			date: (date ?? "").trim(),
			current: id === tip,
			files: files.slice(0, FILES_VERSION_FILES_SHOWN),
			moreFiles: Math.max(files.length - FILES_VERSION_FILES_SHOWN, 0),
		}];
	});
	return { versions: versions.slice(0, count), more: versions.length > count };
}



// ---- Read a version: its files ----
// Every file in the version, one per line (at most FILES_VERSION_TREE_MAX,
// then MORE). The working copy and the index are not touched.
export function versionFilesScript(appDir: string, id: string) {
	return [
		...onMain(appDir),
		...versionOnMain(id),
		`git -c core.quotePath=false ls-tree -r --name-only ${id} | head -n ${FILES_VERSION_TREE_MAX + 1}`,
	].join("\n");
}


export function parseVersionFiles(stdout: string) {
	const files = stdout.split("\n").filter(Boolean);
	return { files: files.slice(0, FILES_VERSION_TREE_MAX), truncated: files.length > FILES_VERSION_TREE_MAX };
}



// ---- Read a version: one file's text ----
// The file as the version has it, then END_OF_FILE. Refuses a path that is
// not a file in the version, one over FILES_VERSION_MAX_FILE_BYTES, and one
// that is binary (a NUL in its first 8000 bytes, git's own test).
export function versionFileScript(appDir: string, id: string, path: string) {
	if (!isVersionPath(path)) {
		throw new Error("Not a file path.");
	}
	const object = quote(`${id}:${path}`);
	return [
		...onMain(appDir),
		...versionOnMain(id),
		`[ "$(git cat-file -t ${object} 2>/dev/null)" = blob ] || exit ${VERSION_FILE_NOT_FOUND}`,
		`[ "$(git cat-file -s ${object})" -le ${FILES_VERSION_MAX_FILE_BYTES} ] || exit ${VERSION_FILE_TOO_LARGE}`,
		`[ "$(git cat-file blob ${object} | head -c 8000 | wc -c)" = "$(git cat-file blob ${object} | head -c 8000 | tr -d '\\000' | wc -c)" ] || exit ${VERSION_FILE_BINARY}`,
		`git cat-file blob ${object} || exit 1`,
		`printf '%s' ${quote(END_OF_FILE)}`,
	].join("\n");
}


// The file's text, or null if the end mark is missing (the output was cut).
export function parseVersionFile(stdout: string) {
	return stdout.endsWith(END_OF_FILE) ? stdout.slice(0, -END_OF_FILE.length) : null;
}
