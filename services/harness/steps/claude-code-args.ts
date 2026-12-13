// @/services/harness/steps/claude-code-args.ts
//
// Claude Code as the coding agent, the pure part: the command line of one
// headless run (`claude -p ...`), reading what it prints (one JSON object
// per line), and telling "it has no model access" from any other failure.
//
// Plain data in, plain data out, no "server-only", so the unit tests can
// load it (tests/unit/claude-code-args.test.ts). steps/claude-code.ts runs
// it in a sandbox.
//
// Everything here is taken from Claude Code's documentation (Dec 2026).
// Each flag group names its page. Anything the pages do not settle is
// marked UNCONFIRMED, with what to check by hand the first time a run is
// tried in a real sandbox.
//
// The model key: inside the sandbox ANTHROPIC_API_KEY is a placeholder and
// a proxy outside adds the real key to each request. So nothing here reads,
// sets or passes a key, and nothing starts a login (`/login` is not
// available in -p mode anyway, and stdin is closed).

import { AGENT_SHELL_ALLOWED, EDITABLE_PATHS, FILES_AGENT_SHELL_ALLOWED, PROTECTED_PATHS, type ProjectKind, SERVER_CODE_PATHS } from "../config";
import type { DevHostApp } from "../providers/types";
import type { ToolServer } from "../types";






////////////////////////////////////////////////////////////////////////////
// The command line
////////////////////////////////////////////////////////////////////////////


export type ClaudeCodeArgsOptions = {
	// What the agent is asked to do. Passed as one argument, after "--".
	prompt: string;
	// The chat's session (a UUID the harness chose and stored, see
	// getOrCreateSession in steps/claude-code.ts).
	sessionId: string;
	// true: the session has a transcript already, so continue it.
	// false: start a new session under this id.
	resume: boolean;
	// Permission rules (claudeCodeToolRules builds the harness's own).
	allowedTools: string[];
	disallowedTools: string[];
	// Optional: text added to the end of Claude Code's own system prompt
	// (a folder of files: FILES_AGENT_SHELL_NOTE). Plain words, no secret.
	appendSystemPrompt?: string;
	// Optional: CLAUDE_CODE_MODEL and CLAUDE_CODE_MAX_TURNS (config.ts).
	model?: string;
	maxTurns?: number;
	// Optional: the run's extra tool servers, as an MCP config file in the
	// sandbox (claudeCodeMcpConfig writes its content). Its servers' tools
	// still need allow rules (toolServerAllowRules) in allowedTools.
	mcpConfigPath?: string;
};


const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(value: string) {
	return UUID.test(value);
}


