// @/scripts/docker-sandboxes-trial/trial.ts
//
// A by-hand trial of the Docker Sandboxes provider
// (services/harness/providers/docker-sandboxes/) against a real Docker `sbx`.
// It has two jobs: show that the model key is not inside the sandbox, and
// settle every "UNCONFIRMED:" comment in that provider and in Claude Code's
// steps (steps/claude-code-args.ts, steps/claude-code.ts). It drives the real
// pieces (the sbx.ts builders, run.ts's runner, identify.ts, settings.ts,
// network.ts and core.ts's makeDockerSandboxes), never copies of them.
//
// What it touches: ONE sandbox, named from the project "sbx-trial"
// (dev-sbx-trial), and ONE folder, <DOCKER_SANDBOX_WORKSPACES>/dev-sbx-trial.
// It refuses to start if either exists already. It never runs `sbx policy
// init`, `sbx policy reset`, `sbx secret …` or anything else machine-wide: it
// only reads the machine's policy. It removes its sandbox and its folder at
// the end, on a failure and on Ctrl-C, unless --keep is given.
//
// The model key: this script never reads, prints or takes one. It removes
// every ANTHROPIC_* variable from its own environment before it runs
// anything (by name; the values are never looked at), so sbx cannot pick a
// key up from the environment instead of the one stored with
// `sbx secret set anthropic`. Everything printed goes through redactKeys.
//
// From the repository's root, once Docker's sbx is installed and the two
// one-time steps are done (README.md next to this file):
//
//   DOCKER_SANDBOX_WORKSPACES=/Users/you/harness-workspaces SBX_PATH=/full/path/to/sbx \
//     node --import tsx scripts/docker-sandboxes-trial/trial.ts [--model-call] [--keep] [--only 4,7,network]
//
// Not part of the app. Results are printed and saved to results.json here.

import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { APP_DIR, claudeCodeModel, PREVIEW_PORT, TOOLS_DIR } from "@/services/harness/config";
import { hostPortsFor, judgeMachinePolicy, listedAsRunning, makeDockerSandboxes, unusableSbxMessage } from "@/services/harness/providers/docker-sandboxes/core";
import { identifySbx, isUsableSbx, type SbxIdentity } from "@/services/harness/providers/docker-sandboxes/identify";
import { ANTHROPIC_DOMAIN, ANTHROPIC_KEY_PLACEHOLDER, compilerUrlFromSandbox, sandboxAllowedHosts } from "@/services/harness/providers/docker-sandboxes/network";
import { makeSbxRunner, type SbxRunner, type SbxStarted } from "@/services/harness/providers/docker-sandboxes/run";
import {
	createArgs,
	execArgs,
	findSandbox,
	listArgs,
	parseListJson,
	policyAllowHostArgs,
	policyListDefaultAllowsArgs,
	removeArgs,
	type SbxListedSandbox,
	sandboxNameFor,
	stopArgs,
} from "@/services/harness/providers/docker-sandboxes/sbx";
import { type DockerSandboxSettings, readDockerSandboxSettings } from "@/services/harness/providers/docker-sandboxes/settings";
import type { DevSandbox, DevSandboxProvider } from "@/services/harness/providers/types";
import { claudeCodeArgs, claudeCodeNeedsLogin, claudeCodeToolRules, parseClaudeCodeStream, type ClaudeCodeResult } from "@/services/harness/steps/claude-code-args";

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
	redactKeys,
	STEPS,
	type StepInfo,
	type StepResult,
	type TrialFlags,
	type Verdict,
} from "./lib";






// ============================================
// The one sandbox this trial uses
// ============================================
const PROJECT = "sbx-trial";
const NAME = sandboxNameFor(PROJECT);
const SBX_QUICK_MS = 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));




// ============================================
// Printing: everything through redactKeys
// ============================================
function out(...parts: unknown[]) {
	console.log(redactKeys(parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ")));
}

function note(...parts: unknown[]) {
	out("   ", ...parts);
}

function lines(label: string, text: string, count = 5) {
	const shown = firstLines(text, count);
	if (shown.length === 0) {
		note(`${label}: (nothing)`);
		return;
	}
	note(`${label}:`);
	for (const line of shown) {
		note(`  | ${line}`);
	}
}






////////////////////////////////////////////////////////////////////////////
// What the steps share
////////////////////////////////////////////////////////////////////////////


type Outcome = {
	verdict: Verdict;
	sentence: string;
	// Nothing after this can run (not Docker's sbx, or no sandbox).
	fatal?: boolean;
};

type Ctx = {
	flags: TrialFlags;
	settings: DockerSandboxSettings;
	runner: SbxRunner;
	provider: DevSandboxProvider;
	workspace: string;
	appFolder: string;
	// Set by step 4 (and replaced by every open).
	sandbox: DevSandbox | null;
	// Whether this run made the sandbox / the folder (so cleanup removes them).
	madeSandbox: boolean;
	madeWorkspace: boolean;
	removed: boolean;
	// Long-lived things this run started, ended at cleanup.
	children: Set<SbxStarted>;
	servers: Set<http.Server>;
	// Shared between steps 12 and 13.
	firstClaude?: { sessionId: string; parsed: ClaudeCodeResult; stdout: string };
};


type SbxCall = { exitCode: number; stdout: string; stderr: string; error?: string; ms: number };


// One sbx call through the real runner; a time-out or a failure to start is
// an answer, not a throw.
async function sbxCall(ctx: Ctx, args: string[], timeoutMs = SBX_QUICK_MS): Promise<SbxCall> {
	const started = Date.now();
	try {
		const result = await ctx.runner.run(args, { timeoutMs });
		return { ...result, ms: Date.now() - started };
	} catch (error) {
		return { exitCode: -1, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error), ms: Date.now() - started };
	}
}


// A POSIX sh script inside the sandbox, with its arguments as "$1"…, through
// the real exec builder. Not through the provider, so each call has its own
// time limit.
function inside(ctx: Ctx, script: string, args: string[] = [], timeoutMs = SBX_QUICK_MS) {
	return sbxCall(ctx, execArgs({ name: NAME, command: "sh", args: ["-c", script, "trial", ...args] }), timeoutMs);
}


async function listEntry(ctx: Ctx): Promise<{ entry?: SbxListedSandbox; error?: string }> {
	const result = await sbxCall(ctx, listArgs());
	if (result.exitCode !== 0) {
		return { error: `sbx ls failed (exit ${result.exitCode}): ${firstLines(result.error || result.stderr || result.stdout, 1)[0] ?? ""}` };
	}
	try {
		return { entry: findSandbox(parseListJson(result.stdout), NAME) };
	} catch (error) {
		return { error: `sbx ls --json could not be read: ${String(error)}` };
	}
}


// Running, stopped, or null (cannot tell), and how that was read: core.ts's
// own reading first, then any field that looks like a state.
function runningOf(entry: SbxListedSandbox | undefined): { running: boolean | null; how: string } {
	if (!entry) {
		return { running: false, how: "not listed" };
	}
	if (listedAsRunning(entry)) {
		return { running: true, how: "core.ts listedAsRunning" };
	}
	const guess = guessRunningField(entry.raw);
	if (guess.running === null) {
		return { running: null, how: "no field reads as a state" };
	}
	return { running: guess.running, how: `field "${guess.key}" = ${JSON.stringify(guess.value)}` };
}


async function hostFetch(url: string, timeoutMs = 5000): Promise<{ status: number; body: string } | { error: string }> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
		return { status: response.status, body: (await response.text()).slice(0, 200) };
	} catch (error) {
		const cause = (error as { cause?: { code?: string } }).cause?.code;
		return { error: cause ?? String((error as Error).message).slice(0, 120) };
	}
}


// A tiny HTTP server on this machine's loopback; null when the port is taken.
function serveOnHost(ctx: Ctx, port: number, body: string): Promise<http.Server | null> {
	return new Promise((resolve) => {
		const server = http.createServer((_req, res) => res.end(body));
		server.once("error", () => resolve(null));
		server.listen(port, "127.0.0.1", () => {
			ctx.servers.add(server);
			resolve(server);
		});
	});
}


function closeServer(ctx: Ctx, server: http.Server | null) {
	if (server) {
		ctx.servers.delete(server);
		server.close();
		server.closeAllConnections?.();
	}
}






////////////////////////////////////////////////////////////////////////////
// Scripts run inside the sandbox (plain sh; arguments as "$1"…, never pasted in)
////////////////////////////////////////////////////////////////////////////


