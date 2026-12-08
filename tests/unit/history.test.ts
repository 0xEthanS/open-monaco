// @/tests/unit/history.test.ts
//
// Undo and redo (services/dev-environment/history.ts), run against a real
// git repository in a temporary folder. No sandbox, no network, no database.
//
// The restore is the run guard's own "undo" (helpers/run-guard.ts), the same
// script the sandbox runs, so what is tested here is what runs there.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { RUN_GUARD_HELPER } from "@/services/dev-environment/helpers/run-guard";
import {
	alignHistory,
	emptyHistory,
	HISTORY_LABEL_CHARS,
	HISTORY_MAX_STEPS,
	HISTORY_REFS,
	type HistoryFile,
	type HistoryShell,
	historyFilePath,
	historyLabel,
	historyNoteText,
	historyView,
	parseHistory,
	pushHistoryStep,
	readHistory,
	recordHistoryStep,
	resetHistory,
	stepTimeline,
	trimHistory,
	writeHistory,
} from "@/services/dev-environment/history";






// ============================================
// A site in a temporary folder
// ============================================
let root: string;
let shell: HistoryShell;


function git(...args: string[]) {
	return execFileSync("git", args, { cwd: shell.appDir, encoding: "utf8" }).trim();
}

function write(file: string, content: string) {
	const full = path.join(shell.appDir, file);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, content);
}

function read(file: string) {
	return readFileSync(path.join(shell.appDir, file), "utf8");
}

function exists(file: string) {
	return existsSync(path.join(shell.appDir, file));
}

// What `git status` lists, as the Changes dialog would.
function changedFiles() {
	// Not through git(): it trims, and a status line can start with a space.
	const status = execFileSync("git", ["status", "--porcelain=v1", "-uall"], { cwd: shell.appDir, encoding: "utf8" });
	return status.split("\n").filter(Boolean).map((line) => line.slice(3)).sort();
}

function pinnedRefs() {
	return git("for-each-ref", "--format=%(refname)", HISTORY_REFS).split("\n").filter(Boolean);
}

// The run guard's "undo", run the way runHelper runs it in the sandbox.
async function restore(tree: string) {
	const dir = path.join(shell.toolsDir, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), RUN_GUARD_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify({ tree }));
	const run = spawnSync("node", [path.join(dir, "helper.mjs"), "undo", path.join(dir, "payload.json")], { cwd: shell.appDir, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	const result = JSON.parse(run.stdout) as { ok: boolean; restored?: string[] };
	return result.ok ? result.restored ?? [] : null;
}

const undo = () => stepTimeline(shell, "undo", restore);
const redo = () => stepTimeline(shell, "redo", restore);

// A change the way runAgent makes one: align, edit, record.
async function change(label: string, edit: () => void, ref?: string) {
	await alignHistory(shell);
	edit();
	await recordHistoryStep(shell, { label, kind: "change", ref });
}

async function view() {
	const { history, headTree } = await readHistory(shell, { snapshot: false });
	return historyView(history, headTree);
}

const labels = async () => (await view()).steps.map((step) => `${step.label}${step.current ? "*" : ""}`).join(" | ");


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-history-"));
	const appDir = path.join(root, "app");
	const toolsDir = path.join(root, ".harness");
	mkdirSync(appDir);
	mkdirSync(toolsDir);
	shell = {
		appDir,
		toolsDir,
		run: async (script) => {
			const result = spawnSync("bash", ["-c", script], { encoding: "utf8" });
			return { exitCode: result.status ?? 1, stdout: result.stdout.trimEnd(), stderr: result.stderr.trim() };
		},
		writeFile: async (file, content) => writeFileSync(file, content),
	};

	git("init", "-q", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	write(".gitignore", "node_modules\n");
	write("app/page.tsx", "home v1\n");
	write("app/about/page.tsx", "about v1\n");
	write("node_modules/pkg/index.js", "installed\n");
	git("add", "-A");
	git("commit", "-q", "-m", "first");
});


afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






