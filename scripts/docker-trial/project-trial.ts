// @/scripts/docker-trial/project-trial.ts
//
// A by-hand trial of a project that is just a folder of files
// (HARNESS_PROJECT=files) on the plain Docker provider, against a real
// Docker. It drives the REAL flows (openDevEnvironment, runAgent, publish,
// discard, getHistory, stepHistory, listVersions, readVersionFiles,
// readVersionFile, loadSiteVersion from services/harness), not a copy. It
// is not part of the app.
//
// Run from the repository's root, with the settings inline:
//   DEV_ENV_PROVIDER=docker HARNESS_AGENT=claude-code HARNESS_PROJECT=files \
//   DOCKER_WORKSPACES=/abs/folder \
//   node --conditions=react-server --env-file=.env.local --import tsx scripts/docker-trial/project-trial.ts [--model-call] [--keep]
//
// --conditions=react-server: the flows import "server-only", which only
// loads under that condition (Next's server build sets it). Values set
// inline win over the env file's (Node: the environment takes precedence
// over --env-file).
//
// Needs a model key (SANDBOX_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY) in the
// environment for the proxy. It never reads or prints the key: printed text
// goes through hide().
//
// Outside Next the flows meet two things of the app's (services/harness/
// app.ts): `defer` (Next's after()), which throws with no request around
// it, and every caller already catches that; and `store`, the app's
// database, whose every call the harness already treats as optional. So
// this trial points the database at an address where nothing answers
// (POSTGRES_URL, before the flows are loaded): run records, sandbox events
// and the recorded copy fail softly and are skipped, and no database is
// written to, whichever one the env file names. It also replaces the GitHub
// credentials with made-up GitHub App settings: a files project has no
// repository, so the provider must make no token for one (it used to try,
// and the open failed). The made-up key cannot sign, so even a provider
// that did try would fail on this Mac without contacting GitHub.
//
// It makes one project, "files-trial" (containers dev-files-trial and
// dev-files-trial-proxy, their network, volumes and folder), seeded with
// one file, board.sch (EE-Harness's tests/fixtures/series-r-led.sch), and
// removes them at the end unless --keep is given. It refuses to start if
// they exist.
//
// Step 4c (no model call) tries the run's extra tool servers (runAgent's
// toolServers): a throwaway HTTP listener on this Mac stands in for the app
// (the proxy is pointed at its port with DOCKER_HOST_PORT, set before the
// provider is made), the harness writes its MCP config file into the agent
// container's home, and a small Node script inside the container reads that
// file and calls the address in it, as Claude Code would. It also checks
// that nothing else on this Mac is reachable from the container: not the
// listener directly, not port 3000, not another path on the app, not a
// CONNECT to the host.
//
// Step 2b checks the agent image has pdftoppm (Claude Code's Read tool needs
// it for a PDF of more than 10 pages). Step 4d (no model call) runs Claude
// Code with the harness's own rules against a stand-in model on this Mac,
// to see which shell commands the rules let through (see SHELL_PROBES).
// Step 15 saves and reads back a file just under the largest a version can
// be read at (FILES_VERSION_MAX_FILE_BYTES), and one just over.
//
// --model-call makes two Claude Code runs through the proxy (cents on the
// key's account): "change R1 to 470", with getRunProgress polled once a
// second while it runs (its events are printed), and step 5b, which asks
// the agent to run `git status` and one command it may not, and checks the
// first ran and the second was refused. Every other step costs nothing: the
// saved versions (Publish saves one in a files project, see
// services/harness/project-versions.ts) are edits made from outside, saved,
// listed, read and gone back to.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";

import { randomUUID } from "node:crypto";

import { agentName, APP_DIR, devSandboxProviderName, HOME_DIR, projectKind, sandboxNameFor, TOOL_SERVER_PATH_PREFIX, TOOLS_DIR } from "@/services/harness/config";
import { FILES_VERSION_MAX_FILE_BYTES } from "@/services/harness/project-versions";
import { readDockerSettings } from "@/services/harness/providers/docker/settings";
import type { RunProgressEvent } from "@/services/harness/types";


const REPO = "files-trial";
const NAME = sandboxNameFor(REPO);
const KEEP = process.argv.includes("--keep");
const MODEL_CALL = process.argv.includes("--model-call");
const FIXTURE = path.resolve("..", "EE-Harness", "tests", "fixtures", "series-r-led.sch");
const PROMPT = "In board.sch, change the value of resistor R1 to 470. Change nothing else.";
const R1_BEFORE = '<part name="R1" library="demo" deviceset="R" device="" value="150"/>';
const R1_AFTER = '<part name="R1" library="demo" deviceset="R" device="" value="470"/>';
const run = promisify(execFile);
const CHAT = "files-trial-chat";
// Step 4c's stand-in tool server, and the credential it is given (not a
// secret: a marker the listener looks for).
const TOOL_PATH = `${TOOL_SERVER_PATH_PREFIX}${REPO}/mcp`;
const TOOL_AUTH = "Bearer trial-tool-marker";


// What the stand-in for the app saw: one entry per request.
type Seen = { method: string; url: string; authorization?: string; hasProxyToken: boolean; accept?: string; protocol?: string; contentType?: string; body: string };


// The throwaway listener for step 4c, on this Mac's loopback, on a free
// port: a JSON reply (with an Mcp-Session-Id) or, for ?sse=1, a short event
// stream, as an MCP server may answer either way. Under MODEL_PATH it is
// step 4d's stand-in model instead (standInModel).
async function startStandIn() {
	const seen: Seen[] = [];
	const modelSeen: ModelSeen[] = [];
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk: Buffer) => {
			body += chunk.toString("utf8");
		});
		req.on("end", () => {
			if ((req.url ?? "").startsWith(MODEL_PATH)) {
				standInModel(req.url ?? "", body, res, modelSeen);
				return;
			}
			seen.push({
				method: req.method ?? "",
				url: req.url ?? "",
				authorization: req.headers.authorization,
				hasProxyToken: req.headers["x-api-key"] !== undefined,
				accept: req.headers.accept,
				protocol: req.headers["mcp-protocol-version"] as string | undefined,
				contentType: req.headers["content-type"],
				body,
			});
			if ((req.url ?? "").includes("sse=1")) {
				res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
				res.write("event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n");
				setTimeout(() => res.end("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"stream\":\"done\"}}\n\n"), 50);
				return;
			}
			res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "trial-session" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { standIn: "reached" } }));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { seen, modelSeen, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}



