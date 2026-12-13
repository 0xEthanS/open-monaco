// @/tests/unit/claude-code-args.test.ts
//
// Claude Code as the coding agent, the pure part (services/harness/steps/
// claude-code-args.ts): the command line of a run, reading its stream
// output, and telling "no model access" from other failures. Plus
// HARNESS_AGENT (agentName in config.ts). Nothing here runs `claude`. The
// exact arrays are checked so a flag that changes shows up here.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { agentName, TOOL_SERVER_PATH_PREFIX } from "../../services/harness/config";
import {
	claudeCodeArgs,
	claudeCodeFilesToolRules,
	claudeCodeMcpConfig,
	claudeCodeNeedsLogin,
	claudeCodeToolRules,
	parseClaudeCodeStream,
	toolServerAllowRules,
	toolServerEntries,
} from "../../services/harness/steps/claude-code-args";






const SESSION = "550e8400-e29b-41d4-a716-446655440000";

const RULES = claudeCodeToolRules({
	editable: ["app", "components"],
	serverCode: ["app/api"],
	protectedPaths: [".claude"],
	shellAllowed: ["git status*", "ls*"],
});


test("the tool rules mirror opencode's permissions", () => {
	assert.deepEqual(RULES, {
		allowedTools: ["Edit(/app/**)", "Edit(/components/**)", "Bash(git status*)", "Bash(ls*)"],
		disallowedTools: ["WebFetch", "WebSearch", "AskUserQuestion", "Edit(/app/api)", "Edit(/app/api/**)", "Edit(/.claude)", "Edit(/.claude/**)"],
	});
	// The real lists, from config.ts.
	const real = claudeCodeToolRules();
	assert.ok(real.disallowedTools.includes("WebFetch") && real.disallowedTools.includes("WebSearch"));
	assert.ok(real.allowedTools.includes("Edit(/app/**)"));
});


test("a first run's arguments", () => {
	assert.deepEqual(claudeCodeArgs({ prompt: "Make the header blue", sessionId: SESSION, resume: false, ...RULES }), [
		"-p", "--output-format", "stream-json", "--verbose",
		"--session-id", SESSION,
		"--permission-mode", "dontAsk",
		"--setting-sources", "user",
		"--allowedTools", "Edit(/app/**),Edit(/components/**),Bash(git status*),Bash(ls*)",
		"--disallowedTools", "WebFetch,WebSearch,AskUserQuestion,Edit(/app/api),Edit(/app/api/**),Edit(/.claude),Edit(/.claude/**)",
		"--", "Make the header blue",
	]);
});


test("a resumed run's arguments, with a model and max turns", () => {
	assert.deepEqual(claudeCodeArgs({ prompt: "And the footer", sessionId: SESSION, resume: true, ...RULES, model: "claude-sonnet-5", maxTurns: 40 }), [
		"-p", "--output-format", "stream-json", "--verbose",
		"--resume", SESSION,
		"--permission-mode", "dontAsk",
		"--setting-sources", "user",
		"--allowedTools", "Edit(/app/**),Edit(/components/**),Bash(git status*),Bash(ls*)",
		"--disallowedTools", "WebFetch,WebSearch,AskUserQuestion,Edit(/app/api),Edit(/app/api/**),Edit(/.claude),Edit(/.claude/**)",
		"--model", "claude-sonnet-5",
		"--max-turns", "40",
		"--", "And the footer",
	]);
});


test("an awkward prompt stays one argument, after --", () => {
	for (const prompt of [
		"--help",
		"-p --dangerously-skip-permissions",
		"say \"hi\" and 'bye'; rm -rf / && echo $(whoami) `id`",
		"line one\nline two\n--resume x",
	]) {
		const args = claudeCodeArgs({ prompt, sessionId: SESSION, resume: false, allowedTools: [], disallowedTools: [] });
		assert.equal(args.at(-1), prompt);
		assert.equal(args.at(-2), "--");
		assert.equal(args.indexOf("--"), args.length - 2);
		assert.equal(args.filter((arg) => arg === prompt).length, 1);
	}
});


test("bad input is refused", () => {
	const base = { prompt: "x", sessionId: SESSION, resume: false, allowedTools: [], disallowedTools: [] };
	assert.throws(() => claudeCodeArgs({ ...base, sessionId: "not-a-uuid" }));
	assert.throws(() => claudeCodeArgs({ ...base, sessionId: "--resume" }));
	assert.throws(() => claudeCodeArgs({ ...base, prompt: "   " }));
	assert.throws(() => claudeCodeArgs({ ...base, prompt: "a\0b" }));
	assert.throws(() => claudeCodeArgs({ ...base, model: "--dangerously-skip-permissions" }));
	assert.throws(() => claudeCodeArgs({ ...base, model: "a b" }));
	assert.throws(() => claudeCodeArgs({ ...base, maxTurns: 0 }));
	assert.throws(() => claudeCodeArgs({ ...base, maxTurns: 1.5 }));
});