// The arguments after `claude`, as an array: never a shell string.
export function claudeCodeArgs(options: ClaudeCodeArgsOptions): string[] {


	if (!isSessionId(options.sessionId)) {
		throw new Error(`Not a Claude Code session id (a UUID): ${JSON.stringify(options.sessionId)}`);
	}
	if (options.prompt.trim() === "") {
		throw new Error("Claude Code was given an empty prompt.");
	}
	// A NUL can't be part of a process argument.
	if (options.prompt.includes("\0")) {
		throw new Error("Claude Code's prompt contains a NUL character.");
	}


	const args: string[] = [];


	// ==== Headless, streaming ====
	// https://code.claude.com/docs/en/headless ("Basic usage", "Get structured
	// output", "Stream responses") and https://code.claude.com/docs/en/cli-reference
	// -p: run once without the interactive interface, then exit.
	// --output-format stream-json: one JSON object per line.
	// --verbose: the page's own stream-json examples always pass it.
	// UNCONFIRMED: that stream-json in -p mode REQUIRES --verbose (older
	// releases refused to start without it). Harmless either way.
	args.push("-p", "--output-format", "stream-json", "--verbose");


	// ==== The chat's session ====
	// https://code.claude.com/docs/en/cli-reference (--session-id: "must be a
	// valid UUID"; --resume: by ID) and https://code.claude.com/docs/en/sessions
	// ("Resume by session ID or name"). The harness picks the id itself, so
	// it is known before the first run and nothing has to be read back.
	args.push(options.resume ? "--resume" : "--session-id", options.sessionId);


	// ==== Permissions for an unattended run ====
	// https://code.claude.com/docs/en/permissions ("Permission modes") and
	// https://code.claude.com/docs/en/headless ("Auto-approve tools"):
	// dontAsk denies every call that would otherwise ask, so a run never
	// waits for an answer nobody will give. Reads in the working directory
	// and the read-only commands still run; everything else needs one of the
	// allow rules below. Not bypassPermissions: that would let it edit
	// anything, where opencode's config only allows the UI folders.
	args.push("--permission-mode", "dontAsk");


	// ==== Leave the site repository's own Claude settings out ====
	// https://code.claude.com/docs/en/permissions ("What runs before you trust
	// a folder"): in -p mode a project's .claude/settings.json hooks and its
	// .mcp.json servers run without asking. --setting-sources user reads
	// neither. (The site's .claude folder is a protected path: the agent
	// must not be steered by it either.)
	args.push("--setting-sources", "user");


	// ==== What the agent is told about its tools, only when there is something ====
	// https://code.claude.com/docs/en/cli-reference ("System prompt flags":
	// --append-system-prompt "Appends to the default prompt"). One argument,
	// so commas and quotes in it are just text.
	if (options.appendSystemPrompt !== undefined) {
		if (options.appendSystemPrompt.trim() === "" || options.appendSystemPrompt.includes("\0") || options.appendSystemPrompt.startsWith("-")) {
			throw new Error("Claude Code's added system prompt is empty, holds a NUL or starts with \"-\".");
		}
		args.push("--append-system-prompt", options.appendSystemPrompt);
	}


	// ==== The run's extra tool servers, only when it has some ====
	// https://code.claude.com/docs/en/cli-reference (--mcp-config: "Load MCP
	// servers from JSON files or strings (space-separated)"; with -p it waits
	// for them to connect, up to MCP_TIMEOUT, before the first turn;
	// --strict-mcp-config: skip the servers configured anywhere else, such as
	// .mcp.json, ~/.claude.json or a plugin) and
	// https://code.claude.com/docs/en/permissions ("What runs before you
	// trust a folder": --setting-sources user already leaves .mcp.json out).
	// A file path, never the JSON itself: the config carries a token. The
	// flag takes several values, so the next argument must be a flag: here
	// it is always --allowedTools (a run with tool servers has allow rules
	// for them) or, at the least, the "--" before the prompt.
	if (options.mcpConfigPath !== undefined) {
		if (!/^\/[A-Za-z0-9._/-]+$/.test(options.mcpConfigPath) || options.mcpConfigPath.split("/").includes("..")) {
			throw new Error(`Not an MCP config file path: ${JSON.stringify(options.mcpConfigPath)}`);
		}
		args.push("--strict-mcp-config", "--mcp-config", options.mcpConfigPath);
	}


	// ==== Which tools, and where ====
	// https://code.claude.com/docs/en/cli-reference (--allowedTools,
	// --disallowedTools) and https://code.claude.com/docs/en/permissions
	// ("Permission rule syntax"). A bare name in --disallowedTools removes
	// the tool (WebFetch, WebSearch). Comma-separated in one value, as in the
	// headless page's `--allowedTools "Bash,Read,Edit"`: one value per flag,
	// so no list can run on into the next argument.
	// A comma list of scoped rules with spaces inside the brackets
	// ("Bash(git status *),Bash(git * /*)") splits only on the commas: seen
	// with Claude Code 2.1.341 by scripts/docker-trial/project-trial.ts
	// (step 4d: each rule allowed or refused its own commands).
	if (options.allowedTools.length > 0) {
		args.push("--allowedTools", options.allowedTools.join(","));
	}
	if (options.disallowedTools.length > 0) {
		args.push("--disallowedTools", options.disallowedTools.join(","));
	}


	// ==== Optional ====
	// https://code.claude.com/docs/en/cli-reference (--model: an alias or a
	// full name; --max-turns: print mode only, no limit by default).
	if (options.model !== undefined) {
		if (!/^[A-Za-z0-9][\w.:@[\]/-]*$/.test(options.model)) {
			throw new Error(`Not a model name: ${JSON.stringify(options.model)}`);
		}
		args.push("--model", options.model);
	}
	if (options.maxTurns !== undefined) {
		if (!Number.isInteger(options.maxTurns) || options.maxTurns < 1) {
			throw new Error(`Not a number of turns: ${options.maxTurns}`);
		}
		args.push("--max-turns", String(options.maxTurns));
	}


	// ==== The prompt, last, after "--" ====
	// No shell is involved (runCommand passes each argument as it is), so
	// quotes, newlines and ";" are just text. "--" ends the options, so a
	// prompt that starts with "-" is not read as a flag.
	// UNCONFIRMED: the docs don't mention "--". Claude Code's parser
	// (commander) honours it; check by hand with a prompt of "--help".
	// The other way, the prompt on stdin, isn't open to us: runCommand has
	// no stdin, and stdin is closed so nothing can wait on it.
	args.push("--", options.prompt);


	return args;


}