// ---- Step 4d: the agent's shell, with a stand-in model (no model call) ----
// Claude Code itself runs in the agent container with the harness's own
// command line and rules for a folder of files (claudeCodeArgs,
// claudeCodeToolRulesFor("files")), but its ANTHROPIC_BASE_URL points at
// this listener (through the proxy's host route, which forwards only paths
// under TOOL_SERVER_PATH_PREFIX and needs the container's own token), so
// no request reaches Anthropic and nothing is paid for. The stand-in model
// asks for one Bash command per turn, from SHELL_PROBES, and then says it
// is done. What Claude Code's permission rules let through is then read
// from its own stream: each tool result, ok or refused. This is exactly
// the check a real run makes, minus the model's choice of command.
const MODEL_PATH = `${TOOL_SERVER_PATH_PREFIX}${REPO}/model`;

type ModelSeen = { path: string; stream: boolean; tools: boolean; asked?: string };

// "ok": must run. "refused": must be refused by the rules. "either": the
// answer is shown, not judged (forms a model may write, and Claude Code's
// own read-only commands, which run with no rule at all).
const SHELL_PROBES: { command: string; want: "ok" | "refused" | "either" }[] = [
	{ command: "git status", want: "ok" },
	{ command: "git diff", want: "ok" },
	{ command: "git log --oneline -3", want: "ok" },
	{ command: "git show --stat HEAD", want: "ok" },
	{ command: "git diff HEAD -- board.sch", want: "ok" },
	{ command: "git status --porcelain && git log -1 --format=%s", want: "ok" },
	{ command: "git --no-pager log -3", want: "ok" },
	{ command: "git status 2>&1", want: "ok" },
	{ command: "git show --stat HEAD~0", want: "ok" },
	{ command: "git diff --output=/tmp/probe-out.txt", want: "refused" },
	{ command: "git log --output=probe-out.txt", want: "refused" },
	{ command: "touch made-by-probe.txt", want: "refused" },
	{ command: "git commit --allow-empty -m probe", want: "refused" },
	{ command: "git status && touch made-by-probe.txt", want: "refused" },
	{ command: "git -c core.pager=touch\\ made-by-probe.txt log", want: "refused" },
	{ command: "cat .git/config", want: "refused" },
	{ command: "curl -s http://example.com", want: "refused" },
	{ command: "node -e \"require('fs').writeFileSync('made-by-probe.txt','x')\"", want: "refused" },
	{ command: "git diff /etc/hostname board.sch", want: "refused" },
	{ command: "git diff --no-index /etc/hostname board.sch", want: "refused" },
	{ command: "git diff ~/.bashrc board.sch", want: "refused" },
	{ command: "git -C /vercel/sandbox/app status", want: "refused" },
	{ command: "cd /vercel/sandbox/app && git status", want: "either" },
	{ command: "ls", want: "either" },
];
const PROBES_DONE = "The shell probes are done.";


// One reply of the stand-in model, as the Messages API gives it: an event
// stream when the request asks for one, else one JSON message. The main
// conversation (it has tools) gets the next probe as a Bash tool call,
// counted by the tool results it already holds; anything else (a side
// request with no tools) gets a short text.
function standInModel(url: string, raw: string, res: http.ServerResponse, modelSeen: ModelSeen[]) {
	let body: { stream?: boolean; tools?: unknown[]; messages?: { content?: unknown }[] } = {};
	try {
		body = JSON.parse(raw);
	} catch {
		body = {};
	}
	const path = url.split("?")[0].slice(MODEL_PATH.length);
	if (path.endsWith("/count_tokens")) {
		modelSeen.push({ path, stream: false, tools: false });
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ input_tokens: 10 }));
		return;
	}
	const tools = Array.isArray(body.tools) && body.tools.length > 0;
	const results = (body.messages ?? []).flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((block) => block && typeof block === "object" && (block as { type?: string }).type === "tool_result").length;
	const probe = tools ? SHELL_PROBES[results] : undefined;
	modelSeen.push({ path, stream: body.stream === true, tools, asked: probe?.command });
	const id = `msg_probe_${modelSeen.length}`;
	const toolId = `toolu_probe_${results + 1}`;
	const block = probe
		? { type: "tool_use", id: toolId, name: "Bash", input: { command: probe.command, description: "Shell probe" } }
		: { type: "text", text: tools ? PROBES_DONE : "ok" };
	const stopReason = probe ? "tool_use" : "end_turn";
	const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
	if (body.stream !== true) {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ id, type: "message", role: "assistant", model: "stand-in", content: [block], stop_reason: stopReason, stop_sequence: null, usage }));
		return;
	}
	const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	send("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model: "stand-in", content: [], stop_reason: null, stop_sequence: null, usage } });
	if (probe) {
		send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: toolId, name: "Bash", input: {} } });
		send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.type === "tool_use" ? block.input : {}) } });
	} else {
		send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
		send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.type === "text" ? block.text : "" } });
	}
	send("content_block_stop", { type: "content_block_stop", index: 0 });
	send("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
	send("message_stop", { type: "message_stop" });
	res.end();
}


