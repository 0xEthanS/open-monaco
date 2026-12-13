// @/services/harness/steps/claude-code-progress.ts
//
// What a Claude Code run has done so far, while it runs: the pure part.
// Plain data in, plain data out, no "server-only", so the unit tests can
// load it (tests/unit/claude-code-progress.test.ts). steps/claude-code.ts
// runs the two scripts in a sandbox; flows/progress.ts is the flow.
//
// Where it is read from: the run's own stream-json output (the same lines
// parseClaudeCodeStream reads at the end), which the runner below appends to
// one file per session in the tools folder AS CLAUDE CODE WRITES IT. Not the
// session transcript (~/.claude/projects/<project>/<session-id>.jsonl):
// Claude Code also appends to that during a run, but its "entry format is
// internal to Claude Code and changes between versions"
// (https://code.claude.com/docs/en/sessions, "Where transcripts are
// stored"), and it has no result line. stream-json is the documented
// "newline-delimited JSON for real-time streaming"
// (https://code.claude.com/docs/en/headless, "Get structured output").
//
// What is shown, and what never is: see runProgressEvents.

import { APP_DIR } from "../config";
import type { RunProgress, RunProgressEvent } from "../types";






////////////////////////////////////////////////////////////////////////////
// The runner (moved here from claude-code.ts so it can be tested)
////////////////////////////////////////////////////////////////////////////


// What runs `claude`: a fixed script, with the pid file, the time limit, the
// progress file, the "latest run" mark and Claude Code's own arguments
// passed as arguments ("$@"), never pasted in.
//   - stdin is /dev/null: nothing can wait for input (a login, a question).
//   - GNU `timeout` puts itself and `claude` in a process group of their
//     own (pgid = its pid), so a stop can end the whole group, any command
//     the agent started included, and its time limit is the backstop for a
//     run nobody is left to stop.
//   - The pid file is removed when the run ends, however it ends.
//   - Progress: claude's stdout is appended to the session's progress file
//     as it is written (a file, so each line lands as Claude Code writes
//     it), and when the run ends THIS run's part of the file is printed, so
//     the command's stdout is exactly what claude printed, as before.
//     Consecutive runs of one session append to the same file, so a reader's
//     offset keeps working from one run to the next. The mark says which
//     session ran last, when, and where its output starts in the file.
//   - Cleaning: progress files untouched for a day are removed, and a
//     session's file over PROGRESS_FILE_MOST is started again, as each run
//     starts. A last line left half-written (a killed run) is ended first,
//     so the new run's first line starts on a line of its own.
// UNCONFIRMED: that the sandbox image has GNU coreutils' `timeout` (Docker
// Sandboxes' images are Debian/Ubuntu based). Check by hand: `timeout --version`.
export const PROGRESS_FILE_MOST = 20_000_000;

export const CLAUDE_CODE_RUNNER = [
	'pid_file="$1"; limit="$2"; log="$3"; last="$4"; shift 4',
	'dir=$(dirname "$log"); mkdir -p "$dir"',
	'find "$dir" -type f -mmin +1440 -delete 2>/dev/null',
	`[ -f "$log" ] && [ "$(( $(wc -c < "$log") ))" -gt ${PROGRESS_FILE_MOST} ] && : > "$log"`,
	'[ -s "$log" ] && [ -n "$(tail -c 1 "$log")" ] && echo >> "$log"',
	'start=0; [ -f "$log" ] && start=$(( $(wc -c < "$log") ))',
	'echo "$(basename "$log" .jsonl) $(date +%s) $start" > "$last"',
	'timeout -k 10 "$limit" claude "$@" < /dev/null >> "$log" &',
	'pid=$!',
	'echo "$pid" > "$pid_file"',
	'wait "$pid"; code=$?',
	'rm -f "$pid_file"',
	'tail -c +"$((start + 1))" "$log"',
	'exit "$code"',
].join("\n");






////////////////////////////////////////////////////////////////////////////
// The reader
////////////////////////////////////////////////////////////////////////////