// The harness's rules for Claude Code, the same as opencode's config
// (writeOpencodeConfig in steps/setup.ts):
//   question: deny          -> AskUserQuestion removed (dontAsk denies it too)
//   webfetch, websearch     -> WebFetch, WebSearch removed
//   external_directory      -> nothing to add: dontAsk refuses reads and
//                              edits outside the working directory
//   edit: only EDITABLE_PATHS, never SERVER_CODE_PATHS or PROTECTED_PATHS
//   bash: only AGENT_SHELL_ALLOWED
// A "/path" rule given on the command line is relative to the working
// directory (https://code.claude.com/docs/en/permissions, "Where a pattern
// anchors"), and a deny always beats an allow. Edit rules cover every tool
// that writes a file ("What Read and Edit rules cover").
export function claudeCodeToolRules(lists: {
	editable: string[];
	serverCode: string[];
	protectedPaths: string[];
	shellAllowed: string[];
} = { editable: EDITABLE_PATHS, serverCode: SERVER_CODE_PATHS, protectedPaths: PROTECTED_PATHS, shellAllowed: AGENT_SHELL_ALLOWED }) {
	const anchored = (root: string) => [`Edit(/${root})`, `Edit(/${root}/**)`];
	return {
		allowedTools: [
			...lists.editable.map((root) => `Edit(/${root}/**)`),
			...lists.shellAllowed.map((pattern) => `Bash(${pattern})`),
		],
		disallowedTools: [
			"WebFetch",
			"WebSearch",
			"AskUserQuestion",
			...lists.serverCode.flatMap(anchored),
			...lists.protectedPaths.flatMap(anchored),
		],
	};
}



// The rules for a project that is a folder of files (HARNESS_PROJECT=files):
//   edit: any file in the working directory ("/**" anchors there, as above)
//         except .git, which is neither edited nor read (its objects and
//         config are the harness's: a changed hook or config would run, or
//         undo the checkpoint, behind its back)
//   bash: only FILES_AGENT_SHELL_ALLOWED (git's read-only views), minus
//         FILES_AGENT_SHELL_DENIED. A deny beats an allow, whichever is
//         narrower ("A broad deny rule like Bash(aws *) blocks every
//         matching call, including calls that also match a narrower allow
//         rule", https://code.claude.com/docs/en/permissions, "Manage
//         permissions"), and a deny applies to every part of a compound
//         command ("Compound commands"). Nothing else may run unless
//         Claude Code itself counts it read-only in the working directory
//         ("Read-only commands": ls, cat, grep, ...; "dontAsk ... File reads
//         in your working directories and other actions that need no
//         approval still run"), so nothing writes, deletes, reaches the
//         network or leaves the folder.
//   WebFetch, WebSearch and AskUserQuestion removed, as for a site.
// Reads outside the working directory are refused by dontAsk, as for a site.
//
// Tried against Claude Code itself, with a stand-in model and no model call,
// by scripts/docker-trial/project-trial.ts (step 4d, SHELL_PROBES).
export function claudeCodeFilesToolRules(shellAllowed: string[] = FILES_AGENT_SHELL_ALLOWED) {
	return {
		allowedTools: [
			"Edit(/**)",
			...shellAllowed.map((pattern) => `Bash(${pattern})`),
		],
		disallowedTools: [
			"WebFetch",
			"WebSearch",
			"AskUserQuestion",
			"Edit(/.git)",
			"Edit(/.git/**)",
			"Read(/.git)",
			"Read(/.git/**)",
			...FILES_AGENT_SHELL_DENIED.map((pattern) => `Bash(${pattern})`),
		],
	};
}


