// @/services/harness/steps/claude-code.ts
//
// Claude Code as the coding agent in a sandbox (HARNESS_AGENT=claude-code):
// the same jobs steps/opencode.ts does for opencode, done with one headless
// `claude -p` run per prompt instead of a server. Sessions, the run itself,
// whether it is busy, stopping it, and its cost.
//
// The command line and reading its output are in claude-code-args.ts. The
// `claude` program comes with the sandbox (Docker Sandboxes), and the model
// key is added to its requests by a proxy outside the sandbox: nothing here
// reads, sets, passes or logs a key, or starts a login.
//
// What opencode.ts has that this has not, and why:
//   opencodeFetch, opencodeErrorCause: there is no server to ask; a run's
//     errors are in its own output.
//   listSessionCosts: the run's result carries the conversation's running
//     cost total; this run's share is worked out from it (readAgentReply).
//   "Is the agent server up" (ensureProcesses): nothing to keep running.

import "server-only";

import { randomUUID } from "node:crypto";
import { AGENT_RUN_BUDGET_MS, APP_DIR, claudeCodeMaxTurns, claudeCodeModel, HOME_DIR, projectKind, TOOL_SERVER_PATH_PREFIX, TOOLS_DIR } from "../config";
import { SESSIONS_DIR } from "../constants";
import type { DevSandbox } from "../providers/types";
import type { RunStep } from "../run-steps";
import type { RunProgress, ToolServer } from "../types";
import {
	CLAUDE_CODE_NO_MODEL_ACCESS_MESSAGE,
	claudeCodeArgs,
	claudeCodeMcpConfig,
	claudeCodeNeedsLogin,
	claudeCodeToolRulesFor,
	FILES_AGENT_SHELL_NOTE,
	isSessionId,
	parseClaudeCodeStream,
	toolServerAllowRules,
	toolServerEntries,
} from "./claude-code-args";
import {
	CLAUDE_CODE_RUNNER,
	PROGRESS_LOOK_BACK,
	PROGRESS_READ_MOST,
	PROGRESS_READER,
	runProgressFromOutput,
} from "./claude-code-progress";
import { noteEvent } from "./sandbox";
import { sh } from "./shell";






// The running `claude`'s process id, while a run is in flight. It is also
// the id of its process group (see CLAUDE_CODE_RUNNER).
const CLAUDE_CODE_PID = `${TOOLS_DIR}/claude-code.pid`;


// Inside the sandbox, a run ends by itself this long after the budget, in
// case nobody is left to stop it (the request was killed by the platform).
// Later than the budget, so the harness's own stop always comes first.
const IN_SANDBOX_GRACE_SECONDS = 60;


// What runs `claude` (CLAUDE_CODE_RUNNER) is in claude-code-progress.ts,
// with what it adds for progress: claude's output also goes, line by line,
// to the session's progress file, read while it runs by readRunProgress.
// The command's stdout is still exactly what claude printed.
const PROGRESS_DIR = `${TOOLS_DIR}/agent-progress`;
// Which session ran last, when, and where its output starts in its file.
const PROGRESS_LAST = `${PROGRESS_DIR}/last`;


// Where Claude Code keeps a session's transcript
// (https://code.claude.com/docs/en/sessions, "Where transcripts are stored":
// ~/.claude/projects/<project>/<session-id>.jsonl, or under
// CLAUDE_CONFIG_DIR when that is set).
const TRANSCRIPTS = "\"${CLAUDE_CONFIG_DIR:-$HOME/.claude}\"/projects/*";


// The run's extra tool servers, as Claude Code's MCP config file: in the
// sandbox's home, never in the working copy (so it is never committed or
// listed as a changed file). Written privately (DevFile.private): it holds
// the servers' tokens. One file, rewritten before each run that has tool
// servers; a run without them is not pointed at it.
const TOOL_SERVERS_CONFIG = `${HOME_DIR}/.harness-tool-servers.json`;






// ---- The agent's state ----
// true while a run's `claude` is alive, false when none is; null when the
// sandbox could not be asked.
export async function agentIsBusy(sandbox: DevSandbox): Promise<boolean | null> {
	try {
		const result = await sh(sandbox, `pid=$(cat ${CLAUDE_CODE_PID} 2>/dev/null); case "$pid" in ''|*[!0-9]*) echo no ;; *) kill -0 "$pid" 2>/dev/null && echo yes || echo no ;; esac`);
		if (result.stdout === "yes") {
			return true;
		}
		return result.stdout === "no" ? false : null;
	} catch {
		return null;
	}
}


