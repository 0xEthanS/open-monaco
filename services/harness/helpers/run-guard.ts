// @/services/harness/helpers/run-guard.ts
//
// Injected helper: check what one agent run did to a site, and undo that run
// if it broke something.
//
// This script is NOT installed in the sandbox. runHelper() (steps/run-helper.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs before payload.json  -> records the working copy as it is
//                                           now, and whether it type-checks
//                                           and its home page loads
//   node helper.mjs after  payload.json  -> what the run changed, and every
//                                           check that got worse because of it
//   node helper.mjs undo   payload.json  -> puts the working copy back to how
//                                           "before" recorded it
//
// "As it is now" is a git tree object made from the whole working copy
// (through a throwaway index, so the real index and HEAD are never touched).
// That is what makes undo per run: unpublished changes from earlier runs are
// part of the recorded tree, so they are kept. Discard, by contrast, throws
// away everything since the last publish.
//
// The checks compare before with after, so a site that already had a problem
// is not blamed on the run:
//   1. type-check    fails now, passed before
//   2. lint          a changed file has more errors than it had before
//   3. pages         the home page, and any page whose page file changed,
//                    answers with a server error (the dev server answers 500
//                    for a compile error too)
//
// What it cannot see: errors that only happen in the browser (a click handler
// that throws). Those are reported by the bridge script while someone looks
// at the preview.
//
// The "before" result is remembered next to the helper folders
// (guard-baseline.json), keyed by tree: the tree after one run is usually the
// tree before the next, so the type-check is not repeated.
//
// It prints one JSON object on stdout: { ok: true, ... } or { ok: false, error }.
// It uses only Node's built-in modules.
//
// Like the other in-sandbox scripts this is a String.raw template, so it can't
// contain backticks or a dollar sign followed by a brace. After editing,
// write the string to a .mjs file and run node --check on it.