// What the git views may not carry:
//   --output     their one way to write a file (git diff/log/show --output=<file>;
//                git refuses an abbreviation of it as ambiguous)
//   --no-index   git diff of two paths on the disk, anywhere
//   " /", "../", a last " ..", " ~", "$"
//                a path outside the folder (git diff also compares two paths
//                with no --no-index when one is outside the working tree), or
//                one the shell would expand to anything. So `git -C <dir>` is
//                refused too: the agent runs git where it already is. A
//                revision range (HEAD~3..main) has no space before its "~"
//                and no "/" after its "..", so it still runs.
export const FILES_AGENT_SHELL_DENIED = [
	"git *--output*",
	"git *--no-index*",
	"git * /*",
	"git *../*",
	"git * ..",
	"git * ~*",
	"git *$*",
];


// Added to Claude Code's system prompt in a folder of files, so the model
// writes the forms the rules allow instead of being refused.
export const FILES_AGENT_SHELL_NOTE = [
	"Your shell runs only git's read-only views: git status, git diff, git log and git show.",
	"Run them as plain commands in the current folder, with paths relative to it, for example: git status, git diff -- board.sch, git log --oneline -5, git show HEAD~1 --stat.",
	"Do not use git -C, cd, absolute paths, paths starting with ../ or ~, shell variables, --output or --no-index: those are refused, and so is every other shell command.",
	"Read, search and edit files with your own file tools.",
].join(" ");


// The rules a run is given, by what the project is (projectKind in config.ts).
export function claudeCodeToolRulesFor(kind: ProjectKind) {
	return kind === "files" ? claudeCodeFilesToolRules() : claudeCodeToolRules();
}






////////////////////////////////////////////////////////////////////////////
// The run's extra tool servers (MCP over HTTP)
////////////////////////////////////////////////////////////////////////////
// runAgent's toolServers: servers the app serves on itself, given to one
// Claude Code run as an MCP config file. Pure: steps/claude-code.ts writes
// the file into the sandbox's home and passes its path.


// One server as Claude Code is given it.
export type ToolServerEntry = {
	name: string;
	url: string;
	headers: Record<string, string>;
};


// A server's name is the middle of its tools' names, mcp__<name>__<tool>
// (https://code.claude.com/docs/en/permissions, "MCP"): lower-case letters,
// digits and "-", so it never holds "__" or ends in "_" (which the page
// says changes how a rule is read), and needs no rewriting.
const TOOL_SERVER_NAME = /^[a-z][a-z0-9-]{0,39}$/;

// RFC 9110 field names (token characters), and values with no CR, LF or NUL.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[^\r\n\0]*$/;


