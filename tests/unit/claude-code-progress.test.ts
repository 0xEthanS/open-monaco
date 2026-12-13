// @/tests/unit/claude-code-progress.test.ts
//
// What a Claude Code run has done so far (services/harness/steps/
// claude-code-progress.ts): stream-json lines into plain events, offsets,
// and the two in-sandbox scripts (the runner and the reader), run here with
// the local bash against temporary files. Nothing here runs `claude`: the
// fixtures are written from the documented line shapes
// (https://code.claude.com/docs/en/agent-sdk/typescript) and a fake
// `claude` stands in for the runner test.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import {
	CLAUDE_CODE_RUNNER,
	hideSecrets,
	PROGRESS_EVENTS_MOST,
	PROGRESS_READER,
	PROGRESS_SEPARATOR,
	relativeToApp,
	runProgressEvents,
	runProgressFromOutput,
} from "../../services/harness/steps/claude-code-progress";






const APP = "/vercel/sandbox/app";
const SESSION = "550e8400-e29b-41d4-a716-446655440000";
const FAKE_KEY = "sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE_not-a-real-key";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

const assistant = (content: unknown[], parent: string | null = null) => line({ type: "assistant", session_id: SESSION, parent_tool_use_id: parent, message: { role: "assistant", content } });
const user = (content: unknown[], parent: string | null = null) => line({ type: "user", session_id: SESSION, parent_tool_use_id: parent, message: { role: "user", content } });


