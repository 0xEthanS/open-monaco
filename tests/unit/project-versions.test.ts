// @/tests/unit/project-versions.test.ts
//
// Saved versions of a project that is a folder of files
// (HARNESS_PROJECT=files): the checks on what a caller sends, and the
// shell text that saves, lists, reads and goes back to a version
// (services/harness/project-versions.ts, and loadVersionScript in
// services/harness/versions.ts), run here against a real git in a
// temporary folder made the way a first open makes it (filesRepoInitScript).
//
// It imports the pure files only: the steps import "server-only", which
// throws outside Next's server build.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { PUBLISH_TRAILER } from "../../services/harness/config";
import { OUTPUT_CAP_BYTES } from "../../services/harness/providers/docker-sandboxes/run";
import { FILES_FIRST_COMMIT_MESSAGE, filesRepoInitScript } from "../../services/harness/project-files";
import {
	FILES_VERSION_DEFAULT_MESSAGE,
	FILES_VERSION_FILES_SHOWN,
	FILES_VERSION_MAX_FILE_BYTES,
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
	versionMessage,
	versionTitle,
} from "../../services/harness/project-versions";
import { loadVersionScript, VERSION_MAIN_FILES } from "../../services/harness/versions";






const AUTHOR = { name: "harness-bot", email: "harness-bot@users.noreply.github.com" };

// No global or system git config: the test must not depend on the machine's.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", HOME: os.tmpdir() };

// As the sandbox's sh() returns it: stdout with its end trimmed.
function bash(script: string) {
	// maxBuffer: a version's file may be up to FILES_VERSION_MAX_FILE_BYTES
	// (Node's default is 1 MiB; the providers' own cap is OUTPUT_CAP_BYTES).
	const result = spawnSync("bash", ["-c", script], { encoding: "utf8", env: GIT_ENV, maxBuffer: OUTPUT_CAP_BYTES });
	return { exitCode: result.status ?? -1, stdout: result.stdout.trimEnd(), stderr: result.stderr.trim() };
}

function git(dir: string, ...args: string[]) {
	return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV }).trim();
}


let root = "";
let app = "";

beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "files-versions-"));
	app = path.join(root, "app");
	mkdirSync(path.join(app, "snapshots"), { recursive: true });
	writeFileSync(path.join(app, ".gitignore"), "snapshots/\n");
	writeFileSync(path.join(app, "board.sch"), "R1 150\n");
	writeFileSync(path.join(app, "snapshots", "cache.bin"), "kept\n");
	assert.equal(bash(filesRepoInitScript(app, AUTHOR)).exitCode, 0);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});


function write(name: string, text: string) {
	mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
	writeFileSync(path.join(app, name), text);
}

function read(name: string) {
	return readFileSync(path.join(app, name), "utf8");
}

function save(label: unknown) {
	const result = bash(saveVersionScript(app, label, AUTHOR));
	assert.equal(result.exitCode, 0, result.stderr);
	return parseSaveOutput(result.stdout);
}

function list(skip = 0, count = 30) {
	const result = bash(listVersionsScript(app, { skip, count }));
	assert.equal(result.exitCode, 0, result.stderr);
	return parseVersionList(result.stdout, count);
}

function status() {
	return git(app, "status", "--porcelain=v1", "-uall");
}

function ignoredFileKept() {
	assert.equal(read("snapshots/cache.bin"), "kept\n");
}




////////////////////////////////////////////////////////////////////////////
// Checks on what a caller sends
////////////////////////////////////////////////////////////////////////////


test("a version id is a full hex commit id, nothing else", () => {
	assert.equal(isVersionId("a".repeat(40)), true);
	assert.equal(isVersionId("0123456789abcdef0123456789abcdef01234567"), true);
	for (const bad of ["A".repeat(40), "a".repeat(39), "a".repeat(41), "main", "HEAD~1", `${"a".repeat(39)};`, "", null, 7]) {
		assert.equal(isVersionId(bad), false, String(bad));
	}
});