// At most this many bytes of new output per poll. A single line longer than
// this (a Write of a very large file, a huge tool result) is skipped whole.
export const PROGRESS_READ_MOST = 512 * 1024;

// Bytes read from just before the offset, only to name the tool a result
// belongs to when its call came in an earlier poll. Nothing in them is shown.
export const PROGRESS_LOOK_BACK = 32 * 1024;

// Between the look-back and the new bytes. Never a line of the stream (a
// stream line is JSON, which can't hold a raw newline inside a string).
export const PROGRESS_SEPARATOR = "--harness-progress-look-back-ends--";


// One fixed script, every value an argument:
//   $1 progress folder, $2 sessions folder, $3 chat (letters, digits and
//   dashes, or empty for the latest run's session), $4 offset (-1: from the
//   start of the session's latest run), $5 most bytes, $6 look-back bytes,
//   $7 the running claude's pid file.
// Prints "none" when there is no session to follow, else one header line,
// then [look-back, separator line,] the new bytes. Reads and prints only:
// it never writes, never takes the run lock, never touches the run.
export const PROGRESS_READER = [
	'dir="$1"; sessions="$2"; chat="$3"; after="$4"; most="$5"; back="$6"; pid_file="$7"',
	'case "$after" in -1) ;; ""|*[!0-9]*) after=-1 ;; esac',
	'case "$most" in ""|*[!0-9]*) most=65536 ;; esac',
	'case "$back" in ""|*[!0-9]*) back=0 ;; esac',
	'last=""; started=""; start_at=0',
	'if [ -f "$dir/last" ]; then read -r last started start_at < "$dir/last"; fi',
	'case "$start_at" in ""|*[!0-9]*) start_at=0 ;; esac',
	'case "$started" in *[!0-9]*) started="" ;; esac',
	'if [ -n "$chat" ]; then session=$(cat "$sessions/$chat.claude-code" 2>/dev/null); else session="$last"; fi',
	'case "$session" in ""|*[!0-9a-fA-F-]*) echo none; exit 0 ;; esac',
	'log="$dir/$session.jsonl"',
	'size=0; [ -f "$log" ] && size=$(( $(wc -c < "$log") ))',
	'if [ "$session" != "$last" ]; then started=""; start_at=0; fi',
	'running=no; pid=$(cat "$pid_file" 2>/dev/null)',
	'case "$pid" in ""|*[!0-9]*) ;; *) if [ "$session" = "$last" ] && kill -0 "$pid" 2>/dev/null; then running=yes; fi ;; esac',
	'if [ "$after" = -1 ]; then if [ "$session" = "$last" ]; then from=$start_at; else from=$size; fi; else from=$after; fi',
	'[ "$from" -gt "$size" ] && from=0',
	'skip=0',
	'if [ "$((size - from))" -gt "$most" ]; then',
	'  first=$(( $(tail -c +"$((from + 1))" "$log" | head -n 1 | wc -c) ))',
	'  if [ "$first" -gt "$most" ] && [ "$((from + first))" -lt "$size" ]; then skip=$first; fi',
	'fi',
	'lb=0; if [ "$from" -gt 0 ]; then lb=$back; [ "$lb" -gt "$from" ] && lb=$from; fi',
	'echo "progress session=$session running=$running size=$size from=$from skip=$skip back=$lb started=$started"',
	'[ "$skip" -gt 0 ] && exit 0',
	'[ "$size" -gt 0 ] || exit 0',
	`if [ "$lb" -gt 0 ]; then tail -c +"$((from - lb + 1))" "$log" | head -c "$lb"; printf '\\n%s\\n' "${PROGRESS_SEPARATOR}"; fi`,
	'tail -c +"$((from + 1))" "$log" | head -c "$most"',
].join("\n");