// A run as the stream shows it.
const RUN = [
	line({ type: "system", subtype: "init", session_id: SESSION, cwd: APP, tools: ["Read", "Edit", "Bash"], model: "claude-x", apiKeySource: "ANTHROPIC_API_KEY" }),
	assistant([{ type: "thinking", thinking: "secret plan with board.sch", signature: "abc" }]),
	assistant([{ type: "text", text: "  I'll look at the board first.  " }]),
	assistant([{ type: "tool_use", id: "toolu_read1", name: "Read", input: { file_path: `${APP}/board.sch` } }]),
	user([{ type: "tool_result", tool_use_id: "toolu_read1", content: "<part name=\"R1\" value=\"150\"/> FILE CONTENTS" }]),
	assistant([{ type: "tool_use", id: "toolu_edit1", name: "Edit", input: { file_path: `${APP}/board.sch`, old_string: "value=\"150\" OLDSTRING", new_string: `value="470" ${FAKE_KEY}` } }]),
	user([{ type: "tool_result", tool_use_id: "toolu_edit1", content: "The file has been updated." }]),
	assistant([{ type: "tool_use", id: "toolu_bash1", name: "Bash", input: { command: "git   status\n --short", description: "see changes" } }]),
	line({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: "toolu_bash1", message: "denied", session_id: SESSION }),
	user([{ type: "tool_result", tool_use_id: "toolu_bash1", is_error: true, content: "Permission to use Bash has been denied." }]),
	assistant([{ type: "tool_use", id: "toolu_skill1", name: "Skill", input: { skill: "schematic-check", args: "lots of args" } }]),
	assistant([{ type: "tool_use", id: "toolu_glob1", name: "Glob", input: { pattern: "**/*.sch" } }]),
	line({ type: "system", subtype: "api_retry", attempt: 1, error: "overloaded" }),
	line({ type: "stream_event", event: { type: "content_block_delta" } }),
	line({ type: "something_new", data: FAKE_KEY }),
	assistant([{ type: "tool_use", id: "toolu_task1", name: "Agent", input: { prompt: "check things", description: "x" } }]),
	assistant([{ type: "text", text: "sub-agent words" }, { type: "tool_use", id: "toolu_subread", name: "Read", input: { file_path: `${APP}/notes.txt` } }], "toolu_task1"),
	user([{ type: "tool_result", tool_use_id: "toolu_subread", content: "notes" }], "toolu_task1"),
	assistant([{ type: "text", text: "Done: R1 is now 470." }]),
	line({ type: "result", subtype: "success", is_error: false, result: "Done: R1 is now 470.", total_cost_usd: 0.12, session_id: SESSION, permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_bash1", tool_input: { command: "git status" } }] }),
].join("");


const scratch = mkdtempSync(path.join(tmpdir(), "claude-code-progress-"));
after(() => rmSync(scratch, { recursive: true, force: true }));






////////////////////////////////////////////////////////////////////////////
// Lines into events
////////////////////////////////////////////////////////////////////////////


test("a run's lines become plain events, in order", () => {
	const { events, usedBytes } = runProgressEvents(RUN, { appDir: APP });
	assert.equal(usedBytes, Buffer.byteLength(RUN));
	assert.deepEqual(events, [
		{ kind: "text", text: "I'll look at the board first." },
		{ kind: "tool", tool: "Read", target: "board.sch", id: "toolu_read1" },
		{ kind: "tool-result", tool: "Read", target: "board.sch", ok: true, id: "toolu_read1" },
		{ kind: "tool", tool: "Edit", target: "board.sch", id: "toolu_edit1" },
		{ kind: "tool-result", tool: "Edit", target: "board.sch", ok: true, id: "toolu_edit1" },
		{ kind: "tool", tool: "Bash", target: "git status --short", id: "toolu_bash1" },
		{ kind: "tool-result", tool: "Bash", target: "git status --short", ok: false, refused: true, id: "toolu_bash1" },
		{ kind: "tool", tool: "Skill", target: "schematic-check", id: "toolu_skill1" },
		{ kind: "tool", tool: "Glob", id: "toolu_glob1" },
		{ kind: "tool", tool: "Agent", id: "toolu_task1" },
		{ kind: "tool", tool: "Read", target: "notes.txt", id: "toolu_subread", sub: true },
		{ kind: "tool-result", tool: "Read", target: "notes.txt", ok: true, id: "toolu_subread", sub: true },
		{ kind: "text", text: "Done: R1 is now 470." },
		{ kind: "done", ok: true },
	]);
});


test("nothing secret, no input body, no thinking, no tool output passes through", () => {
	const shown = JSON.stringify(runProgressEvents(RUN, { appDir: APP }).events);
	for (const hidden of [FAKE_KEY, "sk-ant", "OLDSTRING", "FILE CONTENTS", "secret plan", "sub-agent words", "lots of args", "**/*.sch", "ANTHROPIC_API_KEY", "check things", "0.12", "see changes"]) {
		assert.ok(!shown.includes(hidden), `${hidden} must not be shown`);
	}
});


test("a key in a Bash command or the agent's text is hidden", () => {
	const chunk = [
		assistant([{ type: "text", text: `Your key is ${FAKE_KEY}, token ghp_abcdefghijklmnopqrstuvwxyz123456` }]),
		assistant([{ type: "tool_use", id: "toolu_b", name: "Bash", input: { command: `ANTHROPIC_API_KEY=${FAKE_KEY} curl -H "Authorization: Bearer abcdefghijklmnop" https://user:pw@example.com` } }]),
	].join("");
	const shown = JSON.stringify(runProgressEvents(chunk, { appDir: APP }).events);
	assert.ok(!shown.includes("FAKEFAKE") && !shown.includes("ghp_") && !shown.includes("abcdefghijklmnop") && !shown.includes("user:pw"), shown);
	assert.match(shown, /ANTHROPIC_API_KEY=\[hidden\]/);
	assert.equal(hideSecrets("change R1 to 470 in board.sch"), "change R1 to 470 in board.sch");
});


test("text and commands are cut short", () => {
	const chunk = assistant([{ type: "text", text: "word ".repeat(200) }]) + assistant([{ type: "tool_use", id: "t", name: "Bash", input: { command: "echo x; ".repeat(100) } }]);
	const [text, tool] = runProgressEvents(chunk, { appDir: APP }).events;
	assert.equal(text.kind, "text");
	assert.ok(text.kind === "text" && text.text.length <= 300 && text.text.endsWith("…"));
	assert.ok(tool.kind === "tool" && tool.target !== undefined && tool.target.length <= 200);
});


test("a half-written last line is left for the next poll", () => {
	const whole = assistant([{ type: "text", text: "first" }]);
	const half = assistant([{ type: "text", text: "second" }]).slice(0, 30);
	const { events, usedBytes } = runProgressEvents(whole + half, { appDir: APP });
	assert.deepEqual(events, [{ kind: "text", text: "first" }]);
	assert.equal(usedBytes, Buffer.byteLength(whole));
});


test("non-ASCII text counts bytes, not characters", () => {
	const chunk = assistant([{ type: "text", text: "Ω résistance ✓" }]);
	assert.equal(runProgressEvents(chunk, { appDir: APP }).usedBytes, Buffer.byteLength(chunk));
});


test("events per poll are capped; the rest come next time", () => {
	const lines = Array.from({ length: 100 }, (_, index) => assistant([{ type: "tool_use", id: `toolu_${index}`, name: "Glob", input: {} }])).join("");
	const first = runProgressEvents(lines, { appDir: APP });
	assert.equal(first.events.length, PROGRESS_EVENTS_MOST);
	assert.equal(first.usedBytes, Buffer.byteLength(lines.split("\n").slice(0, PROGRESS_EVENTS_MOST).join("\n")) + 1);
	const second = runProgressEvents(Buffer.from(lines).subarray(first.usedBytes).toString(), { appDir: APP });
	assert.equal(second.events.length, PROGRESS_EVENTS_MOST);
	assert.deepEqual(second.events[0], { kind: "tool", tool: "Glob", id: `toolu_${PROGRESS_EVENTS_MOST}` });
});


test("total text per poll is capped", () => {
	const lines = Array.from({ length: 30 }, (_, index) => assistant([{ type: "text", text: `${index} ${"word ".repeat(80)}` }])).join("");
	const { events } = runProgressEvents(lines, { appDir: APP });
	const total = events.reduce((sum, event) => sum + (event.kind === "text" ? event.text.length : 0), 0);
	assert.ok(events.length < 30 && total <= 4000, `${events.length} events, ${total} characters`);
});


test("an error result is done, not ok; a result for an unknown call has no tool", () => {
	const { events } = runProgressEvents(user([{ type: "tool_result", tool_use_id: "toolu_gone", is_error: true, content: "Exit code 1" }]) + line({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["max turns"] }), { appDir: APP });
	assert.deepEqual(events, [{ kind: "tool-result", ok: false, id: "toolu_gone" }, { kind: "done", ok: false }]);
});


test("the look-back names the tool of a result whose call came in an earlier poll", () => {
	const call = assistant([{ type: "tool_use", id: "toolu_late", name: "Bash", input: { command: "git diff" } }]);
	const result = user([{ type: "tool_result", tool_use_id: "toolu_late", content: "diff" }]);
	// Cut mid-line at the start, as a look-back usually is.
	const lookBack = `"junk":1}\n${call}`;
	assert.deepEqual(runProgressEvents(result, { lookBack, appDir: APP }).events, [{ kind: "tool-result", tool: "Bash", target: "git diff", ok: true, id: "toolu_late" }]);
});


test("paths are made relative to the project's folder", () => {
	assert.equal(relativeToApp(`${APP}/a/b.sch`, APP), "a/b.sch");
	assert.equal(relativeToApp(APP, APP), ".");
	assert.equal(relativeToApp("/etc/hosts", APP), "/etc/hosts");
	assert.equal(relativeToApp(`${APP}x/y`, APP), `${APP}x/y`);
});






////////////////////////////////////////////////////////////////////////////
// The reader's output
////////////////////////////////////////////////////////////////////////////


test("no session is a plain answer, not an error", () => {
	assert.deepEqual(runProgressFromOutput("none\n", { chatId: "c1" }), { available: false, reason: "This chat has no agent run yet.", running: false, events: [], next: 0 });
	assert.deepEqual(runProgressFromOutput("none", { after: 120 }), { available: false, reason: "No agent run yet in this dev environment.", running: false, events: [], next: 120 });
	assert.equal(runProgressFromOutput("garbage").available, false);
});


test("offsets: next is from plus the whole lines used", () => {
	const body = assistant([{ type: "text", text: "hello" }]) + "{\"type\":\"assi";
	const answer = runProgressFromOutput(`progress session=${SESSION} running=yes size=900 from=500 skip=0 back=0 started=1765400000\n${body}`, { appDir: APP });
	assert.deepEqual(answer, {
		available: true,
		running: true,
		sessionId: SESSION,
		startedAt: 1765400000000,
		events: [{ kind: "text", text: "hello" }],
		next: 500 + Buffer.byteLength(assistant([{ type: "text", text: "hello" }])),
	});
});


test("a line too long to read is stepped over", () => {
	const answer = runProgressFromOutput(`progress session=${SESSION} running=no size=9000000 from=10 skip=700000 back=0 started=\n`);
	assert.deepEqual(answer, { available: true, running: false, sessionId: SESSION, events: [], next: 700010 });
});


test("the look-back and the new bytes are split at the separator", () => {
	const call = assistant([{ type: "tool_use", id: "toolu_x", name: "Read", input: { file_path: `${APP}/board.sch` } }]);
	const result = user([{ type: "tool_result", tool_use_id: "toolu_x", is_error: true, content: "File does not exist." }]);
	const from = Buffer.byteLength(call);
	const answer = runProgressFromOutput(`progress session=${SESSION} running=yes size=${from + Buffer.byteLength(result)} from=${from} skip=0 back=${from} started=\n${call}\n${PROGRESS_SEPARATOR}\n${result}`, { appDir: APP });
	assert.deepEqual(answer.events, [{ kind: "tool-result", tool: "Read", target: "board.sch", ok: false, id: "toolu_x" }]);
	assert.equal(answer.next, from + Buffer.byteLength(result));
});






////////////////////////////////////////////////////////////////////////////
// The scripts, with the local bash
////////////////////////////////////////////////////////////////////////////


function folders(name: string) {
	const root = path.join(scratch, name);
	const progress = path.join(root, "agent-progress");
	const sessions = path.join(root, "sessions");
	mkdirSync(progress, { recursive: true });
	mkdirSync(sessions, { recursive: true });
	return { root, progress, sessions, pid: path.join(root, "claude-code.pid") };
}


function readProgress(dirs: ReturnType<typeof folders>, chat: string, afterOffset: number | undefined, most = 512 * 1024, back = 32 * 1024) {
	const stdout = execFileSync("bash", ["-c", PROGRESS_READER, "claude-code-progress", dirs.progress, dirs.sessions, chat, String(afterOffset ?? -1), String(most), String(back), dirs.pid], { encoding: "utf8" });
	return { stdout, answer: runProgressFromOutput(stdout, { after: afterOffset, chatId: chat || undefined, appDir: APP }) };
}


test("the reader script: nothing yet, then a run followed poll by poll", () => {
	const dirs = folders("reader");
	assert.equal(readProgress(dirs, "chat-1", undefined).stdout.trim(), "none");
	assert.equal(readProgress(dirs, "", undefined).stdout.trim(), "none");

	// The chat has a session, but it has not run yet.
	writeFileSync(path.join(dirs.sessions, "chat-1.claude-code"), SESSION);
	let poll = readProgress(dirs, "chat-1", undefined);
	assert.deepEqual(poll.answer, { available: true, running: false, sessionId: SESSION, events: [], next: 0 });

	// A run starts: the mark, the pid file (this test's own process, alive),
	// and half the output so far.
	const log = path.join(dirs.progress, `${SESSION}.jsonl`);
	writeFileSync(path.join(dirs.progress, "last"), `${SESSION} 1765400000 0\n`);
	writeFileSync(dirs.pid, String(process.pid));
	const cut = RUN.indexOf("toolu_edit1") + 20;
	writeFileSync(log, RUN.slice(0, cut));
	poll = readProgress(dirs, "chat-1", undefined);
	assert.equal(poll.answer.running, true);
	assert.equal(poll.answer.startedAt, 1765400000000);
	assert.deepEqual(poll.answer.events.map((event) => event.kind), ["text", "tool", "tool-result"]);

	// The rest arrives; the next poll starts where the last stopped.
	appendFileSync(log, RUN.slice(cut));
	rmSync(dirs.pid);
	poll = readProgress(dirs, "chat-1", poll.answer.next);
	assert.equal(poll.answer.running, false);
	assert.deepEqual(poll.answer.events[0], { kind: "tool", tool: "Edit", target: "board.sch", id: "toolu_edit1" });
	assert.deepEqual(poll.answer.events.at(-1), { kind: "done", ok: true });
	assert.equal(poll.answer.next, Buffer.byteLength(RUN));
	assert.ok(!poll.stdout.includes(PROGRESS_SEPARATOR) || poll.stdout.includes("toolu_read1"));

	// Without a chat: the session that ran last. An offset past the end
	// (the file was started again) reads from the start.
	assert.equal(readProgress(dirs, "", undefined).answer.sessionId, SESSION);
	assert.equal(readProgress(dirs, "chat-1", 10_000_000).answer.events.length > 0, true);

	// A chat whose session is not the latest run's: "from where its next run
	// will start", the end of its file.
	writeFileSync(path.join(dirs.progress, "last"), `${"1".repeat(8)}-0000-0000-0000-000000000000 1765400100 0\n`);
	poll = readProgress(dirs, "chat-1", undefined);
	assert.deepEqual(poll.answer, { available: true, running: false, sessionId: SESSION, events: [], next: Buffer.byteLength(RUN) });
});


test("the reader script: a line longer than the cap is stepped over, a result's tool found by look-back", () => {
	const dirs = folders("long");
	writeFileSync(path.join(dirs.sessions, "c.claude-code"), SESSION);
	writeFileSync(path.join(dirs.progress, "last"), `${SESSION} 1765400000 0\n`);
	const big = assistant([{ type: "tool_use", id: "toolu_big", name: "Write", input: { file_path: `${APP}/big.txt`, content: "y".repeat(5000) } }]);
	const small = user([{ type: "tool_result", tool_use_id: "toolu_big", content: "ok" }]) + line({ type: "result", subtype: "success", is_error: false });
	writeFileSync(path.join(dirs.progress, `${SESSION}.jsonl`), big + small);
	const first = readProgress(dirs, "c", undefined, 1000, 8000);
	assert.deepEqual(first.answer.events, []);
	assert.equal(first.answer.next, Buffer.byteLength(big));
	const second = readProgress(dirs, "c", first.answer.next, 1000, 8000);
	assert.deepEqual(second.answer.events, [{ kind: "tool-result", tool: "Write", target: "big.txt", ok: true, id: "toolu_big" }, { kind: "done", ok: true }]);
});


test("the reader script takes values only as arguments", () => {
	const dirs = folders("inject");
	writeFileSync(path.join(dirs.progress, "last"), "$(touch pwned) 1 0\n");
	const result = spawnSync("bash", ["-c", PROGRESS_READER, "x", dirs.progress, dirs.sessions, "", "abc;touch pwned", "1;x", "z", dirs.pid], { encoding: "utf8", cwd: dirs.root });
	assert.equal(result.stdout.trim(), "none");
	assert.throws(() => readFileSync(path.join(dirs.root, "pwned")));
});


test("the runner: stdout is exactly this run's output; runs of a session append; the mark says where", () => {
	const dirs = folders("runner");
	const bin = path.join(dirs.root, "bin");
	mkdirSync(bin);
	// timeout -k 10 <limit> claude ...: run the rest.
	writeFileSync(path.join(bin, "timeout"), "#!/bin/bash\nshift 3\nexec \"$@\"\n");
	writeFileSync(path.join(bin, "claude"), "#!/bin/bash\necho '{\"type\":\"system\",\"subtype\":\"init\"}'\nprintf '{\"type\":\"result\",\"prompt\":\"%s\"}\\n' \"$2\"\nexit 3\n");
	chmodSync(path.join(bin, "timeout"), 0o755);
	chmodSync(path.join(bin, "claude"), 0o755);
	const log = path.join(dirs.progress, `${SESSION}.jsonl`);
	const lastMark = path.join(dirs.progress, "last");
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
	const runOnce = (prompt: string) => spawnSync("bash", ["-c", CLAUDE_CODE_RUNNER, "claude-code-run", dirs.pid, "100", log, lastMark, "--", prompt], { encoding: "utf8", env });

	const first = runOnce("one");
	assert.equal(first.status, 3);
	assert.equal(first.stdout, "{\"type\":\"system\",\"subtype\":\"init\"}\n{\"type\":\"result\",\"prompt\":\"one\"}\n");
	assert.match(readFileSync(lastMark, "utf8"), new RegExp(`^${SESSION} \\d+ 0\\n$`));
	assert.throws(() => readFileSync(dirs.pid));

	// A run killed mid-line left half a line: the next run starts on its own line.
	appendFileSync(log, "{\"type\":\"assist");
	const sizeBefore = Buffer.byteLength(readFileSync(log, "utf8")) + 1;
	const second = runOnce("two");
	assert.equal(second.stdout, "{\"type\":\"system\",\"subtype\":\"init\"}\n{\"type\":\"result\",\"prompt\":\"two\"}\n");
	assert.equal(readFileSync(lastMark, "utf8").split(" ")[2].trim(), String(sizeBefore));
	assert.equal(readFileSync(log, "utf8"), first.stdout + "{\"type\":\"assist\n" + second.stdout);
});