test("a version path is relative and plain: no .., no .git, no control characters", () => {
	for (const good of ["board.sch", "sub/dir/file.txt", "a b/c's.sch", ".gitignore", "x..y", "folder.git/a"]) {
		assert.equal(isVersionPath(good), true, good);
	}
	for (const bad of ["", "/etc/passwd", "../x", "a/../b", "a/./b", ".", "a//b", "a/", ".git", ".git/config", "a/.GIT/b", "a\nb", "a\u0000b", "a\\b", "x".repeat(1025), null, 3]) {
		assert.equal(isVersionPath(bad), false, String(bad));
	}
});


test("the message: the label (cleaned, cut) or the default, then the publish mark", () => {
	assert.equal(versionMessage("  R1 to 470 \r\n\r\nwhy  "), `R1 to 470\n\nwhy\n\n${PUBLISH_TRAILER}`);
	assert.equal(versionMessage("tab\tand\u0007bell\u001f"), `tab\tandbell\n\n${PUBLISH_TRAILER}`);
	assert.equal(versionMessage(""), `${FILES_VERSION_DEFAULT_MESSAGE}\n\n${PUBLISH_TRAILER}`);
	assert.equal(versionMessage(undefined), `${FILES_VERSION_DEFAULT_MESSAGE}\n\n${PUBLISH_TRAILER}`);
	assert.equal(versionMessage("x".repeat(900)).split("\n")[0].length, 500);
	assert.equal(versionTitle(`${PUBLISH_TRAILER}\nfirst\nsecond`), "first");
});


test("the scripts refuse a bad id or path before any shell text is made", () => {
	assert.throws(() => versionFilesScript(app, "main"), /Not a version id/);
	assert.throws(() => versionFileScript(app, "a".repeat(40), "../x"), /Not a file path/);
	assert.throws(() => loadVersionScript(app, "HEAD", ["."], VERSION_MAIN_FILES), /Not a commit id/);
});


test("the scripts never reach a remote", () => {
	const id = "a".repeat(40);
	for (const script of [saveVersionScript(app, "x", AUTHOR), listVersionsScript(app, { skip: 0, count: 5 }), versionFilesScript(app, id), versionFileScript(app, id, "a"), loadVersionScript(app, id, ["."], VERSION_MAIN_FILES)]) {
		assert.doesNotMatch(script, /origin|fetch|push|clone|pull/);
	}
});




////////////////////////////////////////////////////////////////////////////
// Save
////////////////////////////////////////////////////////////////////////////


test("save makes one commit on main of every change, leaving a clean tree", () => {
	const first = git(app, "rev-parse", "HEAD");
	write("board.sch", "R1 470\n");
	write("notes/new.txt", "new\n");
	write("snapshots/cache.bin", "kept\n");

	const saved = save("R1 to 470");

	assert.equal(saved.saved, true);
	assert.ok(saved.saved);
	assert.deepEqual(saved.files.sort(), ["board.sch", "notes/new.txt"]);
	assert.equal(saved.id, git(app, "rev-parse", "HEAD"));
	assert.equal(git(app, "rev-parse", "HEAD~1"), first);
	assert.equal(git(app, "rev-list", "--count", "main"), "2");
	assert.equal(git(app, "symbolic-ref", "--short", "HEAD"), "main");
	assert.equal(git(app, "log", "-1", "--format=%an|%B"), `harness-bot|R1 to 470\n\n${PUBLISH_TRAILER}`);
	assert.equal(status(), "");
	// The ignored file is neither committed nor touched.
	assert.equal(git(app, "ls-files", "snapshots"), "");
	ignoredFileKept();
});


test("save records a deletion, and works with intent-to-add entries in the index", () => {
	unlinkSync(path.join(app, "board.sch"));
	write("added.txt", "a\n");
	git(app, "add", "-N", "added.txt");
	const saved = save("");
	assert.ok(saved.saved);
	assert.deepEqual(saved.files.sort(), ["added.txt", "board.sch"]);
	assert.equal(git(app, "log", "-1", "--format=%s"), FILES_VERSION_DEFAULT_MESSAGE);
	assert.equal(git(app, "ls-files"), ".gitignore\nadded.txt");
	assert.equal(status(), "");
});


test("nothing changed: no commit, says so", () => {
	write("snapshots/cache.bin", "changed but ignored\n");
	const head = git(app, "rev-parse", "HEAD");
	assert.deepEqual(save("nothing"), { saved: false });
	assert.equal(git(app, "rev-parse", "HEAD"), head);
	assert.equal(git(app, "rev-list", "--count", "main"), "1");
});