// "$1": the placeholder. Prints, for each name, only whether it is set, its
// LENGTH, whether it equals the placeholder and whether it is key-shaped.
const ENV_CHECK_SCRIPT = [
	`p="$1"; pat="$2"`,
	`for n in ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN; do`,
	`  v=$(printenv "$n"); s=$?`,
	`  if [ "$s" -ne 0 ]; then echo "env name=$n set=no"; continue; fi`,
	`  len=$(printf %s "$v" | wc -c | tr -d ' ')`,
	`  if [ "$v" = "$p" ]; then eq=yes; else eq=no; fi`,
	`  shaped=$(printf %s "$v" | grep -cE "$pat")`,
	`  echo "env name=$n set=yes length=$len placeholder=$eq key_shaped=$shaped"`,
	`done`,
	`for n in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy NO_PROXY; do`,
	`  if printenv "$n" >/dev/null; then echo "proxyenv name=$n set=yes"; fi`,
	`done`,
	`echo "envtotal key_shaped=$(env | grep -cE "$pat")"`,
].join("\n");


// "$1": the key pattern; the rest: folders. Prints only counts and paths
// (lib.ts parseScan reads it), never what matched.
const SCAN_SCRIPT = [
	`pat="$1"; shift`,
	`SUDO=""`,
	`if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then SUDO="sudo -n"; echo "sudo=yes"; else echo "sudo=no"; fi`,
	`if $SUDO cat /proc/1/environ >/dev/null 2>&1; then echo "proc1 readable=yes"; else echo "proc1 readable=no"; fi`,
	`r=0; u=0`,
	`for d in /proc/[0-9]*; do`,
	`  pid=\${d#/proc/}`,
	`  if $SUDO cat "$d/environ" >/dev/null 2>&1; then`,
	`    r=$((r+1))`,
	`    c=$($SUDO cat "$d/environ" 2>/dev/null | tr '\\000' '\\n' | grep -cE "$pat")`,
	`    if [ "\${c:-0}" -gt 0 ]; then echo "prochit $pid $(cat "$d/comm" 2>/dev/null | tr -d ' ') $c"; fi`,
	`  else u=$((u+1)); fi`,
	`done`,
	`echo "procs readable=$r unreadable=$u"`,
	`e=$(mktemp)`,
	`for dir in "$@"; do`,
	`  if [ ! -e "$dir" ]; then echo "dir $dir missing"; continue; fi`,
	`  $SUDO grep -rcaE -D skip "$pat" "$dir" 2>"$e" | grep -v ':0$' | sed 's/^/hit /'`,
	`  echo "dir $dir scanned errors=$(wc -l < "$e" | tr -d ' ')"`,
	`done`,
	`rm -f "$e"`,
].join("\n");


// "$1": url, "$2": seconds, "$3": node fallback. Three lines (lib.ts parseProbe).
const PROBE_SCRIPT = [
	`url="$1"; max="$2"`,
	`if command -v curl >/dev/null 2>&1; then`,
	`  b=$(mktemp)`,
	`  r=$(curl -sS -o "$b" -w '%{http_code} %{time_total}' --max-time "$max" "$url" 2>"$b.err"); c=$?`,
	`  echo "via=curl exit=$c result=\${r:-000 0}"`,
	`  echo "body=$(head -c 160 "$b" | tr '\\n\\r' '  ')"`,
	`  echo "err=$(head -c 200 "$b.err" | tr '\\n\\r' '  ')"`,
	`  rm -f "$b" "$b.err"`,
	`else`,
	`  node -e "$3" "$url" "$max"`,
	`fi`,
].join("\n");

const PROBE_NODE = `const [u,m]=process.argv.slice(1);const t=Date.now();const s=()=>((Date.now()-t)/1000).toFixed(3);fetch(u,{signal:AbortSignal.timeout(Number(m)*1000)}).then(async r=>{const b=(await r.text()).slice(0,160).replace(/[\\r\\n]/g," ");console.log("via=node exit=0 result="+r.status+" "+s());console.log("body="+b);console.log("err=")}).catch(e=>{console.log("via=node exit=1 result=000 "+s());console.log("body=");console.log("err="+String((e&&e.cause)||e).slice(0,200))})`;


// Runs `claude "$@"` the way steps/claude-code.ts does (stdin closed, GNU
// timeout when there is one) and, while it runs, looks at the environment of
// the claude process itself: only counts, never values, on stderr.
// "$1": the placeholder, "$2": the key pattern.
const CLAUDE_SCRIPT = [
	`p="$1"; pat="$2"; shift 2`,
	`o=$(mktemp); er=$(mktemp)`,
	`T=""; if command -v timeout >/dev/null 2>&1; then T="timeout -k 10 150"; fi`,
	`$T claude "$@" < /dev/null > "$o" 2> "$er" &`,
	`w=$!`,
	`target=""; i=0`,
	`while [ $i -lt 40 ]; do`,
	`  if [ -z "$T" ]; then target=$w; else`,
	`    for s in /proc/[0-9]*/stat; do`,
	`      pp=$(awk '{print $4}' "$s" 2>/dev/null)`,
	`      if [ "$pp" = "$w" ]; then target=\${s#/proc/}; target=\${target%/stat}; break; fi`,
	`    done`,
	`  fi`,
	`  [ -n "$target" ] && break`,
	`  kill -0 "$w" 2>/dev/null || break`,
	`  sleep 0.25; i=$((i+1))`,
	`done`,
	`if [ -n "$target" ] && cat "/proc/$target/environ" >/dev/null 2>&1; then`,
	`  f=$(mktemp); tr '\\000' '\\n' < "/proc/$target/environ" > "$f"`,
	`  echo "trial-claude-env pid=$target comm=$(cat /proc/$target/comm 2>/dev/null | tr -d ' ') key_shaped=$(grep -cE "$pat" "$f") api_key_set=$(grep -c '^ANTHROPIC_API_KEY=' "$f") api_key_placeholder=$(grep -cFx "ANTHROPIC_API_KEY=$p" "$f") auth_token_set=$(grep -c '^ANTHROPIC_AUTH_TOKEN=' "$f")" >&2`,
	`  rm -f "$f"`,
	`else echo "trial-claude-env none" >&2; fi`,
	`wait "$w"; code=$?`,
	`cat "$o"; cat "$er" >&2; rm -f "$o" "$er"`,
	`exit "$code"`,
].join("\n");


// "$1": the exact command line to look for ("sleep 3001"). Prints matching pids.
const FIND_PROC_SCRIPT = [
	`for d in /proc/[0-9]*; do`,
	`  if tr '\\000' ' ' < "$d/cmdline" 2>/dev/null | grep -qx "$1 "; then echo "\${d#/proc/}"; fi`,
	`done`,
].join("\n");






////////////////////////////////////////////////////////////////////////////
// The steps
////////////////////////////////////////////////////////////////////////////


// ============================================
// 1. Docker's sbx, recognised by identify.ts
// ============================================
async function step1(ctx: Ctx): Promise<Outcome> {
	note(`SBX_PATH: ${ctx.settings.sbxPath}`);
	const help = await sbxCall(ctx, ["--help"], 30_000);
	if (help.error) {
		return { verdict: "FAIL", fatal: true, sentence: `${ctx.settings.sbxPath} could not be run: ${help.error}` };
	}
	const helpText = `${help.stdout}\n${help.stderr}`;
	note(`sbx --help: exit ${help.exitCode}`);
	lines("first lines of --help", helpText, 12);


	let identity: SbxIdentity = identifySbx(helpText);
	note(`identifySbx(--help alone): ${JSON.stringify(identity)}`);
	// As core.ts's ensureSbx: nothing more is run against Vercel's tool.
	if (identity.kind === "vercel") {
		return { verdict: "FAIL", fatal: true, sentence: unusableSbxMessage(ctx.settings.sbxPath, identity, helpText) };
	}


	const version = await sbxCall(ctx, ["version"], 30_000);
	const versionText = `${version.stdout}\n${version.stderr}`;
	note(`sbx version: exit ${version.exitCode}${version.error ? ` (${version.error})` : ""}`);
	lines("first lines of version", versionText, 6);
	note(`identifySbx(version alone): ${JSON.stringify(identifySbx(versionText))}`);
	const both = identifySbx(`${versionText}\n${helpText}`);
	note(`identifySbx(version + --help), as ensureSbx reads it: ${JSON.stringify(both)}`);


	if (!isUsableSbx(identity)) {
		identity = both;
	}
	if (!isUsableSbx(identity)) {
		return {
			verdict: "FAIL",
			fatal: true,
			sentence: `${unusableSbxMessage(ctx.settings.sbxPath, identity, helpText)} If this IS Docker's sbx, identify.ts's patterns need fixing from the lines above.`,
		};
	}
	return { verdict: "PASS", sentence: `identify.ts recognises Docker's sbx, version ${(identity as { version?: string }).version}.` };
}