// Which of the run's tool servers it gets, and at which address: each
// server's path is put after the address the sandbox reaches the app at
// (hostApp), and the provider's headers (a proxy's token) are added to the
// server's own. A server is left out, with a note saying why, when its name
// or path is not one this allows, when its headers would replace the
// provider's, or when there is no address at all (hostApp null). Never
// throws: a run without its tools still runs.
export function toolServerEntries(servers: ToolServer[], hostApp: DevHostApp | null, pathPrefix: string): { entries: ToolServerEntry[]; notes: string[] } {


	const entries: ToolServerEntry[] = [];
	const notes: string[] = [];
	if (servers.length === 0) {
		return { entries, notes };
	}
	if (!hostApp) {
		notes.push(`Tool servers left out of this run (${servers.map((server) => server.name).join(", ")}): this sandbox service gives no address for the app.`);
		return { entries, notes };
	}


	const seen = new Set<string>();
	for (const server of servers) {
		const name = typeof server.name === "string" ? server.name : "";
		const shownName = JSON.stringify(name.slice(0, 60));
		if (!TOOL_SERVER_NAME.test(name)) {
			notes.push(`Tool server ${shownName} left out: a name is lower-case letters, digits and "-", starting with a letter, at most 40.`);
			continue;
		}
		if (seen.has(name)) {
			notes.push(`Tool server ${shownName} left out: the name is given twice.`);
			continue;
		}
		const toolPath = typeof server.path === "string" ? server.path : "";
		if (!toolPath.startsWith(pathPrefix) || !/^\/[A-Za-z0-9._~%/-]*$/.test(toolPath) || toolPath.includes("..") || toolPath.includes("//")) {
			notes.push(`Tool server ${shownName} left out: its path is not a plain path under ${pathPrefix}.`);
			continue;
		}
		const own = server.headers ?? {};
		const providerNames = Object.keys(hostApp.headers).map((header) => header.toLowerCase());
		const bad = Object.keys(own).find((header) => !HEADER_NAME.test(header) || typeof own[header] !== "string" || !HEADER_VALUE.test(own[header]) || providerNames.includes(header.toLowerCase()));
		if (bad !== undefined) {
			// The header's name only, never its value.
			notes.push(`Tool server ${shownName} left out: its header ${JSON.stringify(bad.slice(0, 60))} is not allowed.`);
			continue;
		}
		seen.add(name);
		entries.push({ name, url: `${hostApp.url}${toolPath}`, headers: { ...own, ...hostApp.headers } });
	}
	return { entries, notes };


}


// The MCP config file's content.
// https://code.claude.com/docs/en/mcp ("Project scope" and "Environment
// variable expansion in .mcp.json"): {"mcpServers": {"<name>": {"type":
// "http", "url": ..., "headers": {...}}}}. "type" is required: an entry with
// a url and no type is read as a stdio server and skipped. Header values are
// written as they are; none holds "${", so Claude Code expands nothing in
// them. No "timeout" or "alwaysLoad": left at Claude Code's defaults (an
// unknown field could get the whole entry skipped on an older release).
export function claudeCodeMcpConfig(entries: ToolServerEntry[]): string {
	const mcpServers: Record<string, { type: "http"; url: string; headers: Record<string, string> }> = {};
	for (const entry of entries) {
		if (Object.values(entry.headers).some((value) => value.includes("${"))) {
			throw new Error(`Tool server ${JSON.stringify(entry.name)} has a header value Claude Code would expand.`);
		}
		mcpServers[entry.name] = { type: "http", url: entry.url, headers: entry.headers };
	}
	return `${JSON.stringify({ mcpServers }, null, 2)}\n`;
}


// Allow rules for every tool of these servers
// (https://code.claude.com/docs/en/permissions, "MCP": "mcp__puppeteer__*
// uses wildcard syntax and also matches all tools from the puppeteer
// server"). Needed: under --permission-mode dontAsk a tool with no allow
// rule is refused.
export function toolServerAllowRules(names: string[]) {
	return names.map((name) => `mcp__${name}__*`);
}






////////////////////////////////////////////////////////////////////////////
// Reading the stream
////////////////////////////////////////////////////////////////////////////
// https://code.claude.com/docs/en/agent-sdk/typescript (SDKMessage and the
// types below) and https://code.claude.com/docs/en/headless ("Stream
// responses": "Find each result message by type, because a message such as
// a task notification can follow a result and start another turn").
// Only the fields read here are typed.


type StreamLine = {
	type?: string;
	subtype?: string;
	session_id?: string;
	parent_tool_use_id?: string | null;
	// assistant / user
	message?: { content?: unknown };
	// assistant: SDKAssistantMessageError ("authentication_failed", ...)
	error?: string;
	// result
	is_error?: boolean;
	result?: string;
	errors?: string[];
	total_cost_usd?: number;
	num_turns?: number;
	usage?: {
		input_tokens?: number;
		output_tokens?: number;
		cache_creation_input_tokens?: number;
		cache_read_input_tokens?: number;
	};
	permission_denials?: unknown[];
};


export type ClaudeCodeStep = {
	// The tool: "Bash", "Read", "Edit", ...
	tool: string;
	// What it was asked to do, in a line (a command, a file, a pattern).
	what: string;
	// The tool's result said it failed (or was refused).
	failed: boolean;
};


export type ClaudeCodeUsage = {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheCreationTokens: number;
	total: number;
};