test("a message with quotes and $ is kept as written", () => {
	write("board.sch", "x\n");
	save(`it's "R1" $(rm -rf /) \`x\``);
	assert.equal(git(app, "log", "-1", "--format=%s"), `it's "R1" $(rm -rf /) \`x\``);
});


test("off main, or with no repository, the scripts refuse and change nothing", () => {
	git(app, "checkout", "-q", "-b", "other");
	write("board.sch", "x\n");
	assert.equal(bash(saveVersionScript(app, "x", AUTHOR)).exitCode, VERSION_NOT_A_REPOSITORY);
	assert.equal(git(app, "rev-list", "--count", "HEAD"), "1");
	const none = path.join(root, "none");
	mkdirSync(none);
	assert.equal(bash(listVersionsScript(none, { skip: 0, count: 5 })).exitCode, VERSION_NOT_A_REPOSITORY);
});




////////////////////////////////////////////////////////////////////////////
// List
////////////////////////////////////////////////////////////////////////////


test("the list: newest first, with the files each version changed, the current one marked", () => {
	write("board.sch", "R1 470\n");
	const one = save("R1 to 470");
	write("board.sch", "R1 1k\n");
	write("b.txt", "b\n");
	const two = save("R1 to 1k\nwith a body");
	assert.ok(one.saved && two.saved);

	const { versions, more } = list();

	assert.equal(more, false);
	assert.deepEqual(versions.map((version) => version.sha), [two.id, one.id, git(app, "rev-list", "--max-parents=0", "HEAD")]);
	assert.deepEqual(versions.map((version) => version.title), ["R1 to 1k", "R1 to 470", FILES_FIRST_COMMIT_MESSAGE]);
	assert.deepEqual(versions.map((version) => version.current), [true, false, false]);
	assert.deepEqual(versions[0].files.sort(), ["b.txt", "board.sch"]);
	assert.deepEqual(versions[1].files, ["board.sch"]);
	assert.deepEqual(versions[2].files.sort(), [".gitignore", "board.sch"]);
	assert.ok(versions.every((version) => !Number.isNaN(Date.parse(version.date)) && version.moreFiles === 0));
});


test("the list pages: count, skip and whether there are older ones", () => {
	for (const n of [1, 2, 3, 4]) {
		write("board.sch", `${n}\n`);
		save(`v${n}`);
	}
	const first = list(0, 2);
	assert.deepEqual(first.versions.map((version) => version.title), ["v4", "v3"]);
	assert.equal(first.more, true);
	const last = list(4, 2);
	assert.deepEqual(last.versions.map((version) => version.title), [FILES_FIRST_COMMIT_MESSAGE]);
	assert.equal(last.more, false);
	assert.equal(last.versions[0].current, false);
});


test("the list caps the file names per version and counts the rest", () => {
	for (let n = 0; n < FILES_VERSION_FILES_SHOWN + 5; n += 1) {
		write(`many/f${n}.txt`, "x\n");
	}
	save("many");
	const [version] = list(0, 1).versions;
	assert.equal(version.files.length, FILES_VERSION_FILES_SHOWN);
	assert.equal(version.moreFiles, 5);
});


test("the list parser ignores noise and an empty answer", () => {
	assert.deepEqual(parseVersionList("", 30), { versions: [], more: false });
	assert.deepEqual(parseVersionList("TIP nope\n\x1enot-a-hash\x1fx\x1fy\x1f\n", 30), { versions: [], more: false });
});




////////////////////////////////////////////////////////////////////////////
// Read a version
////////////////////////////////////////////////////////////////////////////


test("show: the files of a version and one file's old text, exactly, working copy untouched", () => {
	write("board.sch", "R1 470\n\n\n");
	write("sub/a b.txt", "  leading spaces\nno newline at end");
	const old = save("old");
	write("board.sch", "R1 1k\n");
	unlinkSync(path.join(app, "sub", "a b.txt"));
	save("new");
	write("board.sch", "unsaved\n");
	assert.ok(old.saved);

	const files = bash(versionFilesScript(app, old.id));
	assert.equal(files.exitCode, 0, files.stderr);
	assert.deepEqual(parseVersionFiles(files.stdout), { files: [".gitignore", "board.sch", "sub/a b.txt"], truncated: false });

	const board = bash(versionFileScript(app, old.id, "board.sch"));
	assert.equal(board.exitCode, 0, board.stderr);
	assert.equal(parseVersionFile(board.stdout), "R1 470\n\n\n");
	assert.equal(parseVersionFile(bash(versionFileScript(app, old.id, "sub/a b.txt")).stdout), "  leading spaces\nno newline at end");

	assert.equal(read("board.sch"), "unsaved\n");
	assert.equal(status(), "M board.sch");
});