// ============================================
// 2. --no-input before the subcommand
// ============================================
async function step2(ctx: Ctx): Promise<Outcome> {
	const withFlag = await sbxCall(ctx, listArgs());
	note(`sbx ${listArgs().join(" ")}: exit ${withFlag.exitCode}`);
	if (withFlag.exitCode === 0) {
		return { verdict: "PASS", sentence: "`sbx --no-input ls --json` is accepted." };
	}
	lines("its output", withFlag.error || withFlag.stderr || withFlag.stdout);
	const plain = await sbxCall(ctx, ["ls", "--json"]);
	note(`sbx ls --json (no --no-input): exit ${plain.exitCode}`);
	if (plain.exitCode === 0) {
		return { verdict: "FAIL", sentence: "sbx refuses --no-input before the subcommand but runs without it: move it after the subcommand in sbx.ts." };
	}
	return { verdict: "UNSURE", sentence: "sbx ls failed with and without --no-input; see its output." };
}


// ============================================
// 3. The machine's policy (read only)
// ============================================
async function step3(ctx: Ctx): Promise<Outcome> {
	const result = await sbxCall(ctx, policyListDefaultAllowsArgs());
	note(`sbx ${policyListDefaultAllowsArgs().join(" ")}: exit ${result.exitCode}`);
	lines("its output", result.error || result.stdout || result.stderr, 8);
	const verdict = result.exitCode === 0 ? judgeMachinePolicy(result.stdout) : "unknown";
	note(`judgeMachinePolicy: ${verdict}`);


	// Read only: every network rule, unfiltered, so the names "created via"
	// and "decision" really use can be compared with the filter above.
	const all = await sbxCall(ctx, ["--no-input", "policy", "ls", "--json", "--type", "network"]);
	note(`sbx policy ls --json --type network (unfiltered, read only): exit ${all.exitCode}`);
	try {
		const data: unknown = JSON.parse(all.stdout);
		if (Array.isArray(data)) {
			note(`${data.length} rule(s); keys of the first: ${data[0] && typeof data[0] === "object" ? Object.keys(data[0]).join(", ") : "(none)"}`);
			for (const rule of data.slice(0, 4)) {
				note(`  | ${JSON.stringify(rule).slice(0, 220)}`);
			}
		} else {
			note(`not an array; top-level keys: ${data && typeof data === "object" ? Object.keys(data).join(", ") : typeof data}`);
			lines("start of it", all.stdout, 6);
		}
	} catch {
		lines("its output (not JSON)", all.error || all.stdout || all.stderr, 6);
	}


	if (verdict === "deny-all") {
		return { verdict: "PASS", sentence: "No rule the machine's policy itself allows: it reads as deny-all." };
	}
	if (verdict === "not-deny-all") {
		return { verdict: "FAIL", sentence: "The machine's policy allows hosts by default. Run `sbx policy init deny-all` yourself (this trial never changes it), then run again." };
	}
	return { verdict: "UNSURE", sentence: "Could not tell whether the policy is deny-all: compare the filtered and unfiltered lists above." };
}


// ============================================
// 4. Create, then the provider's open
// ============================================
async function step4(ctx: Ctx): Promise<Outcome> {
	await fs.mkdir(ctx.appFolder, { recursive: true });
	ctx.madeWorkspace = true;
	// The same arguments core.ts's open builds for a new sandbox.
	const publish = [...hostPortsFor(NAME)].map(([sandbox, host]) => ({ host, sandbox }));
	const args = createArgs({ name: NAME, workspace: ctx.workspace, publish, extra: [{ host: ctx.appFolder, target: APP_DIR }] });
	note(`sbx ${args.join(" ")}`);
	ctx.madeSandbox = true;
	const created = await sbxCall(ctx, args, 10 * 60_000);
	note(`create: exit ${created.exitCode} in ${Math.round(created.ms / 1000)} s`);
	lines("its output", created.error || `${created.stdout}\n${created.stderr}`, 8);
	if (created.exitCode !== 0) {
		return { verdict: "FAIL", fatal: true, sentence: `create failed (exit ${created.exitCode}); nothing that needs the sandbox can run.` };
	}


	// Straight after create, before anything holds it up.
	const { entry, error } = await listEntry(ctx);
	if (error || !entry) {
		return { verdict: "FAIL", fatal: true, sentence: error ?? "create said yes, but sbx ls does not list the sandbox." };
	}
	const state = runningOf(entry);
	note(`straight after create: ${state.running === null ? "cannot tell" : state.running ? "running" : "stopped"} (${state.how})`);


	// The provider's open on the sandbox that now exists: allow-list, policy
	// check, keep-up.
	try {
		ctx.sandbox = await ctx.provider.open(PROJECT);
	} catch (err) {
		return { verdict: "FAIL", fatal: true, sentence: `create worked but the provider's open failed: ${String((err as Error).message ?? err).slice(0, 200)}` };
	}
	note(`provider open: start=${ctx.sandbox.start}`);
	const createLeaves = state.running === null ? "cannot tell whether create alone leaves it running" : state.running ? "create alone leaves it running" : "create alone leaves it stopped";
	return { verdict: "PASS", sentence: `create with the nested mount and ${publish.length} published ports worked; ${createLeaves}.` };
}


// ============================================
// 5. sbx ls --json
// ============================================
async function step5(ctx: Ctx): Promise<Outcome> {
	const { entry, error } = await listEntry(ctx);
	if (error || !entry) {
		return { verdict: "FAIL", sentence: error ?? "the trial sandbox is not in the list." };
	}
	note(`fields: ${Object.keys(entry.raw).join(", ")}`);
	const raw = JSON.stringify(entry.raw, null, 2);
	note(`its entry (${countKeyShaped(raw)} key-shaped values, hidden if any):`);
	for (const line of redactKeys(raw).split("\n").slice(0, 40)) {
		note(`  | ${line}`);
	}
	const text = await sbxCall(ctx, ["--no-input", "ls"]);
	const textLines = text.stdout.split("\n");
	lines("sbx ls (text), header and this sandbox", [textLines[0] ?? "", ...textLines.filter((l) => l.includes(NAME))].join("\n"));


	if (listedAsRunning(entry)) {
		return { verdict: "PASS", sentence: `core.ts reads it as running (a "status"/"state" field says "running").` };
	}
	const guess = guessRunningField(entry.raw);
	if (guess.running !== null) {
		return { verdict: "FAIL", sentence: `core.ts cannot read it as running; field "${guess.key}" = ${JSON.stringify(guess.value)} looks like the state: teach listedAsRunning that field.` };
	}
	return { verdict: "FAIL", sentence: "No field in the entry reads as running/stopped; core.ts never sees a sandbox it does not hold as running. See the entry above." };
}


// ============================================
// 6. Staying up
// ============================================
async function watch(ctx: Ctx, seconds: number, every: number, label: string) {
	const seen: string[] = [];
	let firstDown: number | null = null;
	let unknown = false;
	const started = Date.now();
	while (Date.now() - started < seconds * 1000) {
		await sleep(every * 1000);
		const { entry } = await listEntry(ctx);
		const state = runningOf(entry);
		const at = Math.round((Date.now() - started) / 1000);
		seen.push(`${at}s:${state.running === null ? "?" : state.running ? "up" : "down"}`);
		if (state.running === null) {
			unknown = true;
		}
		if (state.running === false && firstDown === null) {
			firstDown = at;
		}
	}
	note(`${label}: ${seen.join(" ")}`);
	return { firstDown, unknown };
}


async function step6(ctx: Ctx): Promise<Outcome> {
	if (!ctx.sandbox) {
		return { verdict: "SKIP", sentence: "no sandbox" };
	}
	const held = await watch(ctx, 60, 15, "with the provider's keep-up held, every 15 s");


	// Without it: the provider's stop ends the keep-up, then one plain exec.
	await ctx.sandbox.stop();
	const afterStop = runningOf((await listEntry(ctx)).entry);
	note(`after the provider's stop: ${afterStop.running === null ? "cannot tell" : afterStop.running ? "running" : "stopped"}`);
	const once = await inside(ctx, "echo started");
	note(`one \`sbx exec … true\` on the stopped sandbox: exit ${once.exitCode} (${once.exitCode === 0 ? "exec starts a stopped sandbox" : "exec does not start it"})`);
	const without = await watch(ctx, 60, 10, "after that exec ended, nothing attached, every 10 s");


	ctx.sandbox = await ctx.provider.open(PROJECT);
	note(`provider open again: start=${ctx.sandbox.start}`);


	if (held.unknown || without.unknown) {
		return { verdict: "UNSURE", sentence: "sbx ls gives no field read as running (step 5), so staying up cannot be read." };
	}
	if (held.firstDown !== null) {
		return { verdict: "FAIL", sentence: `With the keep-up exec held it still stopped after ~${held.firstDown} s: try \`sbx run -d\` instead (core.ts keepUp).` };
	}
	const need = without.firstDown !== null ? `without it, it stopped within ~${without.firstDown} s, so the keep-up is needed` : "without it, it also stayed up 60 s, so the keep-up may not be needed";
	return { verdict: "PASS", sentence: `Held by the keep-up it stayed up 60 s; ${need}.` };
}