// End the running `claude` and everything it started (its process group):
// SIGTERM first, which Claude Code answers by ending its commands and
// exiting (https://code.claude.com/docs/en/headless, "Stop a run with
// SIGTERM"), then SIGKILL for what is left after 10 seconds. Returns what
// it stopped, like opencode's stopAgent: one entry, or none.
export async function stopAgent(sandbox: DevSandbox) {
	try {
		const result = await sh(sandbox, [
			`pid=$(cat ${CLAUDE_CODE_PID} 2>/dev/null)`,
			`case "$pid" in ''|*[!0-9]*) exit 0 ;; esac`,
			`kill -0 "$pid" 2>/dev/null || exit 0`,
			`kill -TERM -- -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null`,
			`for i in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done`,
			`kill -KILL -- -"$pid" 2>/dev/null; rm -f ${CLAUDE_CODE_PID}`,
			`echo stopped`,
		].join("\n"));
		return result.stdout.endsWith("stopped") ? ["claude-code"] : [];
	} catch (error) {
		console.log("---------- Dev Env Stop Agent Error: ", error);
		noteEvent(sandbox, "agent", "Agent could not be stopped", error);
		return [];
	}
}


// Each chat keeps its own Claude Code session, so follow-up messages carry
// the agent's context. The harness picks the session's id (a UUID) itself
// and keeps it beside opencode's, under its own name.
function sessionFileFor(chatId: string) {
	return `${SESSIONS_DIR}/${chatId.replace(/[^a-zA-Z0-9-]/g, "")}.claude-code`;
}

// This session's running cost total after its last finished run.
function costFileFor(sessionId: string) {
	return `${SESSIONS_DIR}/${sessionId}.claude-code-cost`;
}


export async function getOrCreateSession(sandbox: DevSandbox, chatId: string) {
	const file = sessionFileFor(chatId);
	const existing = await sh(sandbox, `cat ${file} 2>/dev/null`);
	if (isSessionId(existing.stdout.trim())) {
		return existing.stdout.trim();
	}
	const sessionId = randomUUID();
	await sandbox.writeFiles([{ path: file, content: sessionId }]);
	return sessionId;
}


// What a run printed, for readAgentReply.
export type ClaudeCodeOutput = {
	sessionId: string;
	exitCode: number;
	stdout: string;
	stderr: string;
};


// The run's extra tool servers, made ready: the address the sandbox reaches
// the app at (the provider's hostApp), the config file written, and the
// servers' names for the allow rules. null when there are none to give, or
// none could be (no address on this provider, a server refused): each one
// left out is said in the log and as a sandbox event, never thrown, so the
// run goes on without them.
export async function prepareToolServers(sandbox: DevSandbox, servers: ToolServer[]): Promise<{ configPath: string; names: string[] } | null> {
	if (servers.length === 0) {
		return null;
	}
	let hostApp = null;
	try {
		hostApp = sandbox.hostApp ? await sandbox.hostApp() : null;
	} catch (error) {
		console.log("---------- Dev Env Tool Servers: the app's address could not be read: ", error instanceof Error ? error.message : String(error));
	}
	const { entries, notes } = toolServerEntries(servers, hostApp, TOOL_SERVER_PATH_PREFIX);
	for (const note of notes) {
		console.log("---------- Dev Env Tool Servers: ", note);
		noteEvent(sandbox, "agent", "Tool servers left out", note);
	}
	if (entries.length === 0) {
		return null;
	}
	await sandbox.writeFiles([{ path: TOOL_SERVERS_CONFIG, content: claudeCodeMcpConfig(entries), private: true }]);
	return { configPath: TOOL_SERVERS_CONFIG, names: entries.map((entry) => entry.name) };
}


// Run one prompt and wait for the agent to finish, within the run budget
// (AGENT_RUN_BUDGET_MS). null: the budget ran out; the run is still going
// and the caller stops it (timedOut in run-end.ts calls stopAgent), which
// also ends the command this is waiting on.
// toolServers: the run's extra tool servers (prepareToolServers); none, and
// the command line is exactly what it always was.
export async function sendPrompt(sandbox: DevSandbox, sessionId: string, text: string, { toolServers = [] }: { toolServers?: ToolServer[] } = {}): Promise<ClaudeCodeOutput | null> {


	// A session is resumed only if Claude Code has its transcript: a new
	// sandbox, or one whose transcripts aged out, starts it again under the
	// same id. (Checked before it goes into a shell line.)
	if (!isSessionId(sessionId)) {
		throw new Error(`Not a Claude Code session id: ${JSON.stringify(sessionId)}`);
	}
	const transcript = await sh(sandbox, `ls ${TRANSCRIPTS}/${sessionId}.jsonl >/dev/null 2>&1 && echo yes || echo no`);
	// A site's rules, or a folder of files' (HARNESS_PROJECT=files), and
	// with tool servers, their tools allowed too.
	const rules = claudeCodeToolRulesFor(projectKind());
	const tools = await prepareToolServers(sandbox, toolServers);
	const args = claudeCodeArgs({
		prompt: text,
		sessionId,
		resume: transcript.stdout === "yes",
		allowedTools: tools ? [...rules.allowedTools, ...toolServerAllowRules(tools.names)] : rules.allowedTools,
		disallowedTools: rules.disallowedTools,
		// A folder of files: which shell commands it has, and in what form.
		...(projectKind() === "files" ? { appendSystemPrompt: FILES_AGENT_SHELL_NOTE } : {}),
		model: claudeCodeModel(),
		maxTurns: claudeCodeMaxTurns(),
		...(tools ? { mcpConfigPath: tools.configPath } : {}),
	});
	const limitSeconds = Math.ceil(AGENT_RUN_BUDGET_MS / 1000) + IN_SANDBOX_GRACE_SECONDS;


	// No env: the sandbox's own (with its placeholder key) is what Claude
	// Code must see.
	const run = sandbox.runCommand({
		cmd: "bash",
		args: ["-c", CLAUDE_CODE_RUNNER, "claude-code-run", CLAUDE_CODE_PID, String(limitSeconds), `${PROGRESS_DIR}/${sessionId}.jsonl`, PROGRESS_LAST, ...args],
		cwd: APP_DIR,
	});
	// Once the budget has run out nobody waits for it; a late failure must
	// not go unhandled.
	run.catch(() => undefined);


	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), AGENT_RUN_BUDGET_MS);
	});
	try {
		const result = await Promise.race([run, late]);
		if (!result) {
			return null;
		}
		return { sessionId, exitCode: result.exitCode, stdout: await result.stdout(), stderr: await result.stderr() };
	} finally {
		clearTimeout(timer);
	}


}