test("the largest file read back is 4 MiB, the working-file limit: just under is read whole, just over is refused", () => {
	assert.equal(FILES_VERSION_MAX_FILE_BYTES, 4 * 1024 * 1024);
	// Under the providers' output cap, with room for the end mark.
	assert.ok(FILES_VERSION_MAX_FILE_BYTES + 1024 < OUTPUT_CAP_BYTES);
	// A real board is 1,049,695 bytes: over the old 1,000,000 limit.
	const line = "<wire x1=\"0\" y1=\"0\" x2=\"2.54\" y2=\"0\" width=\"0.1524\" layer=\"91\"/>\n";
	const fill = (bytes: number) => line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes - 1) + "\n";
	const under = fill(FILES_VERSION_MAX_FILE_BYTES - 1);
	const exact = fill(FILES_VERSION_MAX_FILE_BYTES);
	const board = fill(1_049_695);
	const over = fill(FILES_VERSION_MAX_FILE_BYTES + 1);
	write("under.brd", under);
	write("exact.brd", exact);
	write("board.brd", board);
	write("over.brd", over);
	const saved = save("big files");
	assert.ok(saved.saved);
	for (const [name, text] of [["under.brd", under], ["exact.brd", exact], ["board.brd", board]] as const) {
		const result = bash(versionFileScript(app, saved.id, name));
		assert.equal(result.exitCode, 0, `${name}: ${result.stderr}`);
		assert.equal(parseVersionFile(result.stdout), text, name);
	}
	assert.equal(bash(versionFileScript(app, saved.id, "over.brd")).exitCode, VERSION_FILE_TOO_LARGE);
});


test("show refuses: a file not in the version, a folder, a binary, a large file, a commit not on main", () => {
	write("bin.dat", "a\u0000b");
	write("big.txt", "x".repeat(FILES_VERSION_MAX_FILE_BYTES + 1));
	const saved = save("files");
	assert.ok(saved.saved);
	assert.equal(bash(versionFileScript(app, saved.id, "missing.txt")).exitCode, VERSION_FILE_NOT_FOUND);
	write("sub/x.txt", "x\n");
	const withFolder = save("folder");
	assert.ok(withFolder.saved);
	assert.equal(bash(versionFileScript(app, withFolder.id, "sub")).exitCode, VERSION_FILE_NOT_FOUND);
	assert.equal(bash(versionFileScript(app, saved.id, "bin.dat")).exitCode, VERSION_FILE_BINARY);
	assert.equal(bash(versionFileScript(app, saved.id, "big.txt")).exitCode, VERSION_FILE_TOO_LARGE);

	// A commit that exists but is not on main, and one that does not exist.
	git(app, "checkout", "-q", "-b", "side");
	write("side.txt", "s\n");
	git(app, "add", "-A");
	git(app, "-c", "user.name=x", "-c", "user.email=x@x", "commit", "-q", "-m", "side");
	const side = git(app, "rev-parse", "HEAD");
	git(app, "checkout", "-q", "main");
	assert.equal(bash(versionFilesScript(app, side)).exitCode, VERSION_NOT_ON_MAIN);
	assert.equal(bash(versionFileScript(app, side, "side.txt")).exitCode, VERSION_NOT_ON_MAIN);
	assert.equal(bash(versionFilesScript(app, "0".repeat(40))).exitCode, VERSION_NOT_FOUND);
});


test("a cut-off file text is not taken for the whole", () => {
	assert.equal(parseVersionFile("half a fi"), null);
});




////////////////////////////////////////////////////////////////////////////
// Go back to a version
////////////////////////////////////////////////////////////////////////////