////////////////////////////////////////////////////////////////////////////
// From lines to events
////////////////////////////////////////////////////////////////////////////
// The line shapes are Claude Code's stream-json messages
// (https://code.claude.com/docs/en/agent-sdk/typescript: SDKAssistantMessage,
// SDKUserMessage, SDKResultMessage, SDKPermissionDeniedMessage;
// https://code.claude.com/docs/en/headless, "Follow subagent messages"),
// the same ones parseClaudeCodeStream in claude-code-args.ts reads.
//
// Shown: the main conversation's text blocks, each tool call in plain form,
// whether each call worked or was refused, and the result line.
// Never shown: tool input bodies (file contents, edit strings, a Write's
// text), tool result contents, thinking blocks, system lines (init, retries,
// hooks), the result's own text and costs, sub-agents' words. Everything
// that is shown is cut short and has key-shaped text hidden (hideSecrets).
// Sub-agent lines (parent_tool_use_id set): their tool calls and results
// are kept, marked sub, so a long sub-agent doesn't look like silence;
// their text is dropped.


// Most events per poll, and most characters of text across them. The rest
// is left for the next poll (next stops before it).
export const PROGRESS_EVENTS_MOST = 40;
export const PROGRESS_TEXT_MOST = 4000;

const TEXT_MOST = 300;
const COMMAND_MOST = 200;
const PATH_MOST = 200;
const TOOL_NAME_MOST = 60;

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "NotebookRead"]);


type Line = {
	type?: unknown;
	subtype?: unknown;
	parent_tool_use_id?: unknown;
	message?: { content?: unknown };
	is_error?: unknown;
	tool_name?: unknown;
	tool_use_id?: unknown;
};

type Call = { tool: string; target?: string; sub?: true };