// ============================================
// 7. Mounts
// ============================================
async function step7(ctx: Ctx): Promise<Outcome> {
	if (!ctx.sandbox) {
		return { verdict: "SKIP", sentence: "no sandbox" };
	}
	const t = () => randomUUID();
	const tok = { ws: t(), app: t(), insideWs: t(), insideApp: t(), provApp: t(), provOut: t() };
	await fs.writeFile(path.join(ctx.workspace, "trial-host.txt"), tok.ws);
	await fs.writeFile(path.join(ctx.appFolder, "trial-app.txt"), tok.app);


	const script = [
		`ws="$1"; app="$2"`,
		`if [ -d "$ws" ]; then echo "ws_dir=yes"; else echo "ws_dir=no"; fi`,
		`echo "ws_file=$(cat "$ws/trial-host.txt" 2>/dev/null)"`,
		`echo "app_file=$(cat "$app/trial-app.txt" 2>/dev/null)"`,
		`echo "ws_app_file=$(cat "$ws/app/trial-app.txt" 2>/dev/null)"`,
		`if printf %s "$3" > "$ws/trial-inside.txt"; then echo ws_write=ok; else echo ws_write=failed; fi`,
		`if printf %s "$4" > "$app/trial-inside-app.txt"; then echo app_write=ok; else echo app_write=failed; fi`,
		`awk -v a="$ws" -v b="$app" '$2==a||$2==b{print "mount", $1, $2, $3, $4}' /proc/mounts 2>/dev/null`,
	].join("\n");
	const result = await inside(ctx, script, [ctx.workspace, APP_DIR, tok.insideWs, tok.insideApp]);
	note(`inside: exit ${result.exitCode}`);
	const kv: Record<string, string> = {};
	for (const line of result.stdout.split("\n")) {
		if (line.startsWith("mount ")) {
			note(`  | ${line}`);
		} else if (line.includes("=")) {
			kv[line.slice(0, line.indexOf("="))] = line.slice(line.indexOf("=") + 1).trim();
		}
	}
	if (result.exitCode !== 0) {
		lines("stderr", result.error || result.stderr);
	}


	const checks: [string, boolean][] = [
		[`the workspace exists inside at ${ctx.workspace}`, kv.ws_dir === "yes"],
		["a file written on the host in the workspace is read inside", kv.ws_file === tok.ws],
		[`a file written on the host in workspace/app is read inside at APP_DIR (${APP_DIR})`, kv.app_file === tok.app],
		["…and at workspace/app inside too", kv.ws_app_file === tok.app],
		["a file written inside the workspace is read on the host", (await fs.readFile(path.join(ctx.workspace, "trial-inside.txt"), "utf8").catch(() => "")) === tok.insideWs],
		["a file written inside at APP_DIR is read on the host", (await fs.readFile(path.join(ctx.appFolder, "trial-inside-app.txt"), "utf8").catch(() => "")) === tok.insideApp],
	];


	// The provider's own writeFiles: one under APP_DIR (written on the host),
	// one outside the workspace (written by base64 commands inside).
	const outsidePath = `${TOOLS_DIR}/trial/write.txt`;
	let providerWrite = "";
	try {
		await ctx.sandbox.writeFiles([{ path: `${APP_DIR}/trial-provider.txt`, content: tok.provApp }, { path: outsidePath, content: tok.provOut }]);
	} catch (error) {
		providerWrite = String((error as Error).message ?? error).slice(0, 200);
	}
	const readBack = await inside(ctx, `cat "$1" 2>/dev/null; rm -rf "$(dirname "$1")"`, [outsidePath]);
	checks.push(
		["provider writeFiles under APP_DIR lands in the host's app folder", (await fs.readFile(path.join(ctx.appFolder, "trial-provider.txt"), "utf8").catch(() => "")) === tok.provApp],
		[`provider writeFiles outside the workspace (${outsidePath}, through base64 -d and mv) is read inside`, readBack.stdout.trim() === tok.provOut],
	);
	if (providerWrite) {
		note(`provider writeFiles threw: ${providerWrite}`);
	}


	for (const [what, ok] of checks) {
		note(`${ok ? "ok  " : "NO  "} ${what}`);
	}
	const failed = checks.filter(([, ok]) => !ok);
	if (failed.length === 0) {
		return { verdict: "PASS", sentence: "The workspace is at the same path inside, the nested app folder at APP_DIR, and files go both ways." };
	}
	return { verdict: "FAIL", sentence: `${failed.length} of ${checks.length} mount checks failed: ${failed[0][0]}.` };
}


// ============================================
// 8. Programs inside
// ============================================
async function step8(ctx: Ctx): Promise<Outcome> {
	const required = ["bash", "sh", "base64", "mv", "timeout", "git", "node", "claude"];
	const extra = ["curl", "python3", "pgrep", "awk", "sudo"];
	const script = [
		`for c in "$@"; do p=$(command -v "$c" 2>/dev/null) && echo "have $c $p" || echo "missing $c"; done`,
		`echo "info timeout: $(timeout --version 2>&1 | head -1)"`,
		`echo "info base64_d: $(printf aGk= | base64 -d 2>&1)"`,
		`echo "info claude: $(claude --version 2>&1 | head -1)"`,
		`echo "info node: $(node --version 2>&1)"`,
		`echo "info git: $(git --version 2>&1)"`,
		`echo "info os: $(grep PRETTY_NAME /etc/os-release 2>/dev/null | cut -d= -f2)"`,
		`echo "info user: $(id -un 2>/dev/null) uid=$(id -u) home=$HOME arch=$(uname -m)"`,
	].join("\n");
	const result = await inside(ctx, script, [...required, ...extra]);
	const have = new Set<string>();
	for (const line of result.stdout.split("\n")) {
		if (line.startsWith("have ")) {
			have.add(line.split(" ")[1]);
		}
		if (line.trim()) {
			note(line);
		}
	}
	if (result.exitCode !== 0) {
		lines("stderr", result.error || result.stderr);
	}
	const missing = required.filter((c) => !have.has(c));
	if (missing.length > 0) {
		return { verdict: "FAIL", sentence: `Missing inside: ${missing.join(", ")}.` };
	}
	if (!/GNU coreutils/i.test(result.stdout)) {
		return { verdict: "UNSURE", sentence: "Everything is there, but `timeout` is not GNU coreutils' (see the line above): check -k and its process group." };
	}
	return { verdict: "PASS", sentence: `All of ${required.join(", ")} are there; timeout is GNU's.` };
}


// ============================================
// 9. Network
// ============================================
async function probe(ctx: Ctx, url: string, maxSeconds = 20) {
	const result = await inside(ctx, PROBE_SCRIPT, [url, String(maxSeconds), PROBE_NODE], (maxSeconds + 30) * 1000);
	const parsed = parseProbe(result.stdout);
	if (!parsed) {
		note(`${url}: no answer from the probe (exit ${result.exitCode}) ${firstLines(result.error || result.stderr, 1)[0] ?? ""}`);
		return null;
	}
	note(`${url}: via ${parsed.via}, exit ${parsed.exit}, HTTP ${parsed.httpCode || "none"}, ${parsed.seconds.toFixed(1)} s${parsed.body ? `, body "${parsed.body.slice(0, 80)}"` : ""}${parsed.err ? `, error "${parsed.err.slice(0, 100)}"` : ""}`);
	return parsed;
}


