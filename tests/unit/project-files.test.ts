// @/tests/unit/project-files.test.ts
//
// A project that is just a folder of files (HARNESS_PROJECT=files): the
// setting itself (projectKind in services/harness/config.ts), the shell
// text that gives the folder its own repository
// (services/harness/project-files.ts), run here against a real git in a
// temporary folder, and Claude Code's tool rules for such a project
// (claudeCodeFilesToolRules in steps/claude-code-args.ts).
//
// It imports config.ts, project-files.ts and claude-code-args.ts only:
// the steps import "server-only", which throws outside Next's server build.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { FILES_AGENT_SHELL_ALLOWED, projectKind } from "../../services/harness/config";
import { FILES_FIRST_COMMIT_MESSAGE, filesRepoInitScript } from "../../services/harness/project-files";
import { claudeCodeArgs, claudeCodeFilesToolRules, claudeCodeToolRules, claudeCodeToolRulesFor, FILES_AGENT_SHELL_NOTE } from "../../services/harness/steps/claude-code-args";






const before = process.env.HARNESS_PROJECT;

afterEach(() => {
	if (before === undefined) {
		delete process.env.HARNESS_PROJECT;
	} else {
		process.env.HARNESS_PROJECT = before;
	}
});




////////////////////////////////////////////////////////////////////////////
// The setting
////////////////////////////////////////////////////////////////////////////


test("unset or empty is website", () => {
	delete process.env.HARNESS_PROJECT;
	assert.equal(projectKind(), "website");
	process.env.HARNESS_PROJECT = "";
	assert.equal(projectKind(), "website");
	process.env.HARNESS_PROJECT = "  ";
	assert.equal(projectKind(), "website");
});


test("website and files are themselves", () => {
	process.env.HARNESS_PROJECT = "website";
	assert.equal(projectKind(), "website");
	process.env.HARNESS_PROJECT = " files ";
	assert.equal(projectKind(), "files");
});


test("anything else throws, naming both accepted values", () => {
	process.env.HARNESS_PROJECT = "folder";
	assert.throws(() => projectKind(), /HARNESS_PROJECT is "folder".*"website".*"files"/);
	process.env.HARNESS_PROJECT = "Files";
	assert.throws(() => projectKind(), /HARNESS_PROJECT/);
});




////////////////////////////////////////////////////////////////////////////
// The folder's own repository
////////////////////////////////////////////////////////////////////////////


const AUTHOR = { name: "harness-bot", email: "harness-bot@users.noreply.github.com" };

// No global or system git config: the test must not depend on the machine's.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", HOME: os.tmpdir() };

function bash(script: string) {
	return execFileSync("bash", ["-c", script], { encoding: "utf8", env: GIT_ENV });
}

function git(dir: string, ...args: string[]) {
	return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: GIT_ENV }).trim();
}

function tempFolder() {
	return mkdtempSync(path.join(os.tmpdir(), "files-project-"));
}


