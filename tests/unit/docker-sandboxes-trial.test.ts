// @/tests/unit/docker-sandboxes-trial.test.ts
//
// The pure parts of the by-hand Docker Sandboxes trial
// (scripts/docker-sandboxes-trial/lib.ts): hiding key-shaped values, its
// flags, and reading what its scripts print inside the sandbox. Nothing here
// runs sbx. The "keys" are made up here, built in pieces so no file holds
// anything that looks like a real one.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
	countKeyShaped,
	firstLines,
	formatSummary,
	guessRunningField,
	initTools,
	KEY_PATTERN_SOURCE,
	parseFlags,
	parseKv,
	parseProbe,
	parseScan,
	REDACTED,
	redactKeys,
	STEPS,
} from "../../scripts/docker-sandboxes-trial/lib";






const FAKE_KEY = ["sk", "ant", "api03", "Ab3_x-".repeat(6)].join("-");
const SHORT = ["sk", "ant", "short"].join("-");




test("the redactor hides a key-shaped value and keeps the rest", () => {
	const text = `before ANTHROPIC_API_KEY=${FAKE_KEY} after\nsecond ${FAKE_KEY}`;
	const hidden = redactKeys(text);
	assert.equal(hidden.includes(FAKE_KEY), false);
	assert.equal(hidden.includes("sk-ant-api03"), false);
	assert.equal(hidden, `before ANTHROPIC_API_KEY=${REDACTED} after\nsecond ${REDACTED}`);
	assert.equal(countKeyShaped(text), 2);
});


test("the redactor leaves short or unrelated text alone", () => {
	assert.equal(redactKeys(`prefix ${SHORT} proxy-managed`), `prefix ${SHORT} proxy-managed`);
	assert.equal(countKeyShaped("proxy-managed"), 0);
	assert.equal(redactKeys(""), "");
});


test("firstLines redacts, skips blank lines and cuts long ones", () => {
	const lines = firstLines(`\n${FAKE_KEY}\n\n${"x".repeat(300)}\nthree\nfour`, 3, 50);
	assert.equal(lines.length, 3);
	assert.equal(lines[0], REDACTED);
	assert.equal(lines[1].length, 51);
	assert.equal(lines.join("\n").includes(FAKE_KEY), false);
});


test("the pattern is one that grep -E reads the same way", () => {
	assert.equal(KEY_PATTERN_SOURCE, "sk-ant-[A-Za-z0-9_-]{20,}");
	assert.equal(new RegExp(KEY_PATTERN_SOURCE).test(FAKE_KEY), true);
});




test("flags: defaults, --keep, --model-call, --only by number and slug", () => {
	assert.deepEqual(parseFlags([]), { keep: false, modelCall: false, only: null, help: false });
	const flags = parseFlags(["--keep", "--model-call", "--only", "4,network", "--only=16"]);
	assert.equal(flags.keep, true);
	assert.equal(flags.modelCall, true);
	assert.deepEqual([...(flags.only ?? [])].sort((a, b) => a - b), [4, 9, 16]);
	assert.equal(parseFlags(["-h"]).help, true);
});


test("flags: anything not understood throws", () => {
	assert.throws(() => parseFlags(["--kep"]), /Unknown argument/);
	assert.throws(() => parseFlags(["--only"]), /needs a list/);
	assert.throws(() => parseFlags(["--only", "--keep"]), /needs a list/);
	assert.throws(() => parseFlags(["--only", "99"]), /no step/);
	assert.throws(() => parseFlags(["--only", "nope"]), /no step/);
	assert.throws(() => parseFlags(["--only", ","]), /at least one/);
});