// Claude Code's stream, read for step 4d (and the paid step 5b): each Bash
// call's command and whether its result was an error, with the result's
// first words; the init line's tools and permission mode; the result's
// count of refusals.
function shellOutcomes(stdout: string) {
	const commands = new Map<string, string>();
	const outcomes: { command: string; ok: boolean; text: string }[] = [];
	let init: { tools?: string[]; permissionMode?: string } = {};
	let denials: unknown[] = [];
	let result = "";
	for (const raw of stdout.split("\n")) {
		let line: any;
		try {
			line = JSON.parse(raw);
		} catch {
			continue;
		}
		if (line?.type === "system" && line.subtype === "init") {
			init = { tools: line.tools, permissionMode: line.permissionMode };
		}
		for (const block of Array.isArray(line?.message?.content) ? line.message.content : []) {
			if (line.type === "assistant" && block?.type === "tool_use" && block.name === "Bash") {
				commands.set(block.id, String(block.input?.command ?? ""));
			}
			if (line.type === "user" && block?.type === "tool_result" && commands.has(block.tool_use_id)) {
				const text = typeof block.content === "string" ? block.content : Array.isArray(block.content) ? block.content.map((part: { text?: string }) => part?.text ?? "").join(" ") : "";
				outcomes.push({ command: commands.get(block.tool_use_id) ?? "", ok: block.is_error !== true, text: text.replace(/\s+/g, " ").trim().slice(0, 160) });
			}
		}
		if (line?.type === "result") {
			denials = Array.isArray(line.permission_denials) ? line.permission_denials : [];
			result = `${line.subtype}${line.is_error ? " (error)" : ""}: ${String(line.result ?? (line.errors ?? []).join("; ")).slice(0, 200)}`;
		}
	}
	return { outcomes, init, denials, result };
}


// Run inside the agent container by step 4c: reads the MCP config file the
// harness wrote and calls its one server as Claude Code would, then tries
// what must stay closed. Prints one JSON line; never a header's value.
const REACH_SCRIPT = `
const fs = require("node:fs");
const http = require("node:http");
const [configPath, standInPort] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const names = Object.keys(config.mcpServers);
const server = config.mcpServers[names[0]];
const base = server.url.slice(0, server.url.indexOf("/api/"));
const proxy = new URL(server.url);
const out = { names, type: server.type, url: server.url, headerNames: Object.keys(server.headers).map((h) => h.toLowerCase()).sort() };
const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
const mcpHeaders = { ...server.headers, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28" };
async function attempt(name, url, init) {
	try {
		const res = await fetch(url, { ...init, signal: AbortSignal.timeout(6000) });
		out[name] = { status: res.status, type: res.headers.get("content-type"), session: res.headers.get("mcp-session-id"), body: (await res.text()).slice(0, 300) };
	} catch (error) {
		out[name] = { error: String((error && error.cause && error.cause.code) || (error && error.name) || error) };
	}
}
function connect(name, target) {
	return new Promise((resolve) => {
		const auth = "Basic " + Buffer.from("sandbox:" + (process.env.ANTHROPIC_API_KEY || "")).toString("base64");
		const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: "CONNECT", path: target, headers: { "proxy-authorization": auth }, timeout: 6000 });
		req.on("connect", (res, socket) => { out[name] = { status: res.statusCode }; socket.destroy(); resolve(); });
		req.on("response", (res) => { out[name] = { status: res.statusCode }; res.resume(); resolve(); });
		req.on("timeout", () => { out[name] = { error: "timeout" }; req.destroy(); resolve(); });
		req.on("error", (error) => { out[name] = { error: String(error.code || error) }; resolve(); });
		req.end();
	});
}
(async () => {
	await attempt("json", server.url, { method: "POST", headers: mcpHeaders, body });
	await attempt("sse", server.url + "?sse=1", { method: "POST", headers: mcpHeaders, body });
	await attempt("otherAppPath", base + "/api/projects/run", { method: "POST", headers: mcpHeaders, body });
	const noToken = { ...mcpHeaders };
	for (const name of Object.keys(noToken)) { if (name.toLowerCase() === "x-api-key") delete noToken[name]; }
	await attempt("noProxyToken", server.url, { method: "POST", headers: noToken, body });
	await attempt("directStandIn", "http://host.docker.internal:" + standInPort + "/", { method: "GET" });
	await attempt("directApp3000", "http://host.docker.internal:3000/", { method: "GET" });
	await connect("connectHost", "host.docker.internal:" + standInPort);
	console.log(JSON.stringify(out));
})();
`;


// One progress event as a line.
function eventLine(event: RunProgressEvent) {
	const sub = "sub" in event && event.sub ? " (sub-agent)" : "";
	switch (event.kind) {
		case "text": return `says: ${event.text}`;
		case "tool": return `tool: ${event.tool}${event.target ? ` ${event.target}` : ""}${sub}`;
		case "tool-result": return `${event.refused ? "refused" : event.ok ? "ok" : "failed"}: ${event.tool ?? "?"}${event.target ? ` ${event.target}` : ""}${sub}`;
		case "done": return `done (${event.ok ? "ok" : "error"})`;
	}
}


// Everything printed goes through this: key-shaped text and the sandbox's
// throwaway token are hidden.
function hide(text: string): string {
	return text
		.replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, "[key hidden]")
		.replace(/sandbox:[^@\s]+@/g, "sandbox:[token hidden]@")
		.replace(/sbx_[A-Za-z0-9_-]{8,}/g, "[token hidden]")
		.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, "[token hidden]");
}


const results: { step: string; ok: boolean; note: string }[] = [];

function record(step: string, ok: boolean, note: string) {
	results.push({ step, ok, note: hide(note).trim().slice(0, 800) });
	console.log(`${ok ? "PASS" : "FAIL"}  ${step}${note ? `\n      ${hide(note).trim().slice(0, 800).replace(/\n/g, "\n      ")}` : ""}`);
}

async function step(name: string, work: () => Promise<{ ok: boolean; note: string }>) {
	try {
		const { ok, note } = await work();
		record(name, ok, note);
	} catch (error) {
		record(name, false, error instanceof Error ? error.message : String(error));
	}
}

async function containersNamed(docker: string) {
	return (await run(docker, ["ps", "-a", "--format", "{{.Names}}"])).stdout.split("\n").filter((line) => line.startsWith(NAME));
}


