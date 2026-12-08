// @/tests/unit/versions.test.ts
//
// Version history: loading an earlier publish into the editor
// (services/dev-environment/versions.ts) and what the list shows for a
// commit (services/ci-cd/lib/site-history.ts).
//
// The load script is run against a real git repository in a temporary
// folder: the same script the sandbox runs. No sandbox, no network.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { isPublishCommit, versionTitle } from "@/services/ci-cd/lib/site-history";
import { PUBLISH_TRAILER } from "@/services/dev-environment/config";
import {
	isCommitSha,
	loadVersionScript,
	VERSION_NOT_FOUND,
	VERSION_NOT_ON_MAIN,
	VERSION_OTHER_LAYOUT,
	versionDay,
} from "@/services/dev-environment/versions";






// The folders a version is loaded into (EDITABLE_PATHS in the app).
const ROOTS = ["app", "components", "content", "public"];




let repo: string;


function git(...args: string[]) {
	return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}


function write(file: string, content: string) {
	mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
	writeFileSync(path.join(repo, file), content);
}


function read(file: string) {
	return readFileSync(path.join(repo, file), "utf8");
}


function commit(message: string) {
	git("add", "-A");
	git("commit", "-q", "-m", message);
	return git("rev-parse", "HEAD");
}


// origin/main is what the script checks a version against.
function markMain() {
	git("update-ref", "refs/remotes/origin/main", "HEAD");
}


function load(sha: string) {
	return spawnSync("bash", ["-c", loadVersionScript(repo, sha, ROOTS)], { encoding: "utf8" });
}


// Not through git(): that trims, and a status line can start with a space
// (" M file" is "changed, not staged").
function status() {
	return execFileSync("git", ["status", "--porcelain=v1", "-uall"], { cwd: repo, encoding: "utf8" }).split("\n").filter(Boolean).sort();
}






beforeEach(() => {
	repo = mkdtempSync(path.join(os.tmpdir(), "harness-versions-"));
	git("init", "-q", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "test");
	git("config", "commit.gpgsign", "false");
});


afterEach(() => {
	rmSync(repo, { recursive: true, force: true });
});






