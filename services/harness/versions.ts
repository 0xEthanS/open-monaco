// @/services/harness/versions.ts
//
// Loading an earlier published version of a site into the editor (the
// "Version history" dialog). The list of versions comes from GitHub
// (services/ci-cd/lib/site-history.ts); this file is the part that runs in
// the working copy. A folder of files goes back to one of its saved
// versions with the same script (see loadVersionScript and
// project-versions.ts).
//
// Loading a version makes the editable part of the working copy match that
// commit. It is an unpublished change like any other: main and the live site
// are untouched until the user publishes, which adds a new commit on top.
// History on main is never rewritten.
//
// Nothing here knows about the sandbox, so tests/unit/versions.test.ts runs
// the same script against a git repository in a temporary folder.






// A full commit id, and nothing else: it is passed to git in a shell script.
export function isCommitSha(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}




// The script's exit codes when it refuses.
export const VERSION_NOT_FOUND = 3;
export const VERSION_NOT_ON_MAIN = 4;
export const VERSION_OTHER_LAYOUT = 5;




// Folders a version must have for it to be a site at all. A site converted
// from the old src/ layout has versions from before the move with no app/
// at the root: loading one of those would delete every page (app/ is one of
// the folders loaded, src/ is not) and leave the dev server with nothing to
// serve. That is refused before anything is touched.
export const VERSION_REQUIRED_ROOTS = ["app"];




// A bash script that makes the folders in `roots` match the commit `sha`:
// files changed since are put back, files added since are removed, files
// deleted since come back. Everything outside `roots` is left as it is, and
// so are gitignored files (node_modules, .next).
//
// The commit has to be one of origin/main's own: that is what makes it a
// version of this site, whatever the browser sent.
//
// `roots` are plain relative paths (EDITABLE_PATHS in config.ts, which are
// cleaned there).
//
// A folder of files (HARNESS_PROJECT=files, project-versions.ts) has no
// origin: its versions are its own branch main ("refs/heads/main"), and
// the whole folder is loaded (roots ["."]). Ignored files are left alone
// there too.
export const VERSION_MAIN_SITE = "origin/main";
export const VERSION_MAIN_FILES = "refs/heads/main";

export function loadVersionScript(appDir: string, sha: string, roots: string[], main: typeof VERSION_MAIN_SITE | typeof VERSION_MAIN_FILES = VERSION_MAIN_SITE) {

	if (!isCommitSha(sha)) {
		throw new Error("Not a commit id.");
	}

	return [
		`cd ${appDir} || exit 1`,
		`git cat-file -e ${sha}^{commit} 2>/dev/null || exit ${VERSION_NOT_FOUND}`,
		`git merge-base --is-ancestor ${sha} ${main} 2>/dev/null || exit ${VERSION_NOT_ON_MAIN}`,
		// A version from another layout (see VERSION_REQUIRED_ROOTS): the
		// site has the folder now and the version does not.
		...VERSION_REQUIRED_ROOTS.filter((root) => roots.includes(root)).map((root) =>
			`if [ -n "$(git ls-tree --name-only HEAD -- ${root})" ] && [ -z "$(git ls-tree --name-only ${sha} -- ${root})" ]; then exit ${VERSION_OTHER_LAYOUT}; fi`
		),
		// Clear intent-to-add entries left by getChanges.
		"git reset -q || exit 1",
		`for root in ${roots.join(" ")}; do`,
		// Into the index first, so files that are new and unpublished are
		// known to git and get removed with the rest.
		`	if [ -e "$root" ]; then git add -A -- "$root" || exit 1; fi`,
		// A folder in neither the working copy nor the version: nothing to do
		// (git would call the path unknown).
		`	if [ -n "$(git ls-files -- "$root" | head -n 1)" ] || [ -n "$(git ls-tree --name-only ${sha} -- "$root")" ]; then`,
		`		git restore -q --source=${sha} --staged --worktree -- "$root" || exit 1`,
		"	fi",
		"done",
		// The index goes back to HEAD: the loaded version is an unpublished
		// change in the working copy, not something staged.
		"git reset -q || exit 1",
	].join("\n");

}




// "12 Nov 2026" for a commit's date, as the undo step names it. In the
// user's time zone when the browser sent one (so the day is the one the
// version history shows), otherwise UTC. A time zone that is not a real one
// is ignored.
export function versionDay(date: string | number | Date, timeZone?: unknown) {
	const day = new Date(date);
	if (Number.isNaN(day.getTime())) {
		return "";
	}
	const format = (zone: string) =>
		day.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: zone });
	if (typeof timeZone === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(timeZone)) {
		try {
			return format(timeZone);
		} catch {
			// Not a time zone: fall through to UTC.
		}
	}
	return format("UTC");
}