// ==== The run's extra tool servers ====
const HOST_APP = { url: "http://dev-p-proxy:8080/host", headers: { "x-api-key": "sbxtok_proxy-token" } };
const SERVER = { name: "schematic", path: "/api/projects/tools/p/mcp", headers: { Authorization: "Bearer project-token" } };


test("a run with tool servers: --strict-mcp-config and --mcp-config <file> before the allow rules, which allow the server's tools", () => {
	const files = claudeCodeFilesToolRules(["git status*"]);
	const args = claudeCodeArgs({
		prompt: "Change R1",
		sessionId: SESSION,
		resume: false,
		allowedTools: [...files.allowedTools, ...toolServerAllowRules(["schematic"])],
		disallowedTools: files.disallowedTools,
		mcpConfigPath: "/home/vercel-sandbox/.harness-tool-servers.json",
	});
	assert.deepEqual(args, [
		"-p", "--output-format", "stream-json", "--verbose",
		"--session-id", SESSION,
		"--permission-mode", "dontAsk",
		"--setting-sources", "user",
		"--strict-mcp-config", "--mcp-config", "/home/vercel-sandbox/.harness-tool-servers.json",
		"--allowedTools", "Edit(/**),Bash(git status*),mcp__schematic__*",
		"--disallowedTools", "WebFetch,WebSearch,AskUserQuestion,Edit(/.git),Edit(/.git/**),Read(/.git),Read(/.git/**),Bash(git *--output*),Bash(git *--no-index*),Bash(git * /*),Bash(git *../*),Bash(git * ..),Bash(git * ~*),Bash(git *$*)",
		"--", "Change R1",
	]);
	// No token anywhere on the command line: only the file's path.
	assert.ok(!args.join(" ").includes("project-token") && !args.join(" ").includes("sbxtok_"));
	// --mcp-config takes several values: the argument after its one value is a flag.
	assert.ok(args[args.indexOf("--mcp-config") + 2].startsWith("--"));
	// A bad path is refused.
	for (const bad of ["relative.json", "/home/x y.json", "/home/../etc/passwd", "--help", '{"mcpServers":{}}']) {
		assert.throws(() => claudeCodeArgs({ prompt: "x", sessionId: SESSION, resume: false, allowedTools: [], disallowedTools: [], mcpConfigPath: bad }), bad);
	}
});


test("toolServerAllowRules: one wildcard rule per server, anchored on its name", () => {
	assert.deepEqual(toolServerAllowRules(["schematic", "parts-db"]), ["mcp__schematic__*", "mcp__parts-db__*"]);
	assert.deepEqual(toolServerAllowRules([]), []);
});


test("toolServerEntries: the path after the app's address, the provider's headers added to the server's own", () => {
	assert.equal(TOOL_SERVER_PATH_PREFIX, "/api/projects/tools/");
	assert.deepEqual(toolServerEntries([SERVER], HOST_APP, TOOL_SERVER_PATH_PREFIX), {
		entries: [{
			name: "schematic",
			url: "http://dev-p-proxy:8080/host/api/projects/tools/p/mcp",
			headers: { Authorization: "Bearer project-token", "x-api-key": "sbxtok_proxy-token" },
		}],
		notes: [],
	});
	assert.deepEqual(toolServerEntries([], HOST_APP, TOOL_SERVER_PATH_PREFIX), { entries: [], notes: [] });
});


test("toolServerEntries: no address (Modal, Docker Sandboxes) leaves them all out with one plain note, never a throw", () => {
	const { entries, notes } = toolServerEntries([SERVER], null, TOOL_SERVER_PATH_PREFIX);
	assert.deepEqual(entries, []);
	assert.equal(notes.length, 1);
	assert.match(notes[0], /schematic.*gives no address for the app/);
	assert.ok(!notes[0].includes("project-token"));
});