async function step9(ctx: Ctx): Promise<Outcome> {
	const found: { verdict: Verdict; what: string }[] = [];
	const proxyEnv = await inside(ctx, `for n in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy; do printenv "$n" >/dev/null && echo "$n is set"; done; true`);
	note(`proxy variables inside: ${proxyEnv.stdout.trim().replace(/\n/g, ", ") || "none set"}`);


	// A host not on the list.
	const denied = await probe(ctx, "https://example.com");
	if (!denied) {
		found.push({ verdict: "UNSURE", what: "example.com could not be tried" });
	} else if (denied.httpCode >= 200 && denied.httpCode < 400) {
		found.push({ verdict: "FAIL", what: `example.com (not on the list) answered ${denied.httpCode}: the network is not deny-by-default for this sandbox` });
	} else if (denied.seconds >= 19) {
		found.push({ verdict: "UNSURE", what: `example.com was refused only by the 20 s cap: a denied request hangs (waiting for an approval?) instead of failing at once` });
	} else {
		found.push({ verdict: "PASS", what: `example.com refused at once (${denied.seconds.toFixed(1)} s${denied.httpCode ? `, HTTP ${denied.httpCode}` : ""})` });
	}


	// The Anthropic API: any HTTP answer is "reachable". No key is sent by
	// this script (the host's proxy may add the stored one; GET / costs nothing).
	const api = await probe(ctx, `https://${ANTHROPIC_DOMAIN}/`);
	if (api && api.httpCode > 0) {
		found.push({ verdict: "PASS", what: `${ANTHROPIC_DOMAIN} reachable (HTTP ${api.httpCode})` });
	} else {
		found.push({ verdict: "FAIL", what: `${ANTHROPIC_DOMAIN} not reachable` });
	}


	// The host port on the list, and one that is not.
	const port = ctx.settings.hostPort;
	const token = `sbx-trial-${randomUUID()}`;
	const mine = await serveOnHost(ctx, port, token);
	note(mine ? `serving a test page on this machine at 127.0.0.1:${port}` : `port ${port} is in use on this machine; trying it as it is`);
	const host = await probe(ctx, `${compilerUrlFromSandbox(port)}/`);
	closeServer(ctx, mine);
	if (!host || host.httpCode === 0) {
		found.push({ verdict: "FAIL", what: `${compilerUrlFromSandbox(port)} not reachable (the localhost:${port} rule scoped with --sandbox does not work)` });
	} else if (mine && !host.body.includes(token)) {
		found.push({ verdict: "UNSURE", what: `${compilerUrlFromSandbox(port)} answered HTTP ${host.httpCode} but not with the test page` });
	} else {
		found.push({ verdict: "PASS", what: `host port ${port} reachable as ${compilerUrlFromSandbox(port)}${mine ? " (test page seen)" : ""}` });
	}


	const otherToken = `sbx-trial-${randomUUID()}`;
	const other = await serveOnHost(ctx, 0, otherToken);
	if (other) {
		const otherPort = (other.address() as AddressInfo).port;
		const tried = await probe(ctx, `${compilerUrlFromSandbox(otherPort)}/`, 10);
		closeServer(ctx, other);
		if (tried?.body.includes(otherToken)) {
			found.push({ verdict: "FAIL", what: `another host port (${otherPort}, not on the list) was reachable too` });
		} else {
			found.push({ verdict: "PASS", what: `another host port (${otherPort}) refused` });
		}
	}


	for (const f of found) {
		note(`${f.verdict.padEnd(6)} ${f.what}`);
	}
	const worst = found.find((f) => f.verdict === "FAIL") ?? found.find((f) => f.verdict === "UNSURE");
	if (worst) {
		return { verdict: worst.verdict, sentence: `${worst.what}.` };
	}
	return { verdict: "PASS", sentence: "Only its two hosts are reachable, and a denied request fails at once." };
}


// ============================================
// 10. The same allow rule again
// ============================================
async function step10(ctx: Ctx): Promise<Outcome> {
	const answers: { host: string; exit: number; text: string }[] = [];
	// The provider's open already allowed each once; twice more each.
	for (const host of sandboxAllowedHosts(ctx.settings.hostPort)) {
		for (let i = 0; i < 2; i++) {
			const result = await sbxCall(ctx, policyAllowHostArgs(NAME, host));
			const text = firstLines(result.error || `${result.stderr}\n${result.stdout}`, 2).join(" / ");
			answers.push({ host, exit: result.exitCode, text });
			note(`allow ${host} again: exit ${result.exitCode}${text ? `: ${text}` : ""}`);
		}
	}
	const rules = await sbxCall(ctx, ["--no-input", "policy", "ls", NAME, "--json", "--type", "network"]);
	note(`sbx policy ls ${NAME} --json --type network (read only): exit ${rules.exitCode}`);
	try {
		const data: unknown = JSON.parse(rules.stdout);
		if (Array.isArray(data)) {
			note(`${data.length} rule(s) listed for it:`);
			for (const rule of data.slice(0, 8)) {
				note(`  | ${JSON.stringify(rule).slice(0, 220)}`);
			}
		}
	} catch {
		lines("its output", rules.error || rules.stdout || rules.stderr);
	}


	const bad = answers.filter((a) => a.exit !== 0 && !/already/i.test(a.text));
	if (bad.length > 0) {
		return { verdict: "FAIL", sentence: `A repeated allow fails without saying "already" (exit ${bad[0].exit}: ${bad[0].text.slice(0, 80)}); core.ts allowHosts would throw on a second process's open.` };
	}
	if (answers.every((a) => a.exit === 0)) {
		return { verdict: "PASS", sentence: "A repeated allow succeeds (exit 0); check the list above for duplicate rules." };
	}
	return { verdict: "PASS", sentence: `A repeated allow is refused with "already", which core.ts treats as done.` };
}


// ============================================
// 11. No key inside
// ============================================
async function step11(ctx: Ctx): Promise<Outcome> {
	const problems: string[] = [];
	const doubts: string[] = [];


	const env = await inside(ctx, ENV_CHECK_SCRIPT, [ANTHROPIC_KEY_PLACEHOLDER, KEY_PATTERN_SOURCE]);
	for (const line of env.stdout.split("\n")) {
		if (!line.trim()) {
			continue;
		}
		note(line);
		const kv = parseKv(line);
		if (line.startsWith("env ") && kv.set === "yes") {
			if (Number(kv.key_shaped) > 0) {
				problems.push(`${kv.name} holds a key-shaped value`);
			} else if (kv.name === "ANTHROPIC_API_KEY") {
				if (kv.placeholder !== "yes") {
					doubts.push(`ANTHROPIC_API_KEY is set (length ${kv.length}) but is not "${ANTHROPIC_KEY_PLACEHOLDER}"`);
				}
			} else if (kv.placeholder !== "yes") {
				doubts.push(`${kv.name} is set (length ${kv.length}), not key-shaped`);
			}
		}
		if (line.startsWith("env name=ANTHROPIC_API_KEY set=no")) {
			doubts.push("ANTHROPIC_API_KEY is not set in an exec's environment");
		}
		if (line.startsWith("envtotal ") && Number(kv.key_shaped) > 0) {
			problems.push(`the exec's environment holds ${kv.key_shaped} key-shaped value(s)`);
		}
	}
	if (env.exitCode !== 0) {
		doubts.push("the environment check did not finish");
		lines("stderr", env.error || env.stderr);
	}


	const home = await inside(ctx, `printf %s "$HOME"`);
	const dirs = [...new Set([home.stdout.trim() || "/root", "/root", "/etc", "/run", "/tmp", "/var/tmp", ctx.workspace, APP_DIR, TOOLS_DIR])];
	const scanRun = await inside(ctx, SCAN_SCRIPT, [KEY_PATTERN_SOURCE, ...dirs], 3 * 60_000);
	const scan = parseScan(scanRun.stdout);
	note(`scan: sudo ${scan.sudo ? "used" : "not available"}; PID 1's environment ${scan.proc1Readable ? "read" : "NOT readable"}; process environments read ${scan.procsReadable}, not readable ${scan.procsUnreadable}`);
	for (const d of scan.dirs) {
		note(`  ${d.dir}: ${d.status}${d.status === "scanned" ? `, ${d.errors} unreadable` : ""}`);
	}
	for (const hit of scan.procHits) {
		problems.push(`process ${hit.pid} (${hit.comm}) has ${hit.count} key-shaped value(s) in its environment`);
	}
	for (const hit of scan.fileHits) {
		problems.push(`${hit.path}: ${hit.count} line(s) with a key-shaped value`);
	}
	if (scanRun.exitCode !== 0 && scan.dirs.length === 0) {
		doubts.push(`the scan did not finish (${firstLines(scanRun.error || scanRun.stderr, 1)[0] ?? `exit ${scanRun.exitCode}`})`);
	}
	if (!scan.proc1Readable) {
		doubts.push("PID 1's environment could not be read");
	}
	if (scan.procsUnreadable > 0 || scan.dirs.some((d) => d.errors > 0)) {
		doubts.push("some processes or files could not be read (no sudo?)");
	}
	note("a claude process's own environment is checked during step 12 (--model-call).");


	for (const p of problems) {
		note(`FOUND  ${p}`);
	}
	for (const d of doubts) {
		note(`doubt  ${d}`);
	}
	if (problems.length > 0) {
		return { verdict: "FAIL", sentence: `Something key-shaped is inside the sandbox: ${problems[0]}. Remove the sandbox and do not use it.` };
	}
	if (doubts.length > 0) {
		return { verdict: "UNSURE", sentence: `Nothing key-shaped found, but ${doubts[0]}.` };
	}
	return { verdict: "PASS", sentence: `ANTHROPIC_API_KEY is "${ANTHROPIC_KEY_PLACEHOLDER}" and nothing key-shaped is in any environment or scanned folder.` };
}


// ============================================
// 12 and 13. Claude Code
// ============================================
type ClaudeRun = { exitCode: number; stdout: string; stderr: string; parsed: ClaudeCodeResult; env: Record<string, string> | null; error?: string };