// ============================================
// Recording steps
// ============================================
describe("recording steps", () => {


	it("starts a timeline with one step and nothing to undo", async () => {
		await alignHistory(shell);
		const now = await view();
		assert.equal(await labels(), "Start*");
		assert.equal(now.canUndo, false);
		assert.equal(now.canRedo, false);
		assert.equal(now.steps[0].published, true);
	});


	it("adds a step for a change, named after the request", async () => {
		await change("Make the headline bigger", () => write("app/page.tsx", "home v2\n"), "toolu_1");
		const now = await view();
		assert.equal(await labels(), "Start | Make the headline bigger*");
		assert.equal(now.canUndo, true);
		assert.equal(now.undoLabel, "Make the headline bigger");
		assert.deepEqual(now.undoneRefs, []);
	});


	it("adds no step when a run changed no file", async () => {
		await change("What is the H1?", () => undefined);
		assert.equal(await labels(), "Start*");
	});


	it("turns files changed outside the timeline into their own step", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		write("app/about/page.tsx", "edited by something else\n");
		await alignHistory(shell);
		assert.equal(await labels(), "Start | A | Other changes*");
	});


	it("pins every step so git cannot clean it up, and unpins steps that are gone", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		await change("B", () => write("app/page.tsx", "home B\n"));
		assert.equal(pinnedRefs().length, 3);
		await undo();
		await change("C", () => write("app/page.tsx", "home C\n"));
		assert.equal(await labels(), "Start | A | C*");
		assert.equal(pinnedRefs().length, 3);
		// A pinned tree survives an aggressive clean-up.
		git("gc", "-q", "--prune=now");
		await undo();
		assert.equal(read("app/page.tsx"), "home A\n");
	});


	// What tells the chat "No change made": a run that left every file as it
	// was records no step, and says so.
	it("says whether a step was recorded", async () => {
		await alignHistory(shell);
		assert.equal(await recordHistoryStep(shell, { label: "nothing", kind: "change" }), false);
		write("app/page.tsx", "home v2\n");
		assert.equal(await recordHistoryStep(shell, { label: "edit", kind: "change" }), true);
		assert.equal(await recordHistoryStep(shell, { label: "again, no edit", kind: "change" }), false);
	});

	// A file rewritten with the same size in the same second git last looked
	// at it has the same size and timestamp as before (git compares the
	// timestamps to the second here). Git catches that only by comparing
	// with the index file's own timestamp, so the copy of the index a step is
	// built from must keep that timestamp. A plain copy stamped it "now",
	// and once that was a second later (a busy machine), the change was
	// missed: no step, as if nothing had changed. Here the timestamps are
	// set so that happens every time, not only under load.
	it("sees a same-size edit made in the same second git last looked", async () => {
		const second = new Date("2026-01-01T00:00:00Z");
		write("app/racy.tsx", "racy v1\n");
		utimesSync(path.join(shell.appDir, "app/racy.tsx"), second, second);
		git("add", "app/racy.tsx");
		git("commit", "-q", "-m", "racy");
		await alignHistory(shell);
		write("app/racy.tsx", "racy v2\n");
		utimesSync(path.join(shell.appDir, "app/racy.tsx"), second, second);
		utimesSync(path.join(shell.appDir, ".git/index"), second, second);
		assert.equal(await recordHistoryStep(shell, { label: "same size", kind: "change" }), true);
		await undo();
		assert.equal(read("app/racy.tsx"), "racy v1\n");
	});

	it("does not touch the working copy, the index or HEAD when recording", async () => {
		const head = git("rev-parse", "HEAD");
		write("app/page.tsx", "home v2\n");
		git("add", "app/page.tsx");
		const staged = git("diff", "--cached", "--name-only");
		await alignHistory(shell);
		await recordHistoryStep(shell, { label: "x", kind: "change" });
		assert.equal(git("rev-parse", "HEAD"), head);
		assert.equal(git("diff", "--cached", "--name-only"), staged);
		assert.equal(read("app/page.tsx"), "home v2\n");
		assert.equal(git("log", "--oneline").split("\n").length, 1);
	});


});