test("toolServerEntries: bad names, paths and headers are left out, with notes that never repeat a header's value", () => {
	const cases: [Record<string, unknown>, RegExp][] = [
		[{ ...SERVER, name: "Schematic" }, /name is lower-case/],
		[{ ...SERVER, name: "a__b" }, /name is lower-case/],
		[{ ...SERVER, name: "a_" }, /name is lower-case/],
		[{ ...SERVER, name: "" }, /name is lower-case/],
		[{ ...SERVER, name: "x".repeat(41) }, /name is lower-case/],
		[{ ...SERVER, path: "/api/projects/run" }, /not a plain path under \/api\/projects\/tools\//],
		[{ ...SERVER, path: "/api/projects/tools/../run" }, /not a plain path/],
		[{ ...SERVER, path: "/api/projects/tools//x" }, /not a plain path/],
		[{ ...SERVER, path: "/api/projects/tools/x?y=1" }, /not a plain path/],
		[{ ...SERVER, path: "http://evil.example/api/projects/tools/x" }, /not a plain path/],
		[{ ...SERVER, headers: { "X-Api-Key": "mine" } }, /header "X-Api-Key" is not allowed/],
		[{ ...SERVER, headers: { "Bad Header": "v" } }, /header "Bad Header" is not allowed/],
		[{ ...SERVER, headers: { Authorization: "Bearer secret-value\r\nX-Injected: 1" } }, /header "Authorization" is not allowed/],
	];
	for (const [server, note] of cases) {
		const { entries, notes } = toolServerEntries([server as typeof SERVER], HOST_APP, TOOL_SERVER_PATH_PREFIX);
		assert.deepEqual(entries, [], JSON.stringify(server));
		assert.match(notes.join("\n"), note);
		assert.ok(!notes.join("\n").includes("secret-value"));
	}
	// A name given twice: the first is kept.
	const twice = toolServerEntries([SERVER, { ...SERVER, path: "/api/projects/tools/q/mcp" }], HOST_APP, TOOL_SERVER_PATH_PREFIX);
	assert.equal(twice.entries.length, 1);
	assert.match(twice.notes[0], /given twice/);
});


test("claudeCodeMcpConfig: the documented HTTP shape, type included, values as given", () => {
	const { entries } = toolServerEntries([SERVER], HOST_APP, TOOL_SERVER_PATH_PREFIX);
	const text = claudeCodeMcpConfig(entries);
	assert.deepEqual(JSON.parse(text), {
		mcpServers: {
			schematic: {
				type: "http",
				url: "http://dev-p-proxy:8080/host/api/projects/tools/p/mcp",
				headers: { Authorization: "Bearer project-token", "x-api-key": "sbxtok_proxy-token" },
			},
		},
	});
	assert.ok(text.endsWith("\n"));
	// A value Claude Code would expand is refused rather than written.
	assert.throws(() => claudeCodeMcpConfig([{ name: "s", url: "http://p/host/api/projects/tools/x", headers: { Authorization: "Bearer ${API_KEY}" } }]), /expand/);
});




// A run in the shape of the stream-json messages in the Agent SDK reference
// (SDKSystemMessage init, SDKAssistantMessage, SDKUserMessage,
// SDKResultMessage), with noise around it.
const RUN = [
	"",
	JSON.stringify({ type: "system", subtype: "init", session_id: SESSION, model: "claude-sonnet-5", tools: ["Read", "Edit", "Bash"], permissionMode: "dontAsk", cwd: "/vercel/sandbox/app" }),
	"Waiting for background work to finish",
	JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "text", text: "Looking at the header." }, { type: "tool_use", id: "tu_1", name: "Read", input: { file_path: "/vercel/sandbox/app/components/header.tsx" } }] } }),
	JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "tu_1", content: "..." }] } }),
	JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "tu_2", name: "WebFetch", input: { url: "https://example.com" } }] } }),
	JSON.stringify({ type: "user", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "tu_2", is_error: true, content: "denied" }] } }),
	JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: "tu_9", message: { content: [{ type: "text", text: "subagent chatter" }] } }),
	JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "tu_3", name: "Edit", input: { file_path: "/vercel/sandbox/app/components/header.tsx" } }] } }),
	JSON.stringify({ type: "assistant", session_id: SESSION, parent_tool_use_id: null, message: { content: [{ type: "text", text: "The header is blue now." }] } }),
	JSON.stringify({
		type: "result", subtype: "success", session_id: SESSION, is_error: false, num_turns: 4, result: "The header is blue now.",
		total_cost_usd: 0.0421, usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 5000, cache_creation_input_tokens: 500 },
		permission_denials: [{ tool_name: "WebFetch" }],
	}),
	"",
].join("\n");


test("the parser reads a finished run", () => {
	const parsed = parseClaudeCodeStream(RUN);
	assert.equal(parsed.reply, "The header is blue now.");
	assert.equal(parsed.sessionId, SESSION);
	assert.equal(parsed.costUsd, 0.0421);
	assert.deepEqual(parsed.usage, { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 5000, cacheCreationTokens: 500, total: 7000 });
	assert.equal(parsed.isError, false);
	assert.equal(parsed.errorText, undefined);
	assert.equal(parsed.finished, true);
	assert.equal(parsed.numTurns, 4);
	assert.equal(parsed.permissionDenials, 1);
	assert.deepEqual(parsed.steps, [
		{ tool: "Read", what: "/vercel/sandbox/app/components/header.tsx", failed: false },
		{ tool: "WebFetch", what: "https://example.com", failed: true },
		{ tool: "Edit", what: "/vercel/sandbox/app/components/header.tsx", failed: false },
	]);
	assert.equal(claudeCodeNeedsLogin(parsed), false);
});