// What the agent said when it finished: its text, this run's cost and its
// tokens. Throws when the run failed, with one plain message when the
// reason is that there is no model access.
export async function readAgentReply(sandbox: DevSandbox, output: ClaudeCodeOutput) {


	const parsed = parseClaudeCodeStream(output.stdout);


	if (claudeCodeNeedsLogin(parsed, output.stderr)) {
		noteEvent(sandbox, "agent", "Claude Code has no model access", parsed.errorText ?? output.stderr.slice(0, 500));
		throw new Error(CLAUDE_CODE_NO_MODEL_ACCESS_MESSAGE);
	}
	if (parsed.isError || output.exitCode !== 0) {
		const detail = parsed.errorText ?? (output.stderr || output.stdout).slice(-1500);
		throw new Error(`Claude Code failed (exit ${output.exitCode}): ${detail}`.slice(0, 2000));
	}
	console.log("---------- Dev Env Claude Code Run (turns, tool calls, refused): ", parsed.numTurns, parsed.steps.length, parsed.permissionDenials);


	// The result's cost is the conversation's total so far: this run's is
	// what it added since the last finished run. A run that was stopped or
	// timed out left no total behind, so its spend lands on the next one.
	let cost: number | undefined;
	if (parsed.costUsd !== undefined) {
		const file = costFileFor(output.sessionId);
		const before = Number((await sh(sandbox, `cat ${file} 2>/dev/null`)).stdout) || 0;
		cost = Math.max(0, parsed.costUsd - before);
		await sandbox.writeFiles([{ path: file, content: String(parsed.costUsd) }]);
	}


	return { summary: parsed.reply, cost, tokens: parsed.usage?.total };


}


// The counterpart of opencode's trackRunCost. Claude Code's cost comes with
// its result (readAgentReply), so:
//   cost()     is the cost it is given, the one readAgentReply worked out.
//              A run that was stopped or timed out has none (undefined).
//   slowest()  null: the stream has no per-step times. (The transcript has
//              timestamps, but its format is internal and changes between
//              releases, https://code.claude.com/docs/en/sessions.)
export async function trackRunCost(_sandbox: DevSandbox, _sessionId: string) {
	return {
		cost: async (fallback?: number) => fallback,
		slowest: async (): Promise<RunStep | null> => null,
	};
}



// What the running (or last) run of a chat's session has done so far, from
// the byte offset `after` (undefined: from the start of the session's latest
// run). Without a chat: the session that ran last. One cheap read-only
// command (PROGRESS_READER: a fixed script, values as arguments); it never
// takes the run lock or touches the run. Never throws.
export async function readRunProgress(sandbox: DevSandbox, { chatId, after }: { chatId?: string; after?: number } = {}): Promise<RunProgress> {
	const offset = after !== undefined && Number.isSafeInteger(after) && after >= 0 ? after : undefined;
	try {
		const result = await sandbox.runCommand({
			cmd: "bash",
			args: [
				"-c", PROGRESS_READER, "claude-code-progress",
				PROGRESS_DIR,
				SESSIONS_DIR,
				// The same cleaning as the session file's name (sessionFileFor).
				chatId ? chatId.replace(/[^a-zA-Z0-9-]/g, "") : "",
				String(offset ?? -1),
				String(PROGRESS_READ_MOST),
				String(PROGRESS_LOOK_BACK),
				CLAUDE_CODE_PID,
			],
		});
		// Not sh(): its trimEnd would take the last line's newline, and a
		// line without one is read as half-written.
		return runProgressFromOutput(await result.stdout(), { after: offset, chatId, appDir: APP_DIR });
	} catch (error) {
		console.log("---------- Dev Env Run Progress Error: ", error);
		return { available: false, reason: "The agent's progress could not be read.", running: false, events: [], next: offset ?? 0 };
	}
}