// ============================================
// Undo and redo
// ============================================
describe("undo and redo", () => {


	it("steps back and forward through edits to a file", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		await change("B", () => write("app/page.tsx", "home B\n"));

		await undo();
		assert.equal(read("app/page.tsx"), "home A\n");
		assert.equal(await labels(), "Start | A* | B");

		await undo();
		assert.equal(read("app/page.tsx"), "home v1\n");
		assert.deepEqual(changedFiles(), []);

		await redo();
		await redo();
		assert.equal(read("app/page.tsx"), "home B\n");
		assert.equal(await labels(), "Start | A | B*");
	});


	it("does nothing at either end of the timeline", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		assert.equal((await redo()).moved, null);
		await undo();
		assert.equal((await undo()).moved, null);
		assert.equal(read("app/page.tsx"), "home v1\n");
		assert.equal(await labels(), "Start* | A");
	});


	it("removes a file a change added, and brings it back on redo", async () => {
		await change("Add a page", () => write("app/new/page.tsx", "new page\n"));
		await undo();
		assert.equal(exists("app/new/page.tsx"), false);
		await redo();
		assert.equal(read("app/new/page.tsx"), "new page\n");
	});


	it("brings back a file a change deleted", async () => {
		await change("Remove about", () => rmSync(path.join(shell.appDir, "app/about/page.tsx")));
		assert.equal(exists("app/about/page.tsx"), false);
		await undo();
		assert.equal(read("app/about/page.tsx"), "about v1\n");
		await redo();
		assert.equal(exists("app/about/page.tsx"), false);
	});


	it("leaves no trace of an added file in Changes after undo (intent-to-add)", async () => {
		await change("Add a page", () => write("app/new/page.tsx", "new page\n"));
		// What getChanges does so new files show up in the diff.
		git("add", "-N", "app/new/page.tsx");
		await undo();
		assert.deepEqual(changedFiles(), []);
	});


	it("keeps earlier unpublished changes when undoing a later one", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		await change("B", () => write("app/about/page.tsx", "about B\n"));
		await undo();
		assert.equal(read("app/page.tsx"), "home A\n");
		assert.equal(read("app/about/page.tsx"), "about v1\n");
		assert.deepEqual(changedFiles(), ["app/page.tsx"]);
	});


	it("never touches ignored files such as node_modules", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		write("node_modules/pkg/index.js", "changed after the step\n");
		await undo();
		assert.equal(read("node_modules/pkg/index.js"), "changed after the step\n");
	});


	it("keeps files changed outside the timeline as a step before undoing", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		write("app/about/page.tsx", "edited by something else\n");
		await undo();
		assert.equal(await labels(), "Start | A* | Other changes");
		assert.equal(read("app/about/page.tsx"), "about v1\n");
		await redo();
		assert.equal(read("app/about/page.tsx"), "edited by something else\n");
	});


	it("changes nothing and reports it when the restore fails", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		await assert.rejects(() => stepTimeline(shell, "undo", async () => null), /Could not undo/);
		assert.equal(read("app/page.tsx"), "home A\n");
		assert.equal(await labels(), "Start | A*");
	});


});






// ============================================
// A new change after an undo
// ============================================
describe("a new change after an undo", () => {


	it("drops the redo steps and keeps showing them as undone", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"), "toolu_a");
		await change("B", () => write("app/page.tsx", "home B\n"), "toolu_b");
		await undo();
		assert.deepEqual((await view()).undoneRefs, ["toolu_b"]);

		await change("C", () => write("app/page.tsx", "home C\n"), "toolu_c");
		const now = await view();
		assert.equal(await labels(), "Start | A | C*");
		assert.equal(now.canRedo, false);
		assert.deepEqual(now.undoneRefs, ["toolu_b"]);
	});


	it("marks a change as made again after redo", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"), "toolu_a");
		await undo();
		assert.deepEqual((await view()).undoneRefs, ["toolu_a"]);
		await redo();
		assert.deepEqual((await view()).undoneRefs, []);
	});


});






// ============================================
// Discard and publish
// ============================================
describe("discard and publish", () => {


	// What discard() in index.ts does around `git reset --hard && git clean -fd`.
	async function discard() {
		await alignHistory(shell);
		git("reset", "-q", "--hard");
		git("clean", "-fdq");
		await recordHistoryStep(shell, { label: "Discard changes", kind: "discard" });
	}


	it("makes a discard a step that undo brings back, new files included", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		await change("Add a page", () => write("app/new/page.tsx", "new page\n"));
		await discard();
		assert.deepEqual(changedFiles(), []);
		assert.equal((await view()).undoLabel, "Discard changes");

		await undo();
		assert.equal(read("app/page.tsx"), "home A\n");
		assert.equal(read("app/new/page.tsx"), "new page\n");
	});


	it("adds no step when there was nothing to discard", async () => {
		await alignHistory(shell);
		await discard();
		assert.equal(await labels(), "Start*");
	});


	it("marks the step that matches the live site as published", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		git("add", "-A");
		git("commit", "-q", "-m", "publish");
		const now = await view();
		assert.deepEqual(now.steps.map((step) => step.published), [false, true]);
	});


	it("shows an undo past a publish as one unpublished change that takes it back", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		git("add", "-A");
		git("commit", "-q", "-m", "publish");
		await undo();
		assert.deepEqual(changedFiles(), ["app/page.tsx"]);
		assert.match(git("diff", "HEAD"), /^-home A$/m);
		assert.match(git("diff", "HEAD"), /^\+home v1$/m);
	});


	it("starts over when main changed from outside, keeping undone marks", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"), "toolu_a");
		await change("B", () => write("app/page.tsx", "home B\n"), "toolu_b");
		await undo();
		await resetHistory(shell);
		const now = await view();
		assert.equal(now.steps.length, 0);
		assert.equal(now.canUndo, false);
		assert.deepEqual(now.undoneRefs, ["toolu_b"]);
		assert.deepEqual(pinnedRefs(), []);
		// The next change starts a fresh timeline from the files as they are.
		await change("C", () => write("app/page.tsx", "home C\n"));
		assert.equal(await labels(), "Start | C*");
	});


});