test("the parser reads a run cut short", () => {
	const lines = RUN.trim().split("\n");
	// Drop the result and cut the last line in half.
	const cut = lines.slice(0, -2).join("\n") + "\n" + lines.at(-2)?.slice(0, 40);
	const parsed = parseClaudeCodeStream(cut);
	assert.equal(parsed.finished, false);
	assert.equal(parsed.isError, true);
	assert.equal(parsed.reply, "Looking at the header.");
	assert.equal(parsed.sessionId, SESSION);
	assert.equal(parsed.costUsd, undefined);
	assert.equal(parsed.steps.length, 3);
	assert.match(parsed.errorText ?? "", /before it finished/);
	assert.deepEqual(parseClaudeCodeStream("").steps, []);
	assert.equal(parseClaudeCodeStream("not json\n{broken").isError, true);
});


test("the parser reads an error result", () => {
	const parsed = parseClaudeCodeStream([
		JSON.stringify({ type: "system", subtype: "init", session_id: SESSION }),
		JSON.stringify({ type: "result", subtype: "error_max_turns", session_id: SESSION, is_error: true, num_turns: 40, total_cost_usd: 0.9, errors: ["Reached maximum number of turns (40)"], usage: { input_tokens: 1, output_tokens: 2 } }),
	].join("\n"));
	assert.equal(parsed.isError, true);
	assert.equal(parsed.finished, true);
	assert.equal(parsed.costUsd, 0.9);
	assert.match(parsed.errorText ?? "", /error_max_turns: Reached maximum number of turns/);
	assert.equal(claudeCodeNeedsLogin(parsed), false);
	// The last result wins (a later turn's carries the running total).
	const two = parseClaudeCodeStream([
		JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "first", total_cost_usd: 0.1 }),
		JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "second", total_cost_usd: 0.3 }),
	].join("\n"));
	assert.equal(two.reply, "second");
	assert.equal(two.costUsd, 0.3);
});


test("no model access is told apart from other failures", () => {
	// The failure printed as the result.
	const invalidKey = parseClaudeCodeStream(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Please run /login", total_cost_usd: 0 }));
	assert.equal(claudeCodeNeedsLogin(invalidKey), true);
	const notLoggedIn = parseClaudeCodeStream(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }));
	assert.equal(claudeCodeNeedsLogin(notLoggedIn), true);
	// The assistant's error kind.
	const kind = parseClaudeCodeStream(JSON.stringify({ type: "assistant", parent_tool_use_id: null, error: "authentication_failed", message: { content: [{ type: "text", text: "API Error: 401" }] } }));
	assert.equal(claudeCodeNeedsLogin(kind), true);
	// Retries that failed on the key, then nothing.
	const retries = parseClaudeCodeStream(JSON.stringify({ type: "system", subtype: "api_retry", attempt: 3, error_status: 401, error: "authentication_failed" }));
	assert.equal(claudeCodeNeedsLogin(retries), true);
	// Only on stderr, with no output at all.
	assert.equal(claudeCodeNeedsLogin(parseClaudeCodeStream(""), "Error: Invalid API key"), true);
	// A successful reply that mentions a /login page is not a login problem.
	const fine = parseClaudeCodeStream(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "I restyled the /login page. Please run /login to see it." }));
	assert.equal(claudeCodeNeedsLogin(fine), false);
	// Other failures are not.
	const overloaded = parseClaudeCodeStream(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["Overloaded"] }));
	assert.equal(claudeCodeNeedsLogin(overloaded), false);
	assert.equal(claudeCodeNeedsLogin(parseClaudeCodeStream(""), "ENOENT: claude"), false);
});




const before = process.env.HARNESS_AGENT;

afterEach(() => {
	if (before === undefined) {
		delete process.env.HARNESS_AGENT;
	} else {
		process.env.HARNESS_AGENT = before;
	}
});


test("HARNESS_AGENT unset or empty is opencode", () => {
	delete process.env.HARNESS_AGENT;
	assert.equal(agentName(), "opencode");
	process.env.HARNESS_AGENT = "";
	assert.equal(agentName(), "opencode");
});


test("HARNESS_AGENT=opencode is opencode", () => {
	process.env.HARNESS_AGENT = "opencode";
	assert.equal(agentName(), "opencode");
});


test("HARNESS_AGENT=claude-code is claude-code", () => {
	process.env.HARNESS_AGENT = "claude-code";
	assert.equal(agentName(), "claude-code");
});


test("HARNESS_AGENT anything else throws, naming both values", () => {
	process.env.HARNESS_AGENT = "claude";
	assert.throws(() => agentName(), /"opencode".*"claude-code"/);
});