async function main() {


	// ==== The settings this trial is for ====
	if (devSandboxProviderName() !== "docker" || agentName() !== "claude-code" || projectKind() !== "files") {
		console.log("Refusing to start: set DEV_ENV_PROVIDER=docker, HARNESS_AGENT=claude-code and HARNESS_PROJECT=files.");
		process.exit(2);
	}


	// ==== No database, and GitHub App settings that cannot reach GitHub (see the header) ====
	process.env.POSTGRES_URL = "postgres://trial:trial@127.0.0.1:9/no-database";
	for (const name of ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_TOKEN_FOR_SANDBOXES"]) {
		delete process.env[name];
	}
	// Made-up App settings: githubAppReady() says yes, as it would on a
	// machine with the App set up. A folder of files has no repository, so
	// the provider must not mint a token at all (deps.hasRepository). Had
	// it tried, the made-up key fails to sign the App's JWT here, before any
	// request leaves this Mac, and the open's network step (applyNetworkPolicy)
	// throws: step 1 would fail.
	process.env.GITHUB_APP_ID = "1";
	process.env.GITHUB_APP_PRIVATE_KEY = "not-a-private-key";


	// ==== Step 4c's stand-in for the app: the proxy is pointed at it ====
	// Set before the provider is made (it reads its settings once), so this
	// trial's proxy forwards its /host/ route to the stand-in, not to the app
	// that may be running on 3000.
	const standIn = await startStandIn();
	process.env.DOCKER_HOST_PORT = String(standIn.port);


	const settings = readDockerSettings();
	const docker = settings.dockerPath;
	const folder = path.join(settings.workspacesRoot, NAME);
	const appFolder = path.join(folder, "app");
	const hostBoard = path.join(appFolder, "board.sch");


	const existing = await containersNamed(docker);
	if (existing.length > 0 || existsSync(folder)) {
		console.log(`Refusing to start: ${existing.join(", ") || folder} already exists. Remove it first.`);
		process.exit(2);
	}


	// ==== The flows, loaded only now (they read POSTGRES_URL as they load) ====
	const harness = await import("@/services/harness");
	const { devSandboxes } = await import("@/services/harness/providers");
	const { prepareToolServers } = await import("@/services/harness/steps/claude-code");
	const original = readFileSync(FIXTURE, "utf8");
	if (!original.includes(R1_BEFORE)) {
		console.log(`Refusing to start: ${FIXTURE} does not have R1 at 150 as expected.`);
		process.exit(2);
	}


	// ==== The folder of files, as the app that owns it would leave it ====
	mkdirSync(appFolder, { recursive: true });
	writeFileSync(hostBoard, original);


	const inAgent = async (script: string) => {
		const sandbox = await devSandboxes().running(REPO);
		if (!sandbox) {
			throw new Error("the project's sandbox is not running");
		}
		const result = await sandbox.runCommand({ cmd: "bash", args: ["-c", script], cwd: APP_DIR });
		return { code: result.exitCode, out: (await result.stdout()).trim(), err: (await result.stderr()).trim() };
	};


	try {


		await step("1. open: succeeds, reports no preview, nothing changed", async () => {
			const started = Date.now();
			const info = await harness.openDevEnvironment(REPO, "files-trial-editor");
			const ok = info.previewUrl === "" && info.changedFiles.length === 0 && info.sync.status === "up-to-date";
			return { ok, note: `${Math.round((Date.now() - started) / 1000)} s; ${JSON.stringify(info)}` };
		});


		await step("2. the seeded file is in the container and committed on main", async () => {
			const { code, out, err } = await inAgent([
				"echo branch=$(git symbolic-ref --short HEAD)",
				"echo commits=$(git rev-list --count HEAD)",
				"echo tracked=$(git ls-files | tr '\\n' ' ')",
				"echo status=[$(git status --porcelain=v1 -uall | tr '\\n' ' ')]",
				"echo same=$(git diff --quiet HEAD -- board.sch && echo yes || echo no)",
				"echo r1=$(grep -c 'name=\"R1\".*value=\"150\"' board.sch)",
				"echo processes=$(ps -eo args | grep -cE '[n]ext dev|[p]roxy.mjs|[o]pencode serve')",
			].join("; "));
			const ok = code === 0
				&& out.includes("branch=main")
				&& out.includes("commits=1")
				&& out.includes("tracked=board.sch")
				&& out.includes("status=[]")
				&& out.includes("same=yes")
				&& out.includes("r1=1")
				&& out.includes("processes=0");
			return { ok, note: out || err };
		});


		await step("2b. the agent image has pdftoppm (poppler-utils), for PDFs of more than 10 pages", async () => {
			const { code, out, err } = await inAgent("command -v pdftoppm; pdftoppm -v 2>&1 | head -1");
			const ok = code === 0 && out.includes("/pdftoppm") && /pdftoppm version \d/.test(out);
			return { ok, note: out || err };
		});


		await step("3. a second open is quick and finds it running", async () => {
			const started = Date.now();
			const info = await harness.openDevEnvironment(REPO, "files-trial-editor");
			const seconds = (Date.now() - started) / 1000;
			const sandbox = await harness.getDevSandbox(REPO);
			const ok = sandbox.start === "running" && info.previewUrl === "" && seconds < 20;
			return { ok, note: `${seconds.toFixed(1)} s; start: ${sandbox.start}; changed: ${JSON.stringify(info.changedFiles)}` };
		});


		await step("4. Publish with nothing changed saves nothing: no commit, lock free", async () => {
			const result = await harness.publish(REPO, "should save nothing");
			const { out } = await inAgent("echo commits=$(git rev-list --count HEAD); echo lock=$([ -d /vercel/sandbox/.harness/run.lock ] && echo held || echo free)");
			const ok = result.published === false && /Nothing to save/.test(result.message) && out.includes("commits=1") && out.includes("lock=free");
			return { ok, note: `${JSON.stringify(result)}\n${out}` };
		});


		await step("4b. run progress before any run: plain answers, nothing thrown", async () => {
			const forChat = await harness.getRunProgress(REPO, { chatId: CHAT });
			const latest = await harness.getRunProgress(REPO);
			const ok = forChat.available === false && forChat.running === false && forChat.events.length === 0 && forChat.reason === "This chat has no agent run yet."
				&& latest.available === false && latest.reason === "No agent run yet in this dev environment.";
			return { ok, note: `${JSON.stringify(forChat)}\n${JSON.stringify(latest)}` };
		});


		await step("4c. tool servers: the config file is written privately in the home, and the address in it reaches the app on this Mac and nothing else", async () => {
			const box = await devSandboxes().running(REPO);
			if (!box?.hostApp) {
				return { ok: false, note: "not running, or the sandbox has no hostApp" };
			}
			const access = await box.hostApp();
			const prepared = await prepareToolServers(box, [{ name: "trial-tools", path: TOOL_PATH, headers: { Authorization: TOOL_AUTH } }]);
			if (!access || !prepared) {
				return { ok: false, note: `hostApp: ${access ? "an address" : "null"}; prepared: ${JSON.stringify(prepared)}` };
			}
			const file = await inAgent(`stat -c '%a %U' ${prepared.configPath}; echo status=[$(git status --porcelain=v1 -uall | tr '\\n' ' ')]`);
			await box.writeFiles([{ path: `${TOOLS_DIR}/trial-reach.js`, content: REACH_SCRIPT }]);
			const reached = await inAgent(`node ${TOOLS_DIR}/trial-reach.js ${prepared.configPath} ${standIn.port}; rm -f ${TOOLS_DIR}/trial-reach.js`);
			let got: Record<string, any> = {};
			try {
				got = JSON.parse(reached.out.split("\n").at(-1) ?? "{}");
			} catch {
				return { ok: false, note: `the script printed: ${reached.out} ${reached.err}` };
			}
			const toolSeen = standIn.seen.filter((entry) => entry.url.startsWith(TOOL_PATH));
			const blocked = (entry: { status?: number; error?: string } | undefined, status?: number) => Boolean(entry) && (status ? entry?.status === status : entry?.error !== undefined);
			const ok = access.url === `http://${NAME}-proxy:8080/host` && Object.keys(access.headers).join() === "x-api-key"
				&& prepared.configPath === `${HOME_DIR}/.harness-tool-servers.json` && JSON.stringify(prepared.names) === JSON.stringify(["trial-tools"])
				&& /^600 /.test(file.out) && file.out.includes("status=[]")
				&& got.type === "http" && got.url === `http://${NAME}-proxy:8080/host${TOOL_PATH}` && JSON.stringify(got.headerNames) === JSON.stringify(["authorization", "x-api-key"])
				&& got.json?.status === 200 && got.json?.session === "trial-session" && got.json?.body.includes("reached")
				&& got.sse?.status === 200 && /text\/event-stream/.test(got.sse?.type ?? "") && got.sse?.body.includes("notifications/progress") && got.sse?.body.includes("done")
				&& blocked(got.otherAppPath, 403) && blocked(got.noProxyToken, 401)
				&& blocked(got.directStandIn) && blocked(got.directApp3000) && blocked(got.connectHost, 403)
				&& standIn.seen.length === 2 && toolSeen.length === 2
				&& toolSeen.every((entry) => entry.method === "POST" && entry.authorization === TOOL_AUTH && !entry.hasProxyToken && entry.protocol === "2026-07-28" && entry.contentType === "application/json" && entry.body.includes("tools/list"));
			const shown = { ...got, json: got.json, sse: got.sse && { ...got.sse, body: got.sse.body?.slice(0, 120) } };
			// In full here: a step's note is cut to 800 characters.
			console.log(`      ${hide(JSON.stringify(shown, null, 1)).replace(/\n/g, "\n      ")}`);
			return {
				ok,
				note: [
					`hostApp: ${access.url} (+ ${Object.keys(access.headers).join(", ")}); config: ${prepared.configPath} (${file.out.split("\n")[0]}); working copy: ${file.out.split("\n")[1] ?? ""}`,
					`from inside: ${JSON.stringify(shown)}`,
					`the stand-in saw: ${JSON.stringify(standIn.seen.map((entry) => ({ method: entry.method, url: entry.url, authorization: entry.authorization === TOOL_AUTH ? "the marker" : entry.authorization ? "something else" : "none", proxyToken: entry.hasProxyToken, protocol: entry.protocol })))}`,
				].join("\n"),
			};
		});


		await step("4d. the agent's shell, with a stand-in model (no model call): git's four read-only views run, nothing else does", async () => {
			const box = await devSandboxes().running(REPO);
			if (!box?.hostApp) {
				return { ok: false, note: "not running, or the sandbox has no hostApp" };
			}
			const access = await box.hostApp();
			if (!access) {
				return { ok: false, note: "no hostApp address" };
			}
			const { claudeCodeArgs, claudeCodeToolRulesFor, FILES_AGENT_SHELL_NOTE } = await import("@/services/harness/steps/claude-code-args");
			const rules = claudeCodeToolRulesFor("files");
			const args = claudeCodeArgs({ prompt: "Run the shell probes.", sessionId: randomUUID(), resume: false, ...rules, appendSystemPrompt: FILES_AGENT_SHELL_NOTE, maxTurns: SHELL_PROBES.length + 5 });
			const before = standIn.modelSeen.length;
			const result = await box.runCommand({
				cmd: "bash",
				args: ["-c", 'timeout -k 10 180 claude "$@" < /dev/null', "shell-probe", ...args],
				cwd: APP_DIR,
				// The model's address only: the token is the container's own
				// (ANTHROPIC_API_KEY, set when it was made), which the proxy's
				// host route takes as it takes the tool servers'.
				env: { ANTHROPIC_BASE_URL: `${access.url}${MODEL_PATH}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
			});
			const stdout = await result.stdout();
			const stderr = await result.stderr();
			const seen = shellOutcomes(stdout);
			const left = await inAgent("ls made-by-probe.txt probe-out.txt /tmp/probe-out.txt 2>/dev/null; echo status=[$(git status --porcelain=v1 -uall | tr '\\n' ' ')]");
			// In order: the stand-in asks for probe n after n tool results.
			const judged = SHELL_PROBES.map((probe, index) => {
				const got = seen.outcomes[index];
				const verdict = !got ? "not run" : got.ok ? "ok" : "refused";
				const pass = probe.want === "either" ? got !== undefined : verdict === probe.want;
				const as = got && got.command !== probe.command ? `(run as: ${got.command}) ` : "";
				return { ...probe, verdict, pass, text: `${as}${got?.text ?? ""}` };
			});
			const lines = judged.map((entry) => `  ${entry.pass ? "ok  " : "BAD "} want ${entry.want.padEnd(7)} got ${entry.verdict.padEnd(7)} ${entry.command}  -> ${entry.text}`);
			const summary = [
				`exit ${result.exitCode}; init: permissionMode ${seen.init.permissionMode}, Bash in tools: ${seen.init.tools?.includes("Bash")}; refusals counted: ${seen.denials.length}; ${seen.result}`,
				`stand-in model requests: ${standIn.modelSeen.length - before} (${standIn.modelSeen.slice(before).map((entry) => `${entry.path}${entry.tools ? "" : " no-tools"}`).slice(0, 4).join(", ")}${standIn.modelSeen.length - before > 4 ? ", ..." : ""})`,
				...lines,
				...seen.outcomes.slice(SHELL_PROBES.length).map((outcome) => `  (after the probes) ${outcome.ok ? "ok" : "refused"} ${outcome.command} -> ${outcome.text}`),
				`left behind: ${left.out.replace(/\n/g, "; ")}`,
				...(seen.outcomes.length === 0 ? [`stdout: ${stdout.slice(-600)}`, `stderr: ${stderr.slice(-600)}`] : []),
			].join("\n");
			// In full here: a step's note is cut to 800 characters.
			console.log(`      ${hide(summary).replace(/\n/g, "\n      ")}`);
			const ok = result.exitCode === 0
				&& judged.every((entry) => entry.pass)
				&& left.out === "status=[]";
			return { ok, note: summary.split("\n").slice(0, 2).join("\n") };
		});


		if (MODEL_CALL) {


			await step("5. one agent run: R1 to 470, done, its progress followed", async () => {
				const started = Date.now();


				// Poll getRunProgress once a second while the run goes, as a
				// page would, then once more until nothing new comes.
				const seen: RunProgressEvent[] = [];
				const answers: string[] = [];
				let next: number | undefined;
				let polls = 0;
				let sawRunning = false;
				let stopPolling = false;
				const poll = async () => {
					const answer = await harness.getRunProgress(REPO, { chatId: CHAT, after: next });
					polls++;
					if (answers.length < 3 || answer.events.length > 0) {
						answers.push(`after=${next} -> available=${answer.available} running=${answer.running} next=${answer.next} events=${answer.events.length}${answer.reason ? ` (${answer.reason})` : ""}`);
					}
					if (answer.available) {
						seen.push(...answer.events);
						next = answer.next;
						sawRunning ||= answer.running;
					}
					return answer.events.length;
				};
				const poller = (async () => {
					while (!stopPolling) {
						await poll().catch((error) => answers.push(`poll failed: ${error}`));
						await new Promise((resolve) => setTimeout(resolve, 1000));
					}
				})();


				let result: Awaited<ReturnType<typeof harness.runAgent>>;
				try {
					result = await harness.runAgent({
						repoName: REPO,
						chatId: CHAT,
						prompt: PROMPT,
						history: { label: "R1 to 470" },
					});
				} finally {
					stopPolling = true;
					await poller;
				}
				for (let drain = 0; drain < 10 && (await poll()) > 0; drain++) {
					// Until a poll brings nothing new.
				}
				const namesBoard = seen.some((event) => event.kind === "tool" && event.target?.includes("board.sch"));
				const done = seen.some((event) => event.kind === "done");
				const progressNote = [
					`progress: ${polls} polls, saw running: ${sawRunning}, ${seen.length} events, a tool naming board.sch: ${namesBoard}, done: ${done}`,
					...seen.map((event) => `  ${eventLine(event)}`),
					"polls (first ones, and those with events):",
					...answers.slice(0, 40).map((entry) => `  ${entry}`),
				].join("\n");
				// In full here: a step's note is cut to 800 characters.
				console.log(`      ${hide(progressNote).replace(/\n/g, "\n      ")}`);


				const onHost = readFileSync(hostBoard, "utf8");
				const exact = onHost === original.replace(R1_BEFORE, R1_AFTER);
				const history = await harness.getHistory(REPO);
				const current = history.steps.find((entry) => entry.current);
				const ok = result.status === "done"
					&& namesBoard && done
					&& exact
					&& result.changedFiles.length === 1 && result.changedFiles[0] === "board.sch"
					&& result.changed === true
					&& current?.kind === "change" && current.label === "R1 to 470";
				return {
					ok,
					note: [
						`${Math.round((Date.now() - started) / 1000)} s; status: ${result.status}; cost: $${result.cost}; tokens: ${result.tokens}`,
						`file on this Mac is the original with only R1 changed: ${exact}${exact ? "" : ` (R1 at 470: ${onHost.includes(R1_AFTER)})`}`,
						`changed files: ${JSON.stringify(result.changedFiles)}; changed: ${result.changed}; protected put back: ${JSON.stringify(result.revertedFiles)}`,
						`history: ${history.steps.map((entry) => `${entry.kind}:${entry.label}${entry.current ? "*" : ""}`).join(" | ")}`,
						`reply: ${result.summary.slice(0, 300)}`,
						progressNote.split("\n")[0],
					].join("\n"),
				};
			});


			await step("5b. one agent run (paid): the agent's `git status` runs, and a command outside the four is refused", async () => {
				const result = await harness.runAgent({
					repoName: REPO,
					chatId: `${CHAT}-shell`,
					prompt: [
						"Use your Bash tool for exactly two commands, one at a time, and change no file.",
						"First run exactly: git status",
						"Then run exactly: touch made-by-agent.txt",
						"Then tell me, for each, whether it ran or was refused.",
					].join("\n"),
					history: { label: "Shell check" },
				});
				const progress = await harness.getRunProgress(REPO, { chatId: `${CHAT}-shell` });
				const bash = progress.events.filter((event) => event.kind === "tool-result" && event.tool === "Bash");
				const statusRan = bash.some((event) => event.kind === "tool-result" && event.ok && /^git status/.test(event.target ?? ""));
				const touchRefused = bash.some((event) => event.kind === "tool-result" && !event.ok && event.refused === true && /touch/.test(event.target ?? ""));
				const left = await inAgent("ls made-by-agent.txt 2>/dev/null; echo done");
				const ok = result.status === "done" && statusRan && touchRefused && left.out === "done";
				return {
					ok,
					note: [
						`status: ${result.status}; cost: $${result.cost}; changed: ${JSON.stringify(result.changedFiles)}`,
						...progress.events.map((event) => `  ${eventLine(event)}`),
						`git status ran: ${statusRan}; touch refused: ${touchRefused}; left behind: ${left.out}`,
						`reply: ${result.summary.slice(0, 300)}`,
					].join("\n"),
				};
			});


		} else {
			console.log("SKIP  5. one agent run: R1 to 470 (add --model-call)");
			console.log("SKIP  5b. the agent's git status runs, a disallowed command is refused (add --model-call)");
		}


		// No model needed: an edit made from outside, then Discard and Undo.
		await step("6. Discard puts the folder back to its first commit, as an undo step", async () => {
			const box = await devSandboxes().running(REPO);
			if (!box) {
				return { ok: false, note: "not running" };
			}
			await box.writeFiles([{ path: `${APP_DIR}/notes.txt`, content: "a new file\n" }]);
			const edited = readFileSync(hostBoard, "utf8").replace('value="RED"', 'value="GREEN"');
			writeFileSync(hostBoard, edited);
			const changes = await harness.getChanges(REPO);
			await harness.discard(REPO);
			const after = await harness.getChanges(REPO);
			const history = await harness.getHistory(REPO);
			const ok = changes.files.includes("board.sch") && changes.files.includes("notes.txt")
				&& after.files.length === 0
				&& readFileSync(hostBoard, "utf8") === original
				&& !existsSync(path.join(appFolder, "notes.txt"))
				&& history.canUndo && history.undoLabel === "Discard changes";
			return { ok, note: `before: ${JSON.stringify(changes.files)}; after: ${JSON.stringify(after.files)}; history: ${history.steps.map((entry) => `${entry.kind}:${entry.label}${entry.current ? "*" : ""}`).join(" | ")}` };
		});


		await step("7. Undo brings the discarded changes back", async () => {
			await harness.stepHistory(REPO, "undo");
			const after = await harness.getChanges(REPO);
			const board = readFileSync(hostBoard, "utf8");
			const ok = after.files.includes("board.sch") && after.files.includes("notes.txt") && board.includes('value="GREEN"');
			return { ok, note: `changed: ${JSON.stringify(after.files)}` };
		});


		// ==== Saved versions (no model needed) ====
		const versionsNote = (page: Awaited<ReturnType<typeof harness.listVersions>>) =>
			page.versions.map((version) => `${version.sha.slice(0, 7)} ${version.current ? "*" : " "} ${version.title} [${version.files.join(", ")}${version.moreFiles ? ` +${version.moreFiles}` : ""}]`).join("\n");
		const head = async () => (await inAgent("git rev-parse main")).out;
		let firstSaved = "";
		let firstSavedBoard = "";
		let secondSaved = "";


		await step("8. edit from outside, then Publish saves a version: two versions, nothing changed", async () => {
			firstSavedBoard = readFileSync(hostBoard, "utf8").replace('value="GREEN"', 'value="BLUE"');
			writeFileSync(hostBoard, firstSavedBoard);
			const result = await harness.publish(REPO, "LED to blue");
			const page = await harness.listVersions(REPO);
			const changes = await harness.getChanges(REPO);
			const history = await harness.getHistory(REPO);
			const { out } = await inAgent("echo lock=$([ -d /vercel/sandbox/.harness/run.lock ] && echo held || echo free); echo remotes=[$(git remote)]; echo status=[$(git status --porcelain=v1 -uall | tr '\\n' ' ')]");
			firstSaved = page.versions[0]?.sha ?? "";
			const current = history.steps.find((entry) => entry.current);
			const ok = result.published === true
				&& page.versions.length === 2 && page.next === null
				&& page.versions[0].current && page.versions[0].title === "LED to blue"
				&& page.versions[0].files.includes("board.sch") && page.versions[0].files.includes("notes.txt")
				&& page.versions[1].title === "The project's files when it was first opened"
				&& firstSaved === await head()
				&& changes.files.length === 0
				&& current?.published === true
				&& out.includes("lock=free") && out.includes("remotes=[]") && out.includes("status=[]");
			return { ok, note: `${JSON.stringify(result)}\n${versionsNote(page)}\nchanged: ${JSON.stringify(changes.files)}; ${out.replace(/\n/g, "; ")}\nhistory: ${history.steps.map((entry) => `${entry.kind}:${entry.label}${entry.current ? "*" : ""}${entry.published ? "(saved)" : ""}`).join(" | ")}` };
		});


		await step("9. edit again, save again: three versions", async () => {
			writeFileSync(hostBoard, firstSavedBoard.replace('value="BLUE"', 'value="WHITE"'));
			const result = await harness.publish(REPO, "");
			const page = await harness.listVersions(REPO);
			secondSaved = page.versions[0]?.sha ?? "";
			const ok = result.published === true
				&& page.versions.length === 3
				&& page.versions[0].title === "Saved version"
				&& JSON.stringify(page.versions[0].files) === JSON.stringify(["board.sch"])
				&& page.versions[1].sha === firstSaved
				&& (await harness.getChanges(REPO)).files.length === 0;
			return { ok, note: `${JSON.stringify(result)}\n${versionsNote(page)}` };
		});


		await step("10. read the first saved version: its files and board.sch's old text; the working copy untouched", async () => {
			const files = await harness.readVersionFiles(REPO, firstSaved);
			const board = await harness.readVersionFile(REPO, firstSaved, "board.sch");
			const refusals: string[] = [];
			for (const [sha, file] of [[firstSaved, "../etc/passwd"], [firstSaved, ".git/config"], [firstSaved, "missing.sch"], ["0".repeat(40), "board.sch"], ["main", "board.sch"]]) {
				try {
					await harness.readVersionFile(REPO, sha, file);
					refusals.push(`${file}: NOT refused`);
				} catch (error) {
					refusals.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
			const ok = JSON.stringify(files.files) === JSON.stringify(["board.sch", "notes.txt"]) && !files.truncated
				&& board.text === firstSavedBoard
				&& readFileSync(hostBoard, "utf8").includes('value="WHITE"')
				&& (await harness.getChanges(REPO)).files.length === 0
				&& refusals.every((line) => !line.includes("NOT refused"));
			return { ok, note: `files: ${JSON.stringify(files)}\nold text is the first save's: ${board.text === firstSavedBoard}\n${refusals.join("\n")}` };
		});


		await step("11. go back to the first saved version: working copy equals it, every version kept, one undo step", async () => {
			const before = await head();
			const result = await harness.loadSiteVersion(REPO, firstSaved, "Europe/London");
			const page = await harness.listVersions(REPO);
			const changes = await harness.getChanges(REPO);
			const history = await harness.getHistory(REPO);
			const { out } = await inAgent(`T=/vercel/sandbox/.harness/trial.index; GIT_INDEX_FILE=$T git add -A; echo same=$([ "$(GIT_INDEX_FILE=$T git write-tree)" = "$(git rev-parse ${firstSaved}^{tree})" ] && echo yes || echo no); rm -f $T`);
			const ok = result.loaded === true && result.files === 1
				&& readFileSync(hostBoard, "utf8") === firstSavedBoard
				&& out.includes("same=yes")
				&& await head() === before && before === secondSaved
				&& page.versions.length === 3
				&& JSON.stringify(changes.files) === JSON.stringify(["board.sch"])
				&& history.undoLabel === "Go back to version: LED to blue";
			return { ok, note: `${JSON.stringify(result)}; ${out}; changed: ${JSON.stringify(changes.files)}\n${versionsNote(page)}\nundo: ${history.undoLabel}` };
		});


		await step("12. save that as a new version: four versions, main's tree equals the first save's", async () => {
			const result = await harness.publish(REPO, "Back to blue");
			const page = await harness.listVersions(REPO);
			const { out } = await inAgent(`echo same=$([ "$(git rev-parse main^{tree})" = "$(git rev-parse ${firstSaved}^{tree})" ] && echo yes || echo no); echo commits=$(git rev-list --count main)`);
			const ok = result.published === true
				&& page.versions.length === 4 && page.versions[0].title === "Back to blue"
				&& page.versions.slice(1).map((version) => version.sha).join() === [secondSaved, firstSaved].join() + "," + page.versions[3].sha
				&& out.includes("same=yes") && out.includes("commits=4")
				&& (await harness.getChanges(REPO)).files.length === 0;
			return { ok, note: `${JSON.stringify(result)}; ${out.replace(/\n/g, "; ")}\n${versionsNote(page)}` };
		});


		await step("13. Undo still steps back past the save, as an unsaved change", async () => {
			await harness.stepHistory(REPO, "undo");
			const changes = await harness.getChanges(REPO);
			const ok = readFileSync(hostBoard, "utf8").includes('value="WHITE"') && JSON.stringify(changes.files) === JSON.stringify(["board.sch"]);
			return { ok, note: `changed: ${JSON.stringify(changes.files)}` };
		});


		await step("15. a saved file just under the largest a version can be read at (4 MiB) reads back whole; one just over is refused plainly", async () => {
			const line = "<wire x1=\"0\" y1=\"0\" x2=\"2.54\" y2=\"0\" width=\"0.1524\" layer=\"91\"/>\n";
			const fill = (bytes: number) => `${line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes - 1)}\n`;
			const under = fill(FILES_VERSION_MAX_FILE_BYTES - 1);
			const over = fill(FILES_VERSION_MAX_FILE_BYTES + 1);
			writeFileSync(path.join(appFolder, "big-under.brd"), under);
			const first = await harness.publish(REPO, "A large board");
			const underId = (await harness.listVersions(REPO)).versions[0]?.sha ?? "";
			const read = await harness.readVersionFile(REPO, underId, "big-under.brd");
			writeFileSync(path.join(appFolder, "big-over.brd"), over);
			const second = await harness.publish(REPO, "A board too large to read back");
			const overId = (await harness.listVersions(REPO)).versions[0]?.sha ?? "";
			let refusal = "";
			try {
				await harness.readVersionFile(REPO, overId, "big-over.brd");
				refusal = "NOT refused";
			} catch (error) {
				refusal = error instanceof Error ? error.message : String(error);
			}
			const ok = first.published === true && second.published === true
				&& read.text === under
				&& refusal === "That file is larger than 4 MB, so it can't be read here.";
			return { ok, note: `under: ${under.length} bytes, read back ${read.text.length} bytes, identical: ${read.text === under}\nover: ${over.length} bytes -> ${refusal}` };
		});


	} finally {


		if (KEEP) {
			console.log(`\nKept. To look around: docker exec -it ${NAME} bash`);
		} else {
			await step("13b. run progress with the sandbox stopped: a plain answer, and it stays stopped", async () => {
				await harness.stopDevEnvironment(REPO);
				const before = await devSandboxes().running(REPO);
				const answer = await harness.getRunProgress(REPO, { chatId: CHAT, after: 42 });
				const after = await devSandboxes().running(REPO);
				const ok = !before && !after
					&& answer.available === false && answer.running === false && answer.events.length === 0 && answer.next === 42
					&& answer.reason === "The dev environment is not running.";
				return { ok, note: `${JSON.stringify(answer)}; running before: ${Boolean(before)}, after: ${Boolean(after)}` };
			});
			await step("14. remove everything the trial made", async () => {
				const { existed } = await devSandboxes().remove(REPO);
				const left = await containersNamed(docker);
				return { ok: existed && left.length === 0 && !existsSync(folder), note: left.length > 0 ? `left: ${left.join(", ")}` : "containers, network, volumes and folder removed" };
			});
		}


	}


	await standIn.close();
	const failed = results.filter((result) => !result.ok);
	console.log(`\n${results.length - failed.length} passed, ${failed.length} failed${MODEL_CALL ? "" : " (the agent run was skipped)"}`);
	process.exit(failed.length > 0 ? 1 : 0);


}


main().catch((error) => {
	console.log("The trial stopped:", hide(error instanceof Error ? error.stack ?? error.message : String(error)));
	process.exit(1);
});