test("go back: the tree equals the old version, main keeps every version, ignored files stay", () => {
	write("board.sch", "R1 470\n");
	write("keep.txt", "k1\n");
	const old = save("old");
	write("board.sch", "R1 1k\n");
	write("added-later.txt", "later\n");
	unlinkSync(path.join(app, "keep.txt"));
	const newer = save("newer");
	write("unsaved.txt", "unsaved\n");
	write("snapshots/cache.bin", "kept\n");
	assert.ok(old.saved && newer.saved);

	const load = bash(loadVersionScript(app, old.id, ["."], VERSION_MAIN_FILES));
	assert.equal(load.exitCode, 0, load.stderr);

	// The working copy is the old version: what it had is back, what came
	// later (saved or not) is gone.
	assert.equal(read("board.sch"), "R1 470\n");
	assert.equal(read("keep.txt"), "k1\n");
	assert.equal(existsSync(path.join(app, "added-later.txt")), false);
	assert.equal(existsSync(path.join(app, "unsaved.txt")), false);
	// (Everything git can see, through a throwaway index, against the old
	// version's tree.)
	const tree = bash(`cd '${app}' && export GIT_INDEX_FILE='${root}/check.index' && git add -A && git write-tree; rm -f '${root}/check.index'`);
	assert.equal(tree.stdout, git(app, "rev-parse", `${old.id}^{tree}`));
	// main is untouched: still at the newer version, with all three.
	assert.equal(git(app, "rev-parse", "main"), newer.id);
	assert.equal(git(app, "rev-list", "--count", "main"), "3");
	assert.equal(git(app, "symbolic-ref", "--short", "HEAD"), "main");
	// Nothing is staged: it is a change in the working copy.
	assert.equal(git(app, "diff", "--cached", "--name-only"), "");
	ignoredFileKept();

	// Saved, it is a new version on top.
	const again = save("Back to old");
	assert.ok(again.saved);
	assert.equal(git(app, "rev-list", "--count", "main"), "4");
	assert.equal(git(app, "rev-parse", "main^{tree}"), git(app, "rev-parse", `${old.id}^{tree}`));
	assert.equal(list().versions.length, 4);
	ignoredFileKept();
});


test("go back to the first version, even an empty one", () => {
	const emptyRoot = path.join(root, "empty");
	assert.equal(bash(filesRepoInitScript(emptyRoot, AUTHOR)).exitCode, 0);
	const first = git(emptyRoot, "rev-parse", "HEAD");
	writeFileSync(path.join(emptyRoot, "a.txt"), "a\n");
	assert.equal(bash(saveVersionScript(emptyRoot, "a", AUTHOR)).exitCode, 0);
	writeFileSync(path.join(emptyRoot, "b.txt"), "b\n");

	const load = bash(loadVersionScript(emptyRoot, first, ["."], VERSION_MAIN_FILES));
	assert.equal(load.exitCode, 0, load.stderr);
	assert.equal(existsSync(path.join(emptyRoot, "a.txt")), false);
	assert.equal(existsSync(path.join(emptyRoot, "b.txt")), false);
	assert.equal(git(emptyRoot, "rev-list", "--count", "main"), "2");
});


test("go back refuses a commit that is not on main, touching nothing", () => {
	git(app, "checkout", "-q", "-b", "side");
	write("side.txt", "s\n");
	git(app, "add", "-A");
	git(app, "-c", "user.name=x", "-c", "user.email=x@x", "commit", "-q", "-m", "side");
	const side = git(app, "rev-parse", "HEAD");
	git(app, "checkout", "-q", "main");
	write("board.sch", "unsaved\n");
	assert.equal(bash(loadVersionScript(app, side, ["."], VERSION_MAIN_FILES)).exitCode, VERSION_NOT_ON_MAIN);
	assert.equal(bash(loadVersionScript(app, "0".repeat(40), ["."], VERSION_MAIN_FILES)).exitCode, VERSION_NOT_FOUND);
	assert.equal(read("board.sch"), "unsaved\n");
});


test("a site's load script is as before: origin/main, its own folders", () => {
	const script = loadVersionScript("/vercel/sandbox/app", "a".repeat(40), ["app", "content"]);
	assert.match(script, /git merge-base --is-ancestor a{40} origin\/main/);
	assert.match(script, /for root in app content; do/);
});