test("the steps are numbered 1-16, each with a unique slug and something it settles", () => {
	assert.deepEqual(STEPS.map((s) => s.n), Array.from({ length: 16 }, (_, i) => i + 1));
	assert.equal(new Set(STEPS.map((s) => s.slug)).size, STEPS.length);
	for (const step of STEPS) {
		assert.ok(step.settles.length > 0, `step ${step.n}`);
		assert.ok(step.limitMs > 0);
	}
	assert.deepEqual(STEPS.filter((s) => s.modelCall).map((s) => s.n), [12, 13]);
});




test("parseKv reads name=value pairs", () => {
	assert.deepEqual(parseKv("env name=ANTHROPIC_API_KEY set=yes length=13 placeholder=yes"), { name: "ANTHROPIC_API_KEY", set: "yes", length: "13", placeholder: "yes" });
	assert.deepEqual(parseKv(" pid=12 comm= "), { pid: "12", comm: "" });
});


test("parseScan reads the scan's counts and paths", () => {
	const report = parseScan([
		"sudo=yes",
		"proc1 readable=yes",
		"procs readable=14 unreadable=2",
		"prochit 77 node 1",
		"hit /home/agent/.config/x.json:3",
		"hit /tmp/odd:name.txt:1",
		"hit /tmp/zero:0",
		"dir /home/agent scanned errors=0",
		"dir /root missing",
		"dir /etc scanned errors=4",
	].join("\n"));
	assert.equal(report.sudo, true);
	assert.equal(report.proc1Readable, true);
	assert.equal(report.procsReadable, 14);
	assert.equal(report.procsUnreadable, 2);
	assert.deepEqual(report.procHits, [{ pid: "77", comm: "node", count: 1 }]);
	assert.deepEqual(report.fileHits, [{ path: "/home/agent/.config/x.json", count: 3 }, { path: "/tmp/odd:name.txt", count: 1 }]);
	assert.deepEqual(report.dirs, [
		{ dir: "/home/agent", status: "scanned", errors: 0 },
		{ dir: "/root", status: "missing", errors: 0 },
		{ dir: "/etc", status: "scanned", errors: 4 },
	]);
	assert.equal(parseScan("").proc1Readable, false);
});


test("parseProbe reads the request script's three lines", () => {
	assert.deepEqual(parseProbe("via=curl exit=0 result=404 0.215\nbody=not found\nerr="), { via: "curl", exit: 0, httpCode: 404, seconds: 0.215, body: "not found", err: "" });
	assert.deepEqual(parseProbe("via=curl exit=28 result=000 20.001\nbody=\nerr=curl: (28) timed out"), { via: "curl", exit: 28, httpCode: 0, seconds: 20.001, body: "", err: "curl: (28) timed out" });
	assert.equal(parseProbe("nothing"), null);
});


test("initTools finds the tool list in the system/init line", () => {
	const stream = [
		"not json",
		JSON.stringify({ type: "system", subtype: "init", tools: ["Read", "Edit", "Bash"] }),
		JSON.stringify({ type: "result", subtype: "success" }),
	].join("\n");
	assert.deepEqual(initTools(stream), ["Read", "Edit", "Bash"]);
	assert.equal(initTools("{}"), null);
});


test("guessRunningField finds a field that reads as a state", () => {
	assert.deepEqual(guessRunningField({ name: "dev-x", status: "running" }), { key: "status", value: "running", running: true });
	assert.deepEqual(guessRunningField({ name: "dev-x", phase: "Stopped" }), { key: "phase", value: "Stopped", running: false });
	assert.deepEqual(guessRunningField({ name: "dev-x", running: true }), { key: "running", value: "true", running: true });
	assert.deepEqual(guessRunningField({ name: "dev-x", detached: true }), { running: null });
});


test("the summary redacts and lists every step", () => {
	const table = formatSummary([
		{ n: 1, title: "one", verdict: "PASS", sentence: "fine" },
		{ n: 11, title: "key", verdict: "FAIL", sentence: `found ${FAKE_KEY}` },
	]);
	assert.equal(table.includes(FAKE_KEY), false);
	assert.match(table, /PASS/);
	assert.match(table, /FAIL/);
});