export const RUN_GUARD_HELPER = String.raw`
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const command = process.argv[2];
const payload = JSON.parse(readFileSync(process.argv[3], "utf8"));
// The helper sits in <tools>/run-<id>/helper.mjs; the baseline is kept in <tools>.
const toolsDir = path.dirname(path.dirname(process.argv[1]));
const baselineFile = path.join(toolsDir, "guard-baseline.json");

const TYPECHECK_TIMEOUT_MS = 150000;
const LINT_TIMEOUT_MS = 60000;
const PAGE_TIMEOUT_MS = 90000;
const MAX_LINT_FILES = 25;
const MAX_PAGES = 4;

function finish(result) {
	process.stdout.write(JSON.stringify(result));
	process.exit(0);
}

function git(args, options) {
	return execFileSync("git", args, Object.assign({ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, options || {}));
}

function tail(text, length) {
	const value = String(text || "").trim();
	return value.length > length ? "..." + value.slice(-length) : value;
}


// ---------- The working copy as a tree ----------
// Everything git would publish (tracked and new files, minus ignored ones),
// written as a tree object through a temporary index.
//
// The copy keeps the index file's own timestamp. Git trusts a file whose
// size and timestamp match what the index recorded, and catches an edit made
// in the same second it last looked only by comparing with the index file's
// timestamp; a copy stamped "now" hid a same-size edit made in that second
// (tests/unit/history.test.ts, "same-size edit").
function snapshot() {
	const index = path.join(os.tmpdir(), "harness-guard-index-" + process.pid);
	const gitDir = git(["rev-parse", "--git-dir"]).trim();
	try {
		const real = path.join(gitDir, "index");
		if (existsSync(real)) {
			copyFileSync(real, index);
			const stat = statSync(real);
			utimesSync(index, stat.atime, stat.mtime);
		}
		const env = Object.assign({}, process.env, { GIT_INDEX_FILE: index });
		git(["add", "-A"], { env: env });
		return git(["write-tree"], { env: env }).trim();
	} finally {
		rmSync(index, { force: true });
		rmSync(index + ".lock", { force: true });
	}
}

function namesBetween(from, to, filter) {
	const args = ["diff", "--name-only", "--no-renames", "-z"];
	if (filter) args.push("--diff-filter=" + filter);
	return git(args.concat([from, to])).split("\0").filter(Boolean);
}


// ---------- Checks ----------
// "pass", "fail" or "none" (no TypeScript config, or TypeScript not installed).
function typeCheck() {
	if (!existsSync("tsconfig.json") || !existsSync("node_modules/.bin/tsc")) return { result: "none", output: "" };
	// --incremental false: otherwise tsc writes tsconfig.tsbuildinfo into the repo.
	const run = spawnSync("node_modules/.bin/tsc", ["--noEmit", "--incremental", "false", "--pretty", "false"], {
		encoding: "utf8",
		timeout: TYPECHECK_TIMEOUT_MS,
		maxBuffer: 16 * 1024 * 1024,
	});
	// Killed by the timeout: not a verdict on the code.
	if (run.error || run.status === null) return { result: "none", output: "" };
	return { result: run.status === 0 ? "pass" : "fail", output: tail(run.stdout + run.stderr, 1500) };
}

function hasLint() {
	if (!existsSync("node_modules/.bin/eslint")) return false;
	return ["eslint.config.mjs", "eslint.config.js", "eslint.config.ts", "eslint.config.cjs"].some(function (file) { return existsSync(file); });
}

// ESLint's JSON report for some files -> { file: { errors, messages } }, or
// null when ESLint itself could not run (then lint is not judged at all).
function lintReport(args, input) {
	const run = spawnSync("node_modules/.bin/eslint", ["-f", "json", "--no-warn-ignored"].concat(args), {
		encoding: "utf8",
		timeout: LINT_TIMEOUT_MS,
		maxBuffer: 32 * 1024 * 1024,
		input: input,
	});
	let report;
	try { report = JSON.parse(run.stdout); } catch (error) { return null; }
	const byFile = {};
	report.forEach(function (entry) {
		const file = path.relative(process.cwd(), entry.filePath);
		const errors = (entry.messages || []).filter(function (message) { return message.severity === 2; });
		byFile[file] = {
			errors: errors.length,
			messages: errors.slice(0, 5).map(function (message) {
				return file + ":" + message.line + " " + message.message + (message.ruleId ? " (" + message.ruleId + ")" : "");
			}),
		};
	});
	return byFile;
}

// Lint errors a changed file has now that it did not have before the run.
function lintRegressions(before, changed) {
	if (!hasLint()) return [];
	const files = changed
		.filter(function (file) { return /\.(tsx?|jsx?|mjs|cjs)$/.test(file) && existsSync(file); })
		.slice(0, MAX_LINT_FILES);
	if (files.length === 0) return [];
	const now = lintReport(files);
	if (!now) return [];
	const worse = [];
	files.forEach(function (file) {
		const after = now[file];
		if (!after || after.errors === 0) return;
		// The file as it was before the run, linted under the same name.
		let was = 0;
		try {
			const source = git(["show", before + ":" + file], { stdio: ["ignore", "pipe", "ignore"] });
			const earlier = lintReport(["--stdin", "--stdin-filename", file], source);
			if (!earlier) return;
			was = earlier[file] ? earlier[file].errors : 0;
		} catch (error) {
			was = 0;
		}
		if (after.errors > was) worse.push({ file: file, before: was, after: after.errors, messages: after.messages });
	});
	return worse;
}

// The route a page file is served at, or null for a dynamic route (it has no
// single address to load).
function routeOf(file) {
	const match = /^(?:src\/)?app\/(.*?)\/?page\.(?:tsx|jsx|ts|js)$/.exec(file);
	if (!match) return null;
	const segments = match[1].split("/").filter(function (segment) {
		return segment && !(segment.charAt(0) === "(" && segment.charAt(segment.length - 1) === ")");
	});
	if (segments.some(function (segment) { return segment.charAt(0) === "[" || segment.charAt(0) === "@" || segment.charAt(0) === "_"; })) return null;
	return "/" + segments.join("/") + (segments.length > 0 ? "/" : "");
}

async function pageStatus(port, pathname) {
	try {
		const response = await fetch("http://localhost:" + port + pathname, {
			// Followed, so a trailing-slash redirect still ends at the page itself.
			redirect: "follow",
			signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
		});
		await response.arrayBuffer().catch(function () { return null; });
		return response.status;
	} catch (error) {
		return 0;
	}
}

function isBroken(status) {
	return status === 0 || status >= 500;
}

// What the dev server last complained about, for the agent to work from.
function devServerErrors() {
	try {
		const lines = readFileSync(".next/dev/logs/next-development.log", "utf8").split("\n");
		return lines
			.filter(function (line) { return line.indexOf('"level":"ERROR"') !== -1; })
			.slice(-3)
			.map(function (line) { return line.slice(0, 600); });
	} catch (error) {
		return [];
	}
}

function readBaseline() {
	try { return JSON.parse(readFileSync(baselineFile, "utf8")); } catch (error) { return null; }
}

function writeBaseline(value) {
	try { writeFileSync(baselineFile, JSON.stringify(value)); } catch (error) { /* only a cache */ }
}


// ---------- before ----------
if (command === "before") {
	const tree = snapshot();
	const known = readBaseline();
	const typecheck = known && known.tree === tree ? known.typecheck : typeCheck().result;
	const home = await pageStatus(payload.port, "/");
	writeBaseline({ tree: tree, typecheck: typecheck });
	finish({ ok: true, tree: tree, typecheck: typecheck, home: home });
}


// ---------- after ----------
if (command === "after") {
	const before = payload.before;
	const tree = snapshot();
	const changedFiles = namesBetween(before.tree, tree);
	if (changedFiles.length === 0) {
		finish({ ok: true, tree: tree, changedFiles: [], reasons: [], details: [] });
	}

	const reasons = [];
	const details = [];

	const typecheck = typeCheck();
	if (typecheck.result === "fail" && before.typecheck !== "fail") {
		reasons.push("The type-check fails after the change.");
		details.push("Type-check output:\n" + typecheck.output);
	}

	lintRegressions(before.tree, changedFiles).forEach(function (entry) {
		reasons.push("Lint reports new errors in " + entry.file + " (" + entry.before + " before, " + entry.after + " now).");
		details.push("Lint errors in " + entry.file + ":\n" + entry.messages.join("\n"));
	});

	const routes = ["/"];
	changedFiles.forEach(function (file) {
		const route = routeOf(file);
		if (route && routes.indexOf(route) === -1 && routes.length < MAX_PAGES) routes.push(route);
	});
	let pageBroke = false;
	for (const route of routes) {
		const status = await pageStatus(payload.port, route);
		if (!isBroken(status)) continue;
		// A home page that was already broken is not this run's doing.
		if (route === "/" && isBroken(before.home)) continue;
		pageBroke = true;
		reasons.push("The page " + route + " stopped loading (" + (status === 0 ? "no answer" : "status " + status) + ").");
	}
	if (pageBroke) {
		const errors = devServerErrors();
		if (errors.length > 0) details.push("The dev server's last errors:\n" + errors.join("\n"));
	}

	// Remember the verdict for this tree; it is the next run's starting point.
	if (typecheck.result !== "none") writeBaseline({ tree: tree, typecheck: typecheck.result });

	finish({ ok: true, tree: tree, changedFiles: changedFiles, reasons: reasons, details: details });
}


// ---------- undo ----------
if (command === "undo") {
	const target = payload.tree;
	const now = snapshot();
	if (now === target) finish({ ok: true, restored: [] });

	const touched = namesBetween(target, now);
	// Files the run created: git restore leaves untracked files alone.
	namesBetween(target, now, "A").forEach(function (file) {
		try { unlinkSync(file); } catch (error) { /* already gone */ }
	});
	// Everything else back to how the recorded tree has it. The index is not touched.
	const others = namesBetween(target, now, "MDT");
	for (let start = 0; start < others.length; start += 200) {
		git(["restore", "-q", "--source=" + target, "--worktree", "--"].concat(others.slice(start, start + 200)));
	}

	if (snapshot() !== target) {
		finish({ ok: false, error: "The working copy could not be put back to how it was before the run." });
	}
	finish({ ok: true, restored: touched });
}


finish({ ok: false, error: "Unknown command: " + command });
`;
