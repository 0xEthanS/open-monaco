// @/services/harness/project-files.ts
//
// A project that is just a folder of files (HARNESS_PROJECT=files, see
// projectKind in config.ts), the pure part: the shell text that gives its
// working copy a git repository of its own, and the plain messages its
// refusals use. Its saved versions are project-versions.ts.
//
// Plain data in, plain data out, no "server-only", so the unit tests can
// load it (tests/unit/project-files.test.ts). steps/setup.ts and
// steps/git.ts run it in a sandbox.






// ============================================
// The working copy's own repository
// ============================================
// A site's working copy is a clone, so it has a history to stand on: the
// run checkpoint, the changed-file list (`git status` against HEAD), undo
// steps and Discard all compare with HEAD. A folder of files has none, so
// on its first open it gets one:
//   - `git init` on branch main, only if there is no .git yet;
//   - a first commit of whatever is in the folder (empty is allowed), only
//     if there is no commit yet, so HEAD exists from then on.
// After that HEAD moves only when a version is saved (publish() in files
// mode, project-versions.ts), so "changed files" means everything changed
// since the last saved version (or since the folder was first opened, before
// the first save), as for a site it means everything changed since the last
// publish.
//
// What is never committed: whatever the folder's own .gitignore names
// (git honours it in the first commit, checkpoints, undo steps, the changed
// files and Discard, which leaves ignored files alone). Nothing is added to
// it here: the app that owns the folder writes a .gitignore before the first
// open when it keeps files there that are not the project's (snapshots,
// caches).
//
// The identity is the one setup gives git globally (PUBLISH_AUTHOR_NAME);
// it is passed here too so the first commit never depends on the order.
export const FILES_FIRST_COMMIT_MESSAGE = "The project's files when it was first opened";


export function filesRepoInitScript(appDir: string, author: { name: string; email: string }) {
	const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
	return [
		`mkdir -p ${quote(appDir)}`,
		`cd ${quote(appDir)}`,
		// symbolic-ref rather than `git init -b`, which older git lacks.
		`test -e .git || { git init -q && git symbolic-ref HEAD refs/heads/main; }`,
		`git rev-parse -q --verify HEAD >/dev/null || { git add -A && git -c user.name=${quote(author.name)} -c user.email=${quote(author.email)} commit -q --allow-empty -m ${quote(FILES_FIRST_COMMIT_MESSAGE)}; }`,
		`git rev-parse -q --verify HEAD >/dev/null`,
	].join("\n");
}






// ============================================
// What only a files project does, and what it cannot do
// ============================================
// Reading a saved version (its files, one file's text) and listing the
// versions in the sandbox are a files project's: a site's versions are on
// GitHub. Said plainly, before anything is touched.
export const FILES_ONLY_MESSAGE =
	"Only a project that is a folder of files (HARNESS_PROJECT=files) keeps its versions in its own folder. A site's versions are read from GitHub.";

export const FILES_NEEDS_CLAUDE_CODE_MESSAGE =
	"A project that is a folder of files (HARNESS_PROJECT=files) runs no agent server, so it needs HARNESS_AGENT=claude-code.";