test("the init script quotes the folder and author, and never clones", () => {
	const script = filesRepoInitScript("/vercel/sandbox/app", AUTHOR);
	assert.match(script, /cd '\/vercel\/sandbox\/app'/);
	assert.match(script, /test -e \.git \|\| \{ git init -q && git symbolic-ref HEAD refs\/heads\/main; \}/);
	assert.match(script, /--allow-empty/);
	assert.doesNotMatch(script, /clone|fetch|push|npm/);
	assert.match(filesRepoInitScript("/a b/it's", AUTHOR), /cd '\/a b\/it'\\''s'/);
});


test("a folder of files gets main and one commit of what it holds, ignored files left out", () => {
	const root = tempFolder();
	const app = path.join(root, "app");
	try {
		mkdirSync(path.join(app, "schematics", "snapshots"), { recursive: true });
		writeFileSync(path.join(app, "board.sch"), "<eagle/>\n");
		writeFileSync(path.join(app, ".gitignore"), "schematics/snapshots/\n");
		writeFileSync(path.join(app, "schematics", "snapshots", "old.sch"), "<eagle/>\n");

		bash(filesRepoInitScript(app, AUTHOR));

		assert.equal(git(app, "symbolic-ref", "--short", "HEAD"), "main");
		assert.equal(git(app, "log", "--format=%s|%an"), `${FILES_FIRST_COMMIT_MESSAGE}|harness-bot`);
		assert.deepEqual(git(app, "ls-files").split("\n"), [".gitignore", "board.sch"]);
		assert.equal(git(app, "status", "--porcelain=v1", "-uall"), "");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});


test("an empty folder (even one that does not exist yet) gets an empty first commit", () => {
	const root = tempFolder();
	const app = path.join(root, "app");
	try {
		bash(filesRepoInitScript(app, AUTHOR));
		assert.equal(git(app, "rev-list", "--count", "HEAD"), "1");
		assert.equal(git(app, "ls-files"), "");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});


test("run again it changes nothing: no second commit, edits stay uncommitted", () => {
	const root = tempFolder();
	const app = path.join(root, "app");
	try {
		mkdirSync(app);
		writeFileSync(path.join(app, "board.sch"), "one\n");
		bash(filesRepoInitScript(app, AUTHOR));
		const head = git(app, "rev-parse", "HEAD");
		writeFileSync(path.join(app, "board.sch"), "two\n");
		writeFileSync(path.join(app, "new.sch"), "new\n");

		bash(filesRepoInitScript(app, AUTHOR));

		assert.equal(git(app, "rev-parse", "HEAD"), head);
		assert.deepEqual(git(app, "status", "--porcelain=v1", "-uall").split("\n").map((line) => line.trim()).sort(), ["?? new.sch", "M board.sch"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});


test("a repository with no commit yet gets its first one; one with history is left alone", () => {
	const root = tempFolder();
	try {
		const unborn = path.join(root, "unborn");
		mkdirSync(unborn);
		git(unborn, "init", "-q");
		writeFileSync(path.join(unborn, "a.txt"), "a\n");
		bash(filesRepoInitScript(unborn, AUTHOR));
		assert.equal(git(unborn, "ls-files"), "a.txt");

		const used = path.join(root, "used");
		mkdirSync(used);
		git(used, "init", "-q");
		writeFileSync(path.join(used, "a.txt"), "a\n");
		git(used, "add", "-A");
		git(used, "-c", "user.name=someone", "-c", "user.email=s@example.com", "commit", "-q", "-m", "theirs");
		bash(filesRepoInitScript(used, AUTHOR));
		assert.equal(git(used, "log", "--format=%s"), "theirs");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});




////////////////////////////////////////////////////////////////////////////
// What the agent may do in a folder of files
////////////////////////////////////////////////////////////////////////////


test("files rules: any edit in the folder, never .git, git's read-only views only", () => {
	const rules = claudeCodeFilesToolRules(["git status*", "git diff*"]);
	assert.deepEqual(rules, {
		allowedTools: ["Edit(/**)", "Bash(git status*)", "Bash(git diff*)"],
		disallowedTools: [
			"WebFetch",
			"WebSearch",
			"AskUserQuestion",
			"Edit(/.git)",
			"Edit(/.git/**)",
			"Read(/.git)",
			"Read(/.git/**)",
			"Bash(git *--output*)",
			"Bash(git *--no-index*)",
			"Bash(git * /*)",
			"Bash(git *../*)",
			"Bash(git * ..)",
			"Bash(git * ~*)",
			"Bash(git *$*)",
		],
	});
});


test("files rules: the real shell list is read-only git, and nothing website-shaped is left", () => {
	assert.deepEqual(FILES_AGENT_SHELL_ALLOWED, [
		"git status *", "git diff *", "git log *", "git show *",
		"git --no-pager status *", "git --no-pager diff *", "git --no-pager log *", "git --no-pager show *",
	]);
	const rules = claudeCodeFilesToolRules();
	const all = [...rules.allowedTools, ...rules.disallowedTools].join(",");
	assert.doesNotMatch(all, /npm|npx|curl|cat |ls\*|Edit\(\/app|Edit\(\/\.claude|Edit\(\/lib/);
	// Every allowed command is git's.
	for (const rule of rules.allowedTools.filter((entry) => entry.startsWith("Bash("))) {
		// Claude Code's documented form: the subcommand, a space, then the only * (no * before the subcommand).
		assert.match(rule, /^Bash\(git (--no-pager )?(status|diff|log|show) \*\)$/);
	}
});


test("the rules follow the project kind; a website's are exactly as before", () => {
	assert.deepEqual(claudeCodeToolRulesFor("website"), claudeCodeToolRules());
	assert.deepEqual(claudeCodeToolRulesFor("files"), claudeCodeFilesToolRules());
});


test("the files rules on the command line", () => {
	const session = "550e8400-e29b-41d4-a716-446655440000";
	const args = claudeCodeArgs({ prompt: "Change R1 to 470", sessionId: session, resume: false, ...claudeCodeFilesToolRules(["git status*"]) });
	assert.deepEqual(args.slice(args.indexOf("--allowedTools"), args.indexOf("--allowedTools") + 4), [
		"--allowedTools", "Edit(/**),Bash(git status*)",
		"--disallowedTools", "WebFetch,WebSearch,AskUserQuestion,Edit(/.git),Edit(/.git/**),Read(/.git),Read(/.git/**),Bash(git *--output*),Bash(git *--no-index*),Bash(git * /*),Bash(git *../*),Bash(git * ..),Bash(git * ~*),Bash(git *$*)",
	]);
});


// A stand-in for Claude Code's matching, as https://code.claude.com/docs/en/permissions
// ("Wildcard patterns") states it: everything before the first * as written,
// * as any text, and a trailing " *" also matching the bare command. Enough to
// check the lists against the commands they are meant to let through or stop;
// the real thing is tried by scripts/docker-trial/project-trial.ts (step 4d).
function ruleMatches(rule: string, command: string) {
	const pattern = rule.replace(/^Bash\(|\)$/g, "");
	const body = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
	const bare = pattern.endsWith(" *") && pattern.indexOf("*") === pattern.length - 1 ? `|${pattern.slice(0, -2).replace(/[.+?^${}()|[\]\\]/g, "\\$&")}` : "";
	return new RegExp(`^(?:${body}${bare})$`, "s").test(command);
}


test("files rules: git's four views run in their usual forms; writes, other folders and every other command do not", () => {
	const rules = claudeCodeFilesToolRules();
	const bash = (list: string[]) => list.filter((rule) => rule.startsWith("Bash("));
	const allowed = (command: string) => bash(rules.allowedTools).some((rule) => ruleMatches(rule, command)) && !bash(rules.disallowedTools).some((rule) => ruleMatches(rule, command));
	for (const command of [
		"git status", "git status --short", "git diff", "git diff -- board.sch", "git diff HEAD~1 -- sub/board.sch",
		"git log --oneline -5", "git log HEAD~3..HEAD", "git show HEAD --stat", "git show HEAD~1:board.sch",
		"git --no-pager log -3", "git diff --stat main..HEAD",
	]) {
		assert.equal(allowed(command), true, command);
	}
	for (const command of [
		"git diff --output=/tmp/x", "git log --output x.txt", "git show --output=x HEAD",
		"git diff --no-index a b", "git diff /etc/hostname board.sch", "git diff ../../etc/hostname board.sch",
		"git diff -- ..", "git diff ~/.bashrc board.sch", "git diff $HOME/.bashrc board.sch",
		"git -C /vercel/sandbox/app status", "git -c core.pager=x log", "git commit -m x", "git push", "git checkout -- board.sch",
		"git statusx", "touch x", "curl https://example.com", "node -e 1", "rm -rf .",
	]) {
		assert.equal(allowed(command), false, command);
	}
});


test("files runs are told which shell commands they have; a website's command line is unchanged", () => {
	const session = "550e8400-e29b-41d4-a716-446655440000";
	const files = claudeCodeArgs({ prompt: "Change R1 to 470", sessionId: session, resume: false, ...claudeCodeFilesToolRules(), appendSystemPrompt: FILES_AGENT_SHELL_NOTE });
	assert.equal(files[files.indexOf("--append-system-prompt") + 1], FILES_AGENT_SHELL_NOTE);
	assert.ok(files.indexOf("--append-system-prompt") < files.indexOf("--"));
	assert.match(FILES_AGENT_SHELL_NOTE, /git status, git diff, git log and git show/);
	const site = claudeCodeArgs({ prompt: "Change the hero", sessionId: session, resume: false, ...claudeCodeToolRules() });
	assert.ok(!site.includes("--append-system-prompt"));
	assert.throws(() => claudeCodeArgs({ prompt: "x", sessionId: session, resume: false, allowedTools: [], disallowedTools: [], appendSystemPrompt: "--help" }), /starts with/);
});