// ============================================
// The list itself
// ============================================
describe("the list itself", () => {


	const TREE = "a".repeat(40);

	function filled(count: number): HistoryFile {
		const history = emptyHistory();
		for (let index = 0; index < count; index += 1) {
			pushHistoryStep(history, { tree: TREE, label: `step ${index}`, kind: "change" });
		}
		return history;
	}


	it("keeps at most the newest steps, and the pointer on the same step", () => {
		const history = filled(HISTORY_MAX_STEPS + 10);
		history.pointer = HISTORY_MAX_STEPS + 4;
		trimHistory(history);
		assert.equal(history.steps.length, HISTORY_MAX_STEPS);
		assert.equal(history.steps[0].label, "step 10");
		assert.equal(history.steps[history.pointer].label, `step ${HISTORY_MAX_STEPS + 4}`);
	});


	it("removes the pins of steps that fell off the front", async () => {
		await alignHistory(shell);
		const { history } = await readHistory(shell, { snapshot: false });
		const tree = history.steps[0].tree;
		for (let index = 0; index < HISTORY_MAX_STEPS + 5; index += 1) {
			pushHistoryStep(history, { tree, label: `step ${index}`, kind: "change" });
		}
		await writeHistory(shell, history);
		assert.equal(pinnedRefs().length, HISTORY_MAX_STEPS);
	});


	it("treats a missing, broken or foreign file as an empty timeline", async () => {
		assert.deepEqual(parseHistory(""), emptyHistory());
		assert.deepEqual(parseHistory("not json"), emptyHistory());
		assert.deepEqual(parseHistory(JSON.stringify({ version: 2, steps: [] })), emptyHistory());
		writeFileSync(historyFilePath(shell), "{ broken");
		await alignHistory(shell);
		assert.equal(await labels(), "Start*");
	});


	it("drops steps that are not safe to hand to git, and repairs the pointer", () => {
		const parsed = parseHistory(JSON.stringify({
			version: 1,
			pointer: 9,
			steps: [
				{ id: "abc123", tree: TREE, label: "ok", kind: "change", at: 1 },
				{ id: "abc124", tree: "$(rm -rf /)", label: "bad tree", kind: "change", at: 2 },
				{ id: "../x; rm", tree: TREE, label: "bad id", kind: "change", at: 3 },
			],
		}));
		assert.deepEqual(parsed.steps.map((step) => step.label), ["ok"]);
		assert.equal(parsed.pointer, 0);
	});


	it("shortens long requests and flattens line breaks for the label", () => {
		assert.equal(historyLabel("  make it\n\nbigger  "), "make it bigger");
		const long = historyLabel("x".repeat(300));
		assert.equal(long.length, HISTORY_LABEL_CHARS);
		assert.ok(long.endsWith("…"));
	});


	it("copes with a request full of shell characters", async () => {
		await change("Make it `bold` $(now) \"quoted\" ; rm -rf / 'ok'", () => write("app/page.tsx", "home A\n"), "toolu_a");
		assert.equal((await view()).undoLabel, "Make it `bold` $(now) \"quoted\" ; rm -rf / 'ok'");
		await undo();
		assert.equal(read("app/page.tsx"), "home v1\n");
	});


});






// ============================================
// What the agent is told
// ============================================
describe("what the agent is told", () => {


	it("lists the undos, redos and discards since the session's last run", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		const { history: before } = await readHistory(shell, { snapshot: false });
		assert.equal(historyNoteText(before, before.seq), null);

		await undo();
		await redo();
		const { history } = await readHistory(shell, { snapshot: false });
		const note = historyNoteText(history, before.seq) ?? "";
		assert.match(note, /undid this change: "A"/);
		assert.match(note, /redid this change: "A"/);
		assert.match(note, /read a file again before you edit it/);
		// Told once: nothing new after it has seen them.
		assert.equal(historyNoteText(history, history.seq), null);
	});


	it("says a discard was undone in words the agent can act on", async () => {
		await change("A", () => write("app/page.tsx", "home A\n"));
		await alignHistory(shell);
		git("reset", "-q", "--hard");
		await recordHistoryStep(shell, { label: "Discard changes", kind: "discard" });
		await undo();
		const { history } = await readHistory(shell, { snapshot: false });
		const note = historyNoteText(history, 0) ?? "";
		assert.match(note, /discarded all unpublished changes/);
		assert.match(note, /undid a discard/);
	});


});