export type ClaudeCodeResult = {
	// The final assistant text: the result message's "result", or, with no
	// result message (a run cut off), the last text the agent wrote.
	reply: string;
	sessionId?: string;
	// The result's total_cost_usd. On a resumed session this is the WHOLE
	// conversation's total, earlier runs included
	// (https://code.claude.com/docs/en/headless, "Pipe data through Claude").
	costUsd?: number;
	// UNCONFIRMED: whether "usage" on a resumed session is this run's or the
	// conversation's (the docs only say so of the cost).
	usage?: ClaudeCodeUsage;
	numTurns?: number;
	// How many tool calls the permission rules refused.
	permissionDenials?: number;
	// Anything but a finished, successful run: an error result, or no
	// result message at all.
	isError: boolean;
	errorText?: string;
	// The assistant's error kind, when it gave one.
	errorKind?: string;
	// Whether a result message was seen at all.
	finished: boolean;
	// The error kinds of the API retries on the way (system/api_retry).
	retryErrors: string[];
	steps: ClaudeCodeStep[];
};


const WHAT_MOST = 300;


function whatOf(input: unknown): string {
	if (!input || typeof input !== "object") {
		return "";
	}
	const from = input as Record<string, unknown>;
	const first = [from.command, from.file_path, from.pattern, from.path, from.url, from.query].find((value) => typeof value === "string" && value);
	const text = typeof first === "string" ? first : Object.keys(from).length > 0 ? JSON.stringify(from) : "";
	return text.replace(/\s+/g, " ").trim().slice(0, WHAT_MOST);
}


function blocksOf(line: StreamLine): Record<string, unknown>[] {
	const content = line.message?.content;
	if (!Array.isArray(content)) {
		return [];
	}
	return content.filter((block): block is Record<string, unknown> => Boolean(block) && typeof block === "object");
}


// One JSON object per line. Blank lines, lines that aren't JSON (anything
// else that reached stdout) and a last line cut short are skipped.
export function parseClaudeCodeStream(stdout: string): ClaudeCodeResult {


	const steps: ClaudeCodeStep[] = [];
	const stepById = new Map<string, ClaudeCodeStep>();
	let sessionId: string | undefined;
	let lastText = "";
	let errorKind: string | undefined;
	let result: StreamLine | undefined;
	const retryErrors: string[] = [];


	for (const raw of stdout.split(/\r?\n/)) {
		const text = raw.trim();
		if (!text.startsWith("{")) {
			continue;
		}
		let line: StreamLine;
		try {
			line = JSON.parse(text) as StreamLine;
		} catch {
			continue;
		}
		if (!line || typeof line !== "object") {
			continue;
		}
		if (typeof line.session_id === "string" && line.session_id) {
			sessionId = line.session_id;
		}


		// Subagents' messages carry the id of the tool call that started
		// them; only the main conversation's (null) are the agent's reply.
		const mainThread = line.parent_tool_use_id === null || line.parent_tool_use_id === undefined;


		if (line.type === "assistant") {
			if (typeof line.error === "string" && line.error) {
				errorKind = line.error;
			}
			const texts: string[] = [];
			for (const block of blocksOf(line)) {
				if (block.type === "text" && typeof block.text === "string") {
					texts.push(block.text);
				}
				if (block.type === "tool_use" && typeof block.name === "string") {
					const step = { tool: block.name, what: whatOf(block.input), failed: false };
					steps.push(step);
					if (typeof block.id === "string") {
						stepById.set(block.id, step);
					}
				}
			}
			if (mainThread && texts.join("").trim()) {
				lastText = texts.join("").trim();
			}
		}


		if (line.type === "user") {
			for (const block of blocksOf(line)) {
				if (block.type === "tool_result" && block.is_error === true && typeof block.tool_use_id === "string") {
					const step = stepById.get(block.tool_use_id);
					if (step) {
						step.failed = true;
					}
				}
			}
		}


		if (line.type === "system" && line.subtype === "api_retry" && typeof line.error === "string") {
			retryErrors.push(line.error);
		}


		// The last result wins: a later turn's result carries the running
		// cost total.
		if (line.type === "result") {
			result = line;
		}
	}


	if (!result) {
		return {
			reply: lastText,
			sessionId,
			isError: true,
			errorText: errorKind ? `Claude Code stopped with "${errorKind}" before it finished.` : "Claude Code stopped before it finished (no result).",
			errorKind,
			finished: false,
			retryErrors,
			steps,
		};
	}


	const usage = result.usage
		? (() => {
			const inputTokens = result.usage?.input_tokens ?? 0;
			const outputTokens = result.usage?.output_tokens ?? 0;
			const cacheReadTokens = result.usage?.cache_read_input_tokens ?? 0;
			const cacheCreationTokens = result.usage?.cache_creation_input_tokens ?? 0;
			return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, total: inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens };
		})()
		: undefined;


	// subtype "success" (which can still have is_error), or one of the
	// "error_..." subtypes, which have "errors" and no "result".
	const failedSubtype = typeof result.subtype === "string" && result.subtype.startsWith("error");
	// An assistant message's error kind alone doesn't fail a run that went
	// on to a successful result (it may have been one turn of several).
	const isError = result.is_error === true || failedSubtype;
	const reply = typeof result.result === "string" ? result.result.trim() : lastText;
	const errorText = !isError
		? undefined
		: [
			failedSubtype ? result.subtype : undefined,
			...(Array.isArray(result.errors) ? result.errors.filter((entry) => typeof entry === "string") : []),
			result.is_error ? reply : undefined,
		].filter(Boolean).join(": ") || "Claude Code reported an error.";


	return {
		reply,
		sessionId: result.session_id || sessionId,
		costUsd: typeof result.total_cost_usd === "number" ? result.total_cost_usd : undefined,
		usage,
		numTurns: typeof result.num_turns === "number" ? result.num_turns : undefined,
		permissionDenials: Array.isArray(result.permission_denials) ? result.permission_denials.length : undefined,
		isError,
		errorText,
		errorKind,
		finished: true,
		retryErrors,
		steps,
	};


}