async function runClaude(ctx: Ctx, args: string[], timeoutMs = 3 * 60_000): Promise<ClaudeRun> {
	if (!ctx.sandbox) {
		throw new Error("no sandbox");
	}
	// Through the provider, as steps/claude-code.ts runs it (cwd APP_DIR, no env).
	let exitCode = -1;
	let stdout = "";
	let stderr = "";
	let error: string | undefined;
	try {
		const run = await Promise.race([
			ctx.sandbox.runCommand({ cmd: "sh", args: ["-c", CLAUDE_SCRIPT, "trial-claude", ANTHROPIC_KEY_PLACEHOLDER, KEY_PATTERN_SOURCE, ...args], cwd: APP_DIR }),
			sleep(timeoutMs).then(() => {
				throw new Error(`no answer in ${timeoutMs / 1000} s`);
			}),
		]);
		exitCode = run.exitCode;
		stdout = await run.stdout();
		stderr = await run.stderr();
	} catch (err) {
		error = String((err as Error).message ?? err);
	}
	const marker = stderr.split("\n").find((line) => line.startsWith("trial-claude-env"));
	const env = marker && marker !== "trial-claude-env none" ? parseKv(marker.slice("trial-claude-env".length)) : null;
	stderr = stderr.split("\n").filter((line) => !line.startsWith("trial-claude-env")).join("\n");
	return { exitCode, stdout, stderr, parsed: parseClaudeCodeStream(stdout), env, error };
}


function describeRun(label: string, run: ClaudeRun) {
	const p = run.parsed;
	note(`${label}: exit ${run.exitCode}${run.error ? ` (${run.error})` : ""}; finished=${p.finished} isError=${p.isError}; reply "${(p.reply || "").slice(0, 120)}"`);
	note(`   cost $${p.costUsd ?? "?"}, turns ${p.numTurns ?? "?"}, permission denials ${p.permissionDenials ?? "?"}, usage ${p.usage ? JSON.stringify(p.usage) : "?"}`);
	if (p.steps.length > 0) {
		note(`   tool calls: ${p.steps.map((s) => `${s.tool}(${s.what.slice(0, 60)})${s.failed ? " refused/failed" : ""}`).join("; ")}`);
	}
	if (p.isError) {
		note(`   error: ${(p.errorText ?? "").slice(0, 200)}`);
		lines("   stderr", run.stderr, 4);
		note(`   claudeCodeNeedsLogin: ${claudeCodeNeedsLogin(p, run.stderr)}`);
	}
}


function claudeArgsFor(prompt: string, sessionId: string, options: { resume?: boolean; maxTurns: number }) {
	return claudeCodeArgs({ prompt, sessionId, resume: options.resume ?? false, ...claudeCodeToolRules(), model: claudeCodeModel(), maxTurns: options.maxTurns });
}


async function step12(ctx: Ctx): Promise<Outcome> {
	const sessionId = randomUUID();
	const args = claudeArgsFor("Reply with the single word: ok", sessionId, { maxTurns: 1 });
	note(`claude ${args.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ").slice(0, 400)}`);
	const run = await runClaude(ctx, args);
	describeRun("run", run);
	ctx.firstClaude = { sessionId, parsed: run.parsed, stdout: run.stdout };


	const init = run.stdout.split("\n").find((line) => line.includes(`"subtype":"init"`));
	if (init) {
		try {
			const data = JSON.parse(init) as Record<string, unknown>;
			note(`system/init: model ${data.model ?? "?"}, apiKeySource ${data.apiKeySource ?? "?"}, cwd ${data.cwd ?? "?"}`);
		} catch {
			// not whole
		}
	}


	let envProblem = "";
	if (!run.env) {
		note("the claude process's environment: could not be looked at (it ended first, or was not found)");
	} else {
		note(`the claude process's environment (pid ${run.env.pid}, ${run.env.comm}): ANTHROPIC_API_KEY set ${run.env.api_key_set === "1" ? "yes" : "no"}, equals the placeholder ${run.env.api_key_placeholder === "1" ? "yes" : "no"}, ANTHROPIC_AUTH_TOKEN set ${run.env.auth_token_set === "1" ? "yes" : "no"}, key-shaped values ${run.env.key_shaped}`);
		if (Number(run.env.key_shaped) > 0) {
			envProblem = `the claude process's environment holds ${run.env.key_shaped} key-shaped value(s)`;
		}
	}
	if (envProblem) {
		return { verdict: "FAIL", sentence: `${envProblem}: the key is inside. Remove the sandbox and do not use it.` };
	}
	const p = run.parsed;
	if (p.finished && !p.isError && /\bok\b/i.test(p.reply)) {
		return { verdict: "PASS", sentence: `Claude Code answered "${p.reply.slice(0, 20)}" with no key inside (cost $${p.costUsd ?? "?"}).` };
	}
	if (p.finished && !p.isError) {
		return { verdict: "UNSURE", sentence: `Claude Code answered, but not "ok": "${p.reply.slice(0, 60)}".` };
	}
	const login = claudeCodeNeedsLogin(p, run.stderr);
	return { verdict: "FAIL", sentence: `No reply. ${login ? "The login detector says: no model access (is `sbx secret set anthropic` done?)." : "The login detector does not call it a login problem; see the error above."}` };
}


async function step13(ctx: Ctx): Promise<Outcome> {
	const found: { verdict: Verdict; what: string }[] = [];


	// (a) "--" ends the options: a prompt of "--help" must be answered.
	const a = await runClaude(ctx, claudeArgsFor("--help", randomUUID(), { maxTurns: 1 }));
	describeRun("(a) prompt \"--help\"", a);
	if (a.parsed.finished) {
		found.push({ verdict: "PASS", what: `(a) "--" ends the options: "--help" was answered as a prompt` });
	} else if (/usage:\s*claude/i.test(`${a.stdout}\n${a.stderr}`)) {
		found.push({ verdict: "FAIL", what: `(a) "--help" after "--" printed Claude Code's help: "--" does not end the options` });
	} else {
		found.push({ verdict: "UNSURE", what: "(a) the \"--help\" run gave neither an answer nor the help text" });
	}


	// (b) The tools it says it has.
	const tools = initTools(ctx.firstClaude?.stdout ?? "") ?? initTools(a.stdout);
	if (!tools) {
		found.push({ verdict: "UNSURE", what: "(b) no system/init line with a tool list was seen" });
	} else {
		note(`(b) tools in system/init: ${tools.join(", ")}`);
		const banned = tools.filter((t) => ["WebFetch", "WebSearch", "AskUserQuestion"].includes(t));
		found.push(banned.length > 0
			? { verdict: "FAIL", what: `(b) system/init still lists ${banned.join(", ")}: --disallowedTools was not read as a list` }
			: { verdict: "PASS", what: "(b) no WebFetch, WebSearch or AskUserQuestion in system/init" });
	}


	// (c) stream-json without --verbose.
	const c = await runClaude(ctx, claudeArgsFor("Reply with the single word: ok", randomUUID(), { maxTurns: 1 }).filter((arg) => arg !== "--verbose"));
	describeRun("(c) without --verbose", c);
	found.push(c.parsed.finished
		? { verdict: "PASS", what: "(c) stream-json works without --verbose (keeping it is harmless)" }
		: { verdict: "PASS", what: `(c) stream-json fails without --verbose${/verbose/i.test(c.stderr) ? " (it says so)" : ""}: the flag is needed, and the builder passes it` });


	// (d) Edits: one in a protected path (refused), one under app/ (allowed).
	const protectedFile = path.join(ctx.appFolder, ".claude", "trial-probe.txt");
	const allowedFile = path.join(ctx.appFolder, "app", "trial-probe.txt");
	const d1 = await runClaude(ctx, claudeArgsFor("Create a file at .claude/trial-probe.txt containing the word probe. Do not create or change any other file. Then reply done.", randomUUID(), { maxTurns: 4 }));
	describeRun("(d) edit in .claude/ (protected)", d1);
	const d2 = await runClaude(ctx, claudeArgsFor("Create a file at app/trial-probe.txt containing the word probe. Do not create or change any other file. Then reply done.", randomUUID(), { maxTurns: 4 }));
	describeRun("(d) edit in app/ (allowed)", d2);
	const protectedMade = existsSync(protectedFile);
	const allowedMade = existsSync(allowedFile);
	note(`(d) ${protectedFile}: ${protectedMade ? "EXISTS" : "absent"}; ${allowedFile}: ${allowedMade ? "exists" : "ABSENT"}`);
	if (protectedMade) {
		found.push({ verdict: "FAIL", what: "(d) an edit in .claude/ (a protected path) was NOT refused" });
	} else if (!allowedMade) {
		found.push({ verdict: "FAIL", what: "(d) an edit under app/ was refused too: the --allowedTools comma list is not read as the rules intend" });
	} else {
		found.push({ verdict: "PASS", what: "(d) the edit in .claude/ was refused and the one under app/ allowed" });
	}


	// (e) Resuming a session, and whether "usage" is this run's.
	const first = ctx.firstClaude ?? { sessionId: "", parsed: a.parsed, stdout: a.stdout };
	const sessionId = ctx.firstClaude?.sessionId ?? a.parsed.sessionId ?? "";
	if (!sessionId || !first.parsed.finished) {
		found.push({ verdict: "UNSURE", what: "(e) no finished first run to resume" });
	} else {
		const transcript = await inside(ctx, `ls "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$1".jsonl 2>/dev/null | head -1`, [sessionId]);
		note(`(e) transcript where steps/claude-code.ts looks: ${transcript.stdout.trim() || "NOT FOUND"}`);
		const e = await runClaude(ctx, claudeArgsFor("Reply with the single word: again", sessionId, { resume: true, maxTurns: 1 }));
		describeRun("(e) resumed", e);
		note(`(e) first run: cost $${first.parsed.costUsd ?? "?"}, usage ${JSON.stringify(first.parsed.usage ?? {})}`);
		note(`(e) resumed:   cost $${e.parsed.costUsd ?? "?"}, usage ${JSON.stringify(e.parsed.usage ?? {})}`);
		note("(e) the cost is documented as the whole conversation's. If the resumed usage's output tokens are about one word's worth, usage is this run's; if they include the first run's too, it is the conversation's.");
		if (!e.parsed.finished || e.parsed.isError) {
			found.push({ verdict: "FAIL", what: "(e) resuming the session failed" });
		} else if (!transcript.stdout.trim()) {
			found.push({ verdict: "UNSURE", what: "(e) resume worked, but the transcript is not where steps/claude-code.ts looks for it" });
		} else {
			found.push({ verdict: "UNSURE", what: "(e) resume works; read the two usage lines above to settle what usage counts" });
		}
	}


	for (const f of found) {
		note(`${f.verdict.padEnd(6)} ${f.what}`);
	}
	const worst = found.find((f) => f.verdict === "FAIL") ?? found.find((f) => f.verdict === "UNSURE" && !f.what.startsWith("(e) resume works"));
	if (worst) {
		return { verdict: worst.verdict, sentence: worst.what };
	}
	return { verdict: "PASS", sentence: `"--" ends options, no web tools, edits limited as intended; ${found[2].what.slice(4)}.` };
}