describe("loading an earlier version", () => {


	it("puts changed files back, removes added ones and restores deleted ones", () => {
		write("content/a.json", "one");
		write("content/gone.json", "was here");
		write("app/page.tsx", "page one");
		const first = commit("first");

		write("content/a.json", "two");
		rmSync(path.join(repo, "content/gone.json"));
		write("public/logo.png", "image");
		commit("second");
		markMain();

		const result = load(first);

		assert.equal(result.status, 0, result.stderr);
		assert.equal(read("content/a.json"), "one");
		assert.equal(read("content/gone.json"), "was here");
		assert.equal(existsSync(path.join(repo, "public/logo.png")), false);
		assert.equal(read("app/page.tsx"), "page one");
	});


	it("leaves it as an unpublished change: nothing staged, nothing committed", () => {
		write("content/a.json", "one");
		const first = commit("first");
		write("content/a.json", "two");
		const second = commit("second");
		markMain();

		assert.equal(load(first).status, 0);

		assert.equal(git("rev-parse", "HEAD"), second);
		assert.deepEqual(status(), [" M content/a.json"]);
		assert.equal(git("diff", "--cached", "--name-only"), "");
	});


	it("replaces unpublished work, including files that are new", () => {
		write("content/a.json", "one");
		const first = commit("first");
		write("content/a.json", "two");
		commit("second");
		markMain();

		write("content/a.json", "draft");
		write("content/draft.json", "not published");

		assert.equal(load(first).status, 0);

		assert.equal(read("content/a.json"), "one");
		assert.equal(existsSync(path.join(repo, "content/draft.json")), false);
	});


	it("touches nothing outside the folders it was given", () => {
		write("content/a.json", "one");
		write("package.json", "packages one");
		write("services/api.ts", "backend one");
		const first = commit("first");

		write("content/a.json", "two");
		write("package.json", "packages two");
		write("services/api.ts", "backend two");
		commit("second");
		markMain();

		assert.equal(load(first).status, 0);

		assert.equal(read("content/a.json"), "one");
		assert.equal(read("package.json"), "packages two");
		assert.equal(read("services/api.ts"), "backend two");
	});


	it("leaves gitignored files alone", () => {
		write(".gitignore", "content/cache/\n");
		write("content/a.json", "one");
		const first = commit("first");
		write("content/a.json", "two");
		commit("second");
		markMain();

		write("content/cache/built.json", "cache");

		assert.equal(load(first).status, 0);

		assert.equal(read("content/cache/built.json"), "cache");
	});


	it("loading the version main is at puts the folders back to it", () => {
		write("content/a.json", "one");
		const first = commit("first");
		markMain();

		write("content/a.json", "draft");
		write("content/draft.json", "not published");

		assert.equal(load(first).status, 0);
		assert.deepEqual(status(), []);
	});


	it("refuses a commit that does not exist", () => {
		write("content/a.json", "one");
		commit("first");
		markMain();

		assert.equal(load("0123456789abcdef0123456789abcdef01234567").status, VERSION_NOT_FOUND);
		assert.equal(read("content/a.json"), "one");
	});


	it("refuses a commit that is not one of main's", () => {
		write("content/a.json", "one");
		commit("first");
		markMain();

		// A commit in the repository, but on another branch.
		git("checkout", "-q", "-b", "elsewhere");
		write("content/a.json", "other branch");
		const other = commit("elsewhere");
		git("checkout", "-q", "main");

		assert.equal(load(other).status, VERSION_NOT_ON_MAIN);
		assert.equal(read("content/a.json"), "one");
	});


	it("refuses a version from another layout (no app folder) and touches nothing", () => {
		// The old layout: the site's pages under src/.
		write("src/app/page.tsx", "old home");
		write("content/a.json", "one");
		const first = commit("first");

		rmSync(path.join(repo, "src"), { recursive: true });
		write("app/page.tsx", "home");
		write("content/a.json", "two");
		commit("second");
		markMain();

		write("content/draft.json", "not published");

		assert.equal(load(first).status, VERSION_OTHER_LAYOUT);
		assert.equal(read("app/page.tsx"), "home");
		assert.equal(read("content/a.json"), "two");
		assert.equal(read("content/draft.json"), "not published");
	});


	it("only takes a full commit id", () => {
		assert.equal(isCommitSha("0123456789abcdef0123456789abcdef01234567"), true);
		assert.equal(isCommitSha("0123456"), false);
		assert.equal(isCommitSha("main"), false);
		assert.equal(isCommitSha("0123456789abcdef0123456789abcdef01234567; rm -rf ."), false);
		assert.equal(isCommitSha("0123456789ABCDEF0123456789abcdef01234567"), false);
		assert.equal(isCommitSha(undefined), false);
		assert.throws(() => loadVersionScript("/app", "HEAD; echo hi", ROOTS));
	});


});






describe("what the list and the undo step show", () => {


	it("a publish is a commit whose message carries the publish mark on its own line", () => {
		assert.equal(isPublishCommit(`New hero image\n\n${PUBLISH_TRAILER}`), true);
		assert.equal(isPublishCommit(`Update from Harness\n\n${PUBLISH_TRAILER}\n`), true);
		// Other systems' commits, whoever wrote them.
		assert.equal(isPublishCommit("Bump Next.js to 16.4.6 and drop inline handlers from captured markup"), false);
		assert.equal(isPublishCommit("Update from Harness"), false);
		// The words inside a sentence are not the mark.
		assert.equal(isPublishCommit(`Mention ${PUBLISH_TRAILER} in the docs`), false);
		assert.equal(isPublishCommit(""), false);
		assert.equal(isPublishCommit(null), false);
	});


	it("the title is the message's first line, without the publish mark", () => {
		assert.equal(versionTitle(`New hero image\n\n${PUBLISH_TRAILER}`), "New hero image");
		assert.equal(versionTitle("Update from Harness"), "Update from Harness");
		assert.equal(versionTitle("First line\n\nMore detail below"), "First line");
		assert.equal(versionTitle(PUBLISH_TRAILER), "");
		assert.equal(versionTitle(null), "");
	});


	it("the day is in the user's time zone when one is given", () => {
		// 01:51 UTC on the 15th is still the 14th in New York.
		const date = "2026-11-15T01:51:29Z";
		assert.equal(versionDay(date), "15 Nov 2026");
		assert.equal(versionDay(date, "America/New_York"), "14 Nov 2026");
		assert.equal(versionDay(date, "Not/A_Zone"), "15 Nov 2026");
		assert.equal(versionDay(date, "$(reboot)"), "15 Nov 2026");
		assert.equal(versionDay("not a date"), "");
	});


});