// Key-shaped text, hidden wherever it appears in what is shown.
export function hideSecrets(text: string): string {
	return text
		.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[hidden]")
		.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[hidden]")
		.replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "[hidden]")
		.replace(/\bgithub_pat_[A-Za-z0-9_]{16,}/g, "[hidden]")
		.replace(/\bsbx_[A-Za-z0-9_-]{8,}/g, "[hidden]")
		.replace(/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, "[hidden]")
		.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[hidden]")
		.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[hidden]")
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [hidden]")
		.replace(/(:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[hidden]@")
		// An environment-style NAME=value, and the usual lower-case settings.
		.replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)[A-Z0-9_]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/g, "$1$2[hidden]")
		.replace(/\b(api[_-]?key|apikey|password|passwd|secret|access[_-]?token|auth[_-]?token)(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1$2[hidden]")
		.replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[hidden]");
}


function oneLine(text: string, most: number) {
	const flat = hideSecrets(text.replace(/\s+/g, " ").trim());
	return flat.length > most ? `${flat.slice(0, most - 1)}…` : flat;
}


function blocksOf(line: Line): Record<string, unknown>[] {
	const content = line.message?.content;
	return Array.isArray(content) ? content.filter((block): block is Record<string, unknown> => Boolean(block) && typeof block === "object") : [];
}


function idOf(value: unknown) {
	return typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : undefined;
}


// A file path as the user knows it: relative to the project's folder.
export function relativeToApp(file: string, appDir = APP_DIR) {
	const root = appDir.replace(/\/+$/, "");
	if (file === root) {
		return ".";
	}
	return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
}


// A tool call in plain form. Only the one field named here is ever read
// from its input; everything else in the input is ignored.
function callOf(name: string, input: unknown, appDir: string): Call {
	const tool = oneLine(name, TOOL_NAME_MOST);
	const from = input && typeof input === "object" ? input as Record<string, unknown> : {};
	const text = (value: unknown) => typeof value === "string" && value.trim() ? value : undefined;
	if (FILE_TOOLS.has(name)) {
		const file = text(from.file_path) ?? text(from.notebook_path);
		return file ? { tool, target: oneLine(relativeToApp(file, appDir), PATH_MOST) } : { tool };
	}
	if (name === "Bash") {
		const command = text(from.command);
		return command ? { tool, target: oneLine(command, COMMAND_MOST) } : { tool };
	}
	if (name === "Skill") {
		const skill = text(from.skill) ?? text(from.command) ?? text(from.name);
		return skill ? { tool, target: oneLine(skill, TOOL_NAME_MOST) } : { tool };
	}
	return { tool };
}


function parseLine(raw: string): Line | null {
	const text = raw.trim();
	if (!text.startsWith("{")) {
		return null;
	}
	try {
		const line = JSON.parse(text) as Line;
		return line && typeof line === "object" ? line : null;
	} catch {
		return null;
	}
}


// A tool result's text says the permission rules refused the call.
// UNCONFIRMED: the exact wording Claude Code uses in dontAsk mode; the
// system/permission_denied line (when it is emitted) settles it instead.
const REFUSED_TEXT = /permission|denied|not allowed|haven't granted|has not been granted/i;

function resultText(content: unknown): string {
	if (typeof content === "string") {
		return content.slice(0, 2000);
	}
	if (Array.isArray(content)) {
		return content.map((part) => part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "").join(" ").slice(0, 2000);
	}
	return "";
}


// What the earlier bytes say about tool calls (look-back): their names and
// targets, and which were refused. Nothing from here is shown on its own.
function learnFrom(line: Line, calls: Map<string, Call>, refused: Set<string>, appDir: string) {
	const sub = typeof line.parent_tool_use_id === "string" && line.parent_tool_use_id ? true as const : undefined;
	if (line.type === "assistant") {
		for (const block of blocksOf(line)) {
			const id = idOf(block.id);
			if (block.type === "tool_use" && typeof block.name === "string" && id) {
				calls.set(id, { ...callOf(block.name, block.input, appDir), ...(sub ? { sub } : {}) });
			}
		}
	}
	if (line.type === "system" && line.subtype === "permission_denied") {
		const id = idOf(line.tool_use_id);
		if (id) {
			refused.add(id);
		}
	}
}


// The events of one line (nothing for a line that shows nothing).
function eventsOf(line: Line, calls: Map<string, Call>, refused: Set<string>, appDir: string): RunProgressEvent[] {


	const sub = typeof line.parent_tool_use_id === "string" && line.parent_tool_use_id ? true as const : undefined;
	const events: RunProgressEvent[] = [];


	if (line.type === "assistant") {
		const texts: string[] = [];
		for (const block of blocksOf(line)) {
			if (block.type === "text" && typeof block.text === "string") {
				texts.push(block.text);
			}
			if (block.type === "tool_use" && typeof block.name === "string") {
				const id = idOf(block.id);
				const call = { ...callOf(block.name, block.input, appDir), ...(sub ? { sub } : {}) };
				if (id) {
					calls.set(id, call);
				}
				events.push({ kind: "tool", ...call, ...(id ? { id } : {}) });
			}
		}
		const text = texts.join("\n").trim();
		if (!sub && text) {
			events.unshift({ kind: "text", text: oneLine(text, TEXT_MOST) });
		}
	}


	if (line.type === "user") {
		for (const block of blocksOf(line)) {
			if (block.type !== "tool_result") {
				continue;
			}
			const id = idOf(block.tool_use_id);
			const call = id ? calls.get(id) : undefined;
			const ok = block.is_error !== true;
			const wasRefused = !ok && ((id !== undefined && refused.has(id)) || REFUSED_TEXT.test(resultText(block.content)));
			events.push({
				kind: "tool-result",
				...(call ? { tool: call.tool, ...(call.target ? { target: call.target } : {}) } : {}),
				ok,
				...(wasRefused ? { refused: true as const } : {}),
				...(id ? { id } : {}),
				...(sub || call?.sub ? { sub: true as const } : {}),
			});
		}
	}


	if (line.type === "system" && line.subtype === "permission_denied") {
		learnFrom(line, calls, refused, appDir);
	}


	if (line.type === "result") {
		const failed = line.is_error === true || (typeof line.subtype === "string" && line.subtype.startsWith("error"));
		events.push({ kind: "done", ok: !failed });
	}


	return events;


}


// The events in `chunk` (new bytes from the progress file), and how many of
// its bytes they used: only whole lines are used, so a half-written last line
// is read again next time. `lookBack` (the bytes just before) only names
// tools; lookBackIsWhole: it starts at the file's start, so its first line
// is whole.
export function runProgressEvents(chunk: string, options: { lookBack?: string; lookBackIsWhole?: boolean; appDir?: string } = {}) {


	const appDir = options.appDir ?? APP_DIR;
	const calls = new Map<string, Call>();
	const refused = new Set<string>();


	if (options.lookBack) {
		const lines = options.lookBack.split("\n");
		// The first piece may be the end of a line cut in two.
		for (const raw of options.lookBackIsWhole ? lines : lines.slice(1)) {
			const line = parseLine(raw);
			if (line) {
				learnFrom(line, calls, refused, appDir);
			}
		}
	}


	const events: RunProgressEvent[] = [];
	let textLength = 0;
	let usedBytes = 0;
	let at = 0;


	while (at < chunk.length) {
		const end = chunk.indexOf("\n", at);
		if (end < 0) {
			break;
		}
		const raw = chunk.slice(at, end);
		const line = parseLine(raw);
		const found = line ? eventsOf(line, calls, refused, appDir) : [];
		const foundText = found.reduce((sum, event) => sum + (event.kind === "text" ? event.text.length : 0), 0);
		// Over a cap: leave this line for the next poll, unless it is the
		// first (a line alone over the cap is cut down instead).
		if (events.length > 0 && (events.length + found.length > PROGRESS_EVENTS_MOST || textLength + foundText > PROGRESS_TEXT_MOST)) {
			break;
		}
		events.push(...found.slice(0, PROGRESS_EVENTS_MOST));
		textLength += foundText;
		usedBytes += Buffer.byteLength(raw, "utf8") + 1;
		at = end + 1;
	}


	return { events, usedBytes };


}






////////////////////////////////////////////////////////////////////////////
// The reader's output, as the answer
////////////////////////////////////////////////////////////////////////////


const HEADER = /^progress session=([0-9a-fA-F-]+) running=(yes|no) size=(\d+) from=(\d+) skip=(\d+) back=(\d+) started=(\d*)$/;


// What PROGRESS_READER printed, turned into the poll's answer. `after` is
// the offset the caller passed (undefined: from the latest run's start).
export function runProgressFromOutput(stdout: string, options: { after?: number; chatId?: string; appDir?: string } = {}): RunProgress {


	const fallbackNext = options.after ?? 0;
	const newline = stdout.indexOf("\n");
	const header = newline < 0 ? stdout.trim() : stdout.slice(0, newline);


	if (header.trim() === "none") {
		return {
			available: false,
			reason: options.chatId ? "This chat has no agent run yet." : "No agent run yet in this dev environment.",
			running: false,
			events: [],
			next: fallbackNext,
		};
	}
	const match = HEADER.exec(header.trim());
	if (!match) {
		return { available: false, reason: "The agent's progress could not be read.", running: false, events: [], next: fallbackNext };
	}


	const [, sessionId, running, , fromText, skipText, backText, startedText] = match;
	const from = Number(fromText);
	const skip = Number(skipText);
	const base = {
		available: true,
		running: running === "yes",
		sessionId,
		...(startedText ? { startedAt: Number(startedText) * 1000 } : {}),
	};


	// One line too long to read: step over it.
	if (skip > 0) {
		return { ...base, events: [], next: from + skip };
	}


	let body = newline < 0 ? "" : stdout.slice(newline + 1);
	let lookBack = "";
	if (Number(backText) > 0) {
		const marker = `\n${PROGRESS_SEPARATOR}\n`;
		const cut = body.indexOf(marker);
		if (cut >= 0) {
			lookBack = body.slice(0, cut);
			body = body.slice(cut + marker.length);
		}
	}


	const { events, usedBytes } = runProgressEvents(body, { lookBack, lookBackIsWhole: Number(backText) === from, appDir: options.appDir });
	return { ...base, events, next: from + usedBytes };


}