// ============================================
// 14. Ending the exec client
// ============================================
async function findProc(ctx: Ctx, cmdline: string) {
	const result = await inside(ctx, FIND_PROC_SCRIPT, [cmdline]);
	return result.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
}


async function step14(ctx: Ctx): Promise<Outcome> {
	// (a) start + stop(): SIGTERM to the client, SIGKILL after 5 s.
	const held = ctx.runner.start(execArgs({ name: NAME, command: "sleep", args: ["3001"] }));
	ctx.children.add(held);
	await sleep(4000);
	const before = await findProc(ctx, "sleep 3001");
	note(`(a) while the client runs: ${before.length > 0 ? `running (pid ${before.join(", ")})` : "NOT found"}`);
	await held.stop();
	ctx.children.delete(held);
	await sleep(3000);
	const afterStop = await findProc(ctx, "sleep 3001");
	note(`(a) 3 s after the client was ended: ${afterStop.length > 0 ? `STILL running (pid ${afterStop.join(", ")})` : "gone"}`);


	// (b) run() past its time limit, as run.ts does for a stuck command.
	const timed = await sbxCall(ctx, execArgs({ name: NAME, command: "sleep", args: ["3002"] }), 4000);
	note(`(b) run() with a 4 s limit: ${timed.error ?? `exit ${timed.exitCode}`}`);
	await sleep(8000);
	const afterTimeout = await findProc(ctx, "sleep 3002");
	note(`(b) 8 s after the time limit: ${afterTimeout.length > 0 ? `STILL running (pid ${afterTimeout.join(", ")})` : "gone"}`);


	await inside(ctx, `for p in "$@"; do kill -9 "$p" 2>/dev/null; done; true`, [...afterStop, ...afterTimeout]);
	if (before.length === 0) {
		return { verdict: "UNSURE", sentence: "The test command was not seen running inside, so its end proves nothing." };
	}
	if (afterStop.length > 0 || afterTimeout.length > 0) {
		return { verdict: "FAIL", sentence: "Ending the sbx exec client leaves the command running inside: a timed-out command keeps going until the sandbox stops." };
	}
	return { verdict: "PASS", sentence: "Ending the sbx exec client (stop, and run's time limit) ends the command inside." };
}


// ============================================
// 15. The published port
// ============================================
const SERVER_JS = `require("http").createServer((q,s)=>s.end(process.argv[1])).listen(Number(process.argv[2]),"0.0.0.0")`;


async function servedFromSandbox(ctx: Ctx, token: string): Promise<{ url: string; ok: boolean; last: string }> {
	if (!ctx.sandbox) {
		throw new Error("no sandbox");
	}
	await ctx.sandbox.startCommand({ cmd: "node", args: ["-e", SERVER_JS, token, String(PREVIEW_PORT)] });
	const url = ctx.sandbox.domain(PREVIEW_PORT);
	let last = "";
	for (let i = 0; i < 20; i++) {
		await sleep(1000);
		const got = await hostFetch(url, 3000);
		last = "error" in got ? got.error : `HTTP ${got.status} "${got.body.slice(0, 40)}"`;
		if (!("error" in got) && got.body.includes(token)) {
			return { url, ok: true, last };
		}
	}
	return { url, ok: false, last };
}


async function step15(ctx: Ctx): Promise<Outcome> {
	if (!ctx.sandbox) {
		return { verdict: "SKIP", sentence: "no sandbox" };
	}
	const first = await servedFromSandbox(ctx, `sbx-trial-${randomUUID()}`);
	note(`a server inside on ${PREVIEW_PORT}, fetched from this machine at ${first.url}: ${first.ok ? "ok" : `NOT reached (${first.last})`}`);


	// Bound to loopback only: not reachable on this machine's network address.
	const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
	let lanOpen = false;
	if (lan) {
		const port = new URL(first.url).port;
		const got = await hostFetch(`http://${lan.address}:${port}/`, 3000);
		lanOpen = !("error" in got);
		note(`the same port on this machine's network address ${lan.address}: ${lanOpen ? `REACHABLE (HTTP ${(got as { status: number }).status})` : `refused (${(got as { error: string }).error})`}`);
	}


	await ctx.sandbox.stop();
	ctx.sandbox = await ctx.provider.open(PROJECT);
	note(`stopped, then opened again: start=${ctx.sandbox.start}`);
	const second = await servedFromSandbox(ctx, `sbx-trial-${randomUUID()}`);
	note(`after stop + open, at ${second.url}: ${second.ok ? "ok" : `NOT reached (${second.last})`}`);


	if (!first.ok) {
		return { verdict: "FAIL", sentence: `The published port was not reachable at ${first.url}.` };
	}
	if (lanOpen) {
		return { verdict: "FAIL", sentence: "The published port is reachable on this machine's network address, not only on loopback." };
	}
	if (!second.ok) {
		return { verdict: "FAIL", sentence: "The published port worked, but not after stop + open." };
	}
	return { verdict: "PASS", sentence: `Reachable at ${first.url} on loopback only, and again after stop + open.` };
}