////////////////////////////////////////////////////////////////////////////
// No model access
////////////////////////////////////////////////////////////////////////////
// A sandbox whose key isn't stored on the host gets its requests refused.
// Said as one plain message instead of whatever Claude Code printed.


export const CLAUDE_CODE_NO_MODEL_ACCESS_MESSAGE =
	"Claude Code in the sandbox has no model access: store the key on the host with `sbx secret set anthropic`";


// The assistant / api_retry error kinds that mean the key or the sign-in is
// the problem (https://code.claude.com/docs/en/agent-sdk/typescript,
// SDKAssistantMessageError; https://code.claude.com/docs/en/headless,
// "Handle API retries").
const AUTH_ERROR_KINDS = new Set(["authentication_failed", "oauth_org_not_allowed"]);


// What Claude Code prints when it has no usable key or sign-in.
// UNCONFIRMED: these texts come from Claude Code's own messages as seen in
// use ("Invalid API key · Please run /login", "Not logged in · Please run
// /login", the API's "authentication_error"), not from the docs, which
// only say a missing sign-in is "printed as the result on stdout"
// (https://code.claude.com/docs/en/headless, "Basic usage"). Check by hand:
// run once with no secret stored and see what lands here.
const AUTH_TEXT = [
	/invalid api key/i,
	/please run \/login/i,
	/not logged in/i,
	/authentication_error/i,
	/authentication_failed/i,
	/oauth token (has )?expired/i,
	/x-api-key/i,
	/could not resolve authentication method/i,
];


// Only a failed run is checked: a successful reply may well mention a
// site's /login page.
export function claudeCodeNeedsLogin(parsed: Pick<ClaudeCodeResult, "isError" | "errorKind" | "errorText" | "reply" | "retryErrors">, stderr = ""): boolean {
	if (parsed.errorKind && AUTH_ERROR_KINDS.has(parsed.errorKind)) {
		return true;
	}
	if (!parsed.isError) {
		return false;
	}
	if (parsed.retryErrors.some((kind) => AUTH_ERROR_KINDS.has(kind))) {
		return true;
	}
	const text = [parsed.errorText ?? "", parsed.reply, stderr].join("\n");
	return AUTH_TEXT.some((pattern) => pattern.test(text));
}