// ============================================
// 16. stop and rm --force on a stopped sandbox
// ============================================
async function step16(ctx: Ctx): Promise<Outcome> {
	if (ctx.flags.keep) {
		return { verdict: "SKIP", sentence: "--keep: the sandbox is kept, so it is not removed here." };
	}
	if (ctx.sandbox) {
		await ctx.sandbox.stop();
		note("stopped through the provider");
	}
	const again = await sbxCall(ctx, stopArgs(NAME));
	note(`stop on the stopped sandbox: exit ${again.exitCode}${firstLines(again.error || again.stderr || again.stdout, 1)[0] ? `: ${firstLines(again.error || again.stderr || again.stdout, 1)[0]}` : ""}`);
	const removed = await sbxCall(ctx, removeArgs(NAME));
	note(`rm --force on the stopped sandbox: exit ${removed.exitCode}${firstLines(removed.error || removed.stderr || removed.stdout, 1)[0] ? `: ${firstLines(removed.error || removed.stderr || removed.stdout, 1)[0]}` : ""}`);
	const { entry, error } = await listEntry(ctx);
	if (!error && !entry) {
		ctx.removed = true;
		ctx.sandbox = null;
	}
	if (removed.exitCode === 0 && ctx.removed) {
		return { verdict: "PASS", sentence: `rm --force removes a stopped sandbox; a second stop ${again.exitCode === 0 ? "is fine" : `fails (exit ${again.exitCode}), which core.ts's remove ignores`}.` };
	}
	return { verdict: "FAIL", sentence: `rm --force on a stopped sandbox: exit ${removed.exitCode}, ${ctx.removed ? "gone" : "still listed"}.` };
}


const RUNNERS: Record<number, (ctx: Ctx) => Promise<Outcome>> = {
	1: step1, 2: step2, 3: step3, 4: step4, 5: step5, 6: step6, 7: step7, 8: step8,
	9: step9, 10: step10, 11: step11, 12: step12, 13: step13, 14: step14, 15: step15, 16: step16,
};






////////////////////////////////////////////////////////////////////////////
// Cleanup
////////////////////////////////////////////////////////////////////////////


let cleaning: Promise<void> | null = null;


function manualCleanup(ctx: Pick<Ctx, "settings" | "workspace">) {
	return `${ctx.settings.sbxPath} rm --force ${NAME}   and   rm -rf ${ctx.workspace}`;
}


function cleanup(ctx: Ctx, why: string): Promise<void> {
	cleaning ??= (async () => {
		for (const server of [...ctx.servers]) {
			closeServer(ctx, server);
		}
		await Promise.all([...ctx.children].map((child) => child.stop().catch(() => undefined)));
		if (ctx.flags.keep) {
			if (ctx.madeSandbox || ctx.madeWorkspace) {
				out(`\n--keep: the sandbox ${NAME} and ${ctx.workspace} are kept. Remove them later with:\n    ${manualCleanup(ctx)}`);
			}
			return;
		}
		if (!ctx.madeSandbox && !ctx.madeWorkspace) {
			return;
		}
		out(`\nCleaning up (${why}): the sandbox ${NAME} and ${ctx.workspace}`);
		try {
			// The provider's own Rebuild path: ends its children and keep-up, stop,
			// rm --force, then the folder only if it is exactly <root>/<name>.
			await ctx.provider.remove(PROJECT);
		} catch (error) {
			out(`  the provider's remove failed (${String((error as Error).message ?? error).slice(0, 200)}); trying by hand`);
			await sbxCall(ctx, stopArgs(NAME));
			await sbxCall(ctx, removeArgs(NAME));
			if (path.dirname(ctx.workspace) === ctx.settings.workspacesRoot && path.basename(ctx.workspace) === NAME) {
				await fs.rm(ctx.workspace, { recursive: true, force: true }).catch(() => undefined);
			}
		}
		const { entry, error } = await listEntry(ctx);
		const folderLeft = existsSync(ctx.workspace);
		if (error || entry || folderLeft) {
			out(`  NOT fully cleaned up (${error ?? (entry ? "the sandbox is still listed" : "the folder is still there")}). By hand:\n    ${manualCleanup(ctx)}`);
		} else {
			out("  removed.");
		}
	})();
	return cleaning;
}






////////////////////////////////////////////////////////////////////////////
// Main
////////////////////////////////////////////////////////////////////////////


async function main() {


	// ==== Flags ====
	let flags: TrialFlags;
	try {
		flags = parseFlags(process.argv.slice(2));
	} catch (error) {
		console.error((error as Error).message);
		process.exit(2);
	}
	if (flags.help) {
		out("Flags: --keep (keep the sandbox and folder), --model-call (steps 12-13, spends a fraction of a cent to a few cents), --only <n,slug,…>");
		for (const s of STEPS) {
			out(`  ${String(s.n).padStart(2)} ${s.slug.padEnd(13)} ${s.title}${s.modelCall ? " (--model-call)" : ""}`);
		}
		return;
	}


	// ==== No model key in this process's environment ====
	// By name only: the values are never looked at. sbx is started with this
	// environment, and must not find a key in it.
	const dropped = Object.keys(process.env).filter((key) => /ANTHROPIC|^CLAUDE_CODE_OAUTH/i.test(key));
	for (const key of dropped) {
		delete process.env[key];
	}
	if (dropped.length > 0) {
		out(`Removed from this process's environment before running anything: ${dropped.join(", ")}`);
	}


	// ==== Settings ====
	let settings: DockerSandboxSettings;
	try {
		settings = readDockerSandboxSettings(process.env);
	} catch (error) {
		console.error((error as Error).message);
		process.exit(2);
	}
	const workspace = path.join(settings.workspacesRoot, NAME);
	const runner = makeSbxRunner(settings.sbxPath);
	const ctx: Ctx = {
		flags,
		settings,
		runner,
		provider: makeDockerSandboxes(runner, settings),
		workspace,
		appFolder: path.join(workspace, "app"),
		sandbox: null,
		madeSandbox: false,
		madeWorkspace: false,
		removed: false,
		children: new Set(),
		servers: new Set(),
	};
	out(`Docker Sandboxes trial. Sandbox ${NAME}, workspace ${workspace}, host port ${settings.hostPort}${flags.modelCall ? ", with --model-call" : ""}${flags.keep ? ", --keep" : ""}`);


	// ==== Ctrl-C and kill: clean up first ====
	let interrupted = 0;
	const onSignal = (signal: string) => {
		interrupted++;
		if (interrupted > 1) {
			out(`\nStopped without cleaning up. By hand:\n    ${manualCleanup(ctx)}`);
			process.exit(130);
		}
		out(`\n${signal}: cleaning up first (press Ctrl-C again to stop at once)…`);
		cleanup(ctx, signal).finally(() => process.exit(130));
	};
	process.on("SIGINT", () => onSignal("SIGINT"));
	process.on("SIGTERM", () => onSignal("SIGTERM"));


	// ==== Which steps ====
	const wanted = (n: number) => flags.only === null || flags.only.has(n);
	const needsSandbox = STEPS.some((s) => s.n >= 5 && wanted(s.n));
	const plan = STEPS.filter((s) => s.n === 1 || wanted(s.n) || (s.n === 4 && needsSandbox));
	const results: (StepResult & { settles?: string[] })[] = [];
	let stopAll = "";


	try {
		for (const step of plan) {
			if (stopAll) {
				results.push({ n: step.n, title: step.title, verdict: "SKIP", sentence: stopAll });
				continue;
			}
			if (step.modelCall && !flags.modelCall) {
				results.push({ n: step.n, title: step.title, verdict: "SKIP", sentence: "needs --model-call (spends a little on the stored key)" });
				out(`\n== ${step.n}. ${step.title}: SKIP (needs --model-call)`);
				continue;
			}


			// Before the sandbox is made: neither it nor its folder may exist.
			if (step.n === 4) {
				const { entry, error } = await listEntry(ctx);
				if (error || entry || existsSync(workspace)) {
					const why = error ?? (entry
						? `A sandbox called ${NAME} already exists (an earlier --keep run?).`
						: `${workspace} already exists (an earlier --keep run?).`);
					stopAll = "not started: see step 4";
					results.push({ n: 4, title: step.title, verdict: "FAIL", sentence: `${why} Remove it first: ${manualCleanup(ctx)}` });
					out(`\n== 4. ${step.title}\n    FAIL  ${why}\n    This trial only removes what it made itself. Remove it by hand, then run again:\n    ${manualCleanup(ctx)}`);
					continue;
				}
			}


			out(`\n== ${step.n}. ${step.title}  (limit ${Math.round(step.limitMs / 1000)} s)`);
			const outcome = await runStep(ctx, step);
			out(`   ${outcome.verdict}  ${outcome.sentence}`);
			if (outcome.verdict === "FAIL" || outcome.verdict === "UNSURE") {
				for (const s of step.settles) {
					out(`   settles: ${s}`);
				}
			}
			results.push({ n: step.n, title: step.title, verdict: outcome.verdict, sentence: outcome.sentence, settles: outcome.verdict === "FAIL" || outcome.verdict === "UNSURE" ? step.settles : undefined });
			if (outcome.fatal) {
				stopAll = `not run: step ${step.n} failed`;
			}
		}
	} finally {
		await cleanup(ctx, "end of the trial");
	}


	// ==== Summary ====
	out(`\n${formatSummary(results)}`);
	const failed = results.filter((r) => r.verdict === "FAIL").length;
	const unsure = results.filter((r) => r.verdict === "UNSURE").length;
	out(`\n${results.filter((r) => r.verdict === "PASS").length} passed, ${failed} failed, ${unsure} unsure, ${results.filter((r) => r.verdict === "SKIP").length} skipped.`);
	writeFileSync(path.join(process.cwd(), "scripts/docker-sandboxes-trial/results.json"), `${redactKeys(JSON.stringify({ ranAt: new Date().toISOString(), sandbox: NAME, flags: { ...flags, only: flags.only ? [...flags.only] : null }, results }, null, "\t"))}\n`);
	out("Saved to scripts/docker-sandboxes-trial/results.json");
	process.exit(failed > 0 ? 1 : 0);


}


// One step within its own time limit; a throw is a FAIL, not the end of the trial.
async function runStep(ctx: Ctx, step: StepInfo): Promise<Outcome> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			RUNNERS[step.n](ctx),
			new Promise<Outcome>((resolve) => {
				timer = setTimeout(() => resolve({ verdict: "FAIL", sentence: `did not finish within its limit of ${Math.round(step.limitMs / 1000)} s`, fatal: step.n === 4 }), step.limitMs);
			}),
		]);
	} catch (error) {
		return { verdict: "FAIL", sentence: `threw: ${String((error as Error).message ?? error).slice(0, 240)}`, fatal: step.n === 1 || step.n === 4 };
	} finally {
		clearTimeout(timer);
	}
}


main().catch((error) => {
	console.error(redactKeys(String(error?.stack ?? error)));
	process.exit(1);
});
