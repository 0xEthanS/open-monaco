// @/tests/unit/docker-sandboxes-provider.test.ts
//
// The Docker Sandboxes provider's logic (services/harness/providers/
// docker-sandboxes/core.ts) with a fake sbx: the fake records every argument
// array and answers from a small pretend list of sandboxes. Nothing here runs
// `sbx`. Workspaces go in a temporary folder; settings are passed in, never
// read from the environment. The real runner (run.ts) is tried only against
// node itself, for its time limit.

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { APP_DIR, OPENCODE_PORT, PREVIEW_PORT } from "../../services/harness/config";
import { COMMAND_TIMEOUT_MS, HOST_PORT_FROM, HOST_PORT_TO, hostPortsFor, judgeMachinePolicy, listedAsRunning, makeDockerSandboxes, newDockerSandboxesProcessState } from "../../services/harness/providers/docker-sandboxes/core";
import { makeSbxRunner, sbxEnv, type SbxRunner, type SbxRunResult } from "../../services/harness/providers/docker-sandboxes/run";
import { readDockerSandboxSettings, type DockerSandboxSettings } from "../../services/harness/providers/docker-sandboxes/settings";
import { policyListDefaultAllowsArgs, sandboxNameFor } from "../../services/harness/providers/docker-sandboxes/sbx";
import { DevSandboxStuckError } from "../../services/harness/providers/types";






const DOCKER_HELP = `Docker Sandboxes

Usage:
  sbx [command]

Available Commands:
  create      Create a sandbox for an agent
  exec        Execute a command inside a sandbox
  policy      Manage sandbox policies
  secret      Manage stored secrets
`;

const DOCKER_VERSION = "Docker Sandboxes version v0.48.2\n";

const VERCEL_HELP = `sandbox 2.5.8

▲ sandbox [options] <command>
`;




type Call = { kind: "run" | "start"; args: string[]; timeoutMs?: number };


// A pretend sbx. `answer` can override any call's answer.
function fakeSbx(options: { help?: string; version?: string; answer?: (args: string[]) => SbxRunResult | Promise<SbxRunResult> | undefined; listStatus?: string } = {}) {
	const calls: Call[] = [];
	const sandboxes = new Set<string>();
	const started: { args: string[]; stopped: boolean }[] = [];
	const ok = (stdout = ""): SbxRunResult => ({ exitCode: 0, stdout, stderr: "" });

	const runner: SbxRunner = {
		async run(args, { timeoutMs }) {
			calls.push({ kind: "run", args, timeoutMs });
			const custom = await options.answer?.(args);
			if (custom) {
				return custom;
			}
			const rest = args[0] === "--no-input" ? args.slice(1) : args;
			if (rest[0] === "--help") {
				return ok(options.help ?? DOCKER_HELP);
			}
			if (rest[0] === "version") {
				return ok(options.version ?? DOCKER_VERSION);
			}
			if (rest[0] === "ls") {
				return ok(JSON.stringify([...sandboxes].map((name) => ({ name, ...(options.listStatus ? { status: options.listStatus } : {}) }))));
			}
			if (rest[0] === "create") {
				sandboxes.add(rest[rest.indexOf("--name") + 1]);
				return ok();
			}
			if (rest[0] === "rm") {
				sandboxes.delete(rest[rest.length - 1]);
				return ok();
			}
			if (rest[0] === "policy" && rest[1] === "ls") {
				return ok("[]");
			}
			return ok();
		},
		start(args) {
			calls.push({ kind: "start", args });
			const entry = { args, stopped: false };
			started.push(entry);
			let end: (code: number) => void = () => undefined;
			const exited = new Promise<number>((resolve) => {
				end = resolve;
			});
			return {
				exited,
				stop: async () => {
					entry.stopped = true;
					end(143);
				},
			};
		},
	};

	return { runner, calls, sandboxes, started };
}


const roots: string[] = [];

after(async () => {
	await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});


async function setup(fakeOptions: Parameters<typeof fakeSbx>[0] = {}, overrides: Partial<DockerSandboxSettings> = {}) {
	const root = await mkdtemp(path.join(os.tmpdir(), "sbx-provider-"));
	roots.push(root);
	const settings: DockerSandboxSettings = { sbxPath: "/opt/docker/bin/sbx", workspacesRoot: root, hostPort: 3000, idleMs: 60 * 60 * 1000, ...overrides };
	const fake = fakeSbx(fakeOptions);
	return { ...fake, root, settings, provider: makeDockerSandboxes(fake.runner, settings) };
}


const sub = (call: Call) => call.args.filter((a) => a !== "--no-input");
const named = (calls: Call[], word: string) => calls.filter((c) => sub(c)[0] === word);






test("refuses Vercel's sbx, naming SBX_PATH, and runs nothing else", async () => {
	const { provider, calls } = await setup({ help: VERCEL_HELP });
	await assert.rejects(provider.open("site"), (error: Error) => {
		assert.match(error.message, /SBX_PATH/);
		assert.match(error.message, /\/opt\/docker\/bin\/sbx/);
		assert.match(error.message, /Vercel/);
		return true;
	});
	assert.deepEqual(calls.map((c) => c.args), [["--help"]]);
});


test("refuses an unknown program and a Docker sbx that is too old", async () => {
	const unknown = await setup({ help: "something else entirely", version: "" });
	await assert.rejects(unknown.provider.open("site"), /SBX_PATH.*does not look like Docker/);
	const old = await setup({ version: "Docker Sandboxes version 0.40.1" });
	await assert.rejects(old.provider.open("site"), /SBX_PATH.*0\.40\.1.*0\.48\.0 or later/);
});


test("open creates once, publishes the preview and opencode ports, and reuses it", async () => {
	const { provider, calls, root, started } = await setup();
	const name = sandboxNameFor("My_Site");

	const first = await provider.open("My_Site");
	assert.equal(first.name, name);
	assert.equal(first.start, "fresh");
	assert.ok((await stat(path.join(root, name))).isDirectory());

	const creates = named(calls, "create");
	assert.equal(creates.length, 1);
	const ports = hostPortsFor(name);
	assert.deepEqual(creates[0].args, [
		"--no-input", "create", "--name", name, "--no-progress",
		"--publish", `${ports.get(PREVIEW_PORT)}:${PREVIEW_PORT}`,
		"--publish", `${ports.get(OPENCODE_PORT)}:${OPENCODE_PORT}`,
		"claude", path.join(root, name),
		// The working copy: a folder on this machine, mounted where the steps keep it.
		`${path.join(root, name, "app")}:${APP_DIR}`,
	]);

	// One keep-up exec, held.
	assert.equal(started.length, 1);
	assert.deepEqual(started[0].args, ["--no-input", "exec", "--no-progress", name, "--", "sleep", "infinity"]);

	const second = await provider.open("My_Site");
	assert.equal(second.start, "running");
	assert.equal(named(calls, "create").length, 1);
	assert.equal(started.length, 1, "no second keep-up while the first is held");
});


test("start: restored when the sandbox or its working copy was there, lost only with earlier work and nothing left", async () => {
	const a = await setup();
	a.sandboxes.add(sandboxNameFor("old"));
	assert.equal((await a.provider.open("old")).start, "restored");

	const b = await setup();
	await mkdir(path.join(b.root, sandboxNameFor("folder"), "app"), { recursive: true });
	await writeFile(path.join(b.root, sandboxNameFor("folder"), "app", "package.json"), "{}");
	assert.equal((await b.provider.open("folder")).start, "restored");

	// An empty folder is not work: nothing to restore.
	const e = await setup();
	await mkdir(path.join(e.root, sandboxNameFor("empty"), "app"), { recursive: true });
	assert.equal((await e.provider.open("empty")).start, "fresh");

	const c = await setup();
	assert.equal((await c.provider.open("gone", { checkpointImageId: "host-workspace:dev-gone" })).start, "lost");
	const d = await setup();
	assert.equal((await d.provider.open("gone", { checkpointImageId: "host-workspace:dev-gone", expectFresh: true })).start, "fresh");
});


test("the allow rules are exactly the two hosts, scoped to the sandbox, and asked once per process", async () => {
	const { provider, calls } = await setup({}, { hostPort: 3456 });
	const sandbox = await provider.open("site");
	await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
	const allows = calls.filter((c) => sub(c)[0] === "policy" && sub(c)[1] === "allow").map((c) => c.args);
	assert.deepEqual(allows, [
		["--no-input", "policy", "allow", "network", "--sandbox", "dev-site", "api.anthropic.com"],
		["--no-input", "policy", "allow", "network", "--sandbox", "dev-site", "localhost:3456"],
	]);
});


test("no call ever stores a secret or changes the machine's policy", async () => {
	const { provider, calls } = await setup();
	const sandbox = await provider.open("site");
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	await sandbox.runCommand({ cmd: "ls" });
	await sandbox.writeFiles([{ path: "/vercel/sandbox/.harness/x.txt", content: "x" }]);
	await provider.keepAlive("site");
	await provider.running("site");
	await provider.inspectRunning("dev-site", "echo hi");
	await provider.remove("site");
	for (const call of calls) {
		const words = sub(call);
		assert.ok(!words.includes("secret"), `secret in ${call.args.join(" ")}`);
		assert.ok(!(words[0] === "policy" && ["init", "reset", "deny", "rm"].includes(words[1])), `policy change in ${call.args.join(" ")}`);
	}
	// The policy is only ever read, with the read-only builder.
	assert.deepEqual(calls.filter((c) => sub(c)[0] === "policy" && sub(c)[1] === "ls").map((c) => c.args), [policyListDefaultAllowsArgs()]);
});


test("a model key is refused on its way into a sandbox", async () => {
	const { provider } = await setup();
	const sandbox = await provider.open("site");
	await assert.rejects(sandbox.runCommand({ cmd: "env", env: { ANTHROPIC_API_KEY: "sk-ant-real" } }), (error: Error) => {
		assert.ok(!error.message.includes("sk-ant-real"));
		return true;
	});
	await assert.doesNotReject(sandbox.runCommand({ cmd: "env", env: { ANTHROPIC_API_KEY: "proxy-managed" } }));
});


test("running only lists: never creates or starts anything", async () => {
	const { provider, calls } = await setup();
	assert.equal(await provider.running("site"), null);
	assert.deepEqual(calls.map((c) => sub(c)[0]), ["--help", "version", "ls"]);
	assert.equal(calls.filter((c) => c.kind === "start").length, 0);
	assert.deepEqual(await provider.keepAlive("site"), { running: false });
	assert.equal(named(calls, "create").length, 0);
	assert.equal(named(calls, "exec").length, 0);
});


test("running: a listed sandbox counts as up only when held here or listed as running", async () => {
	const notHeld = await setup();
	notHeld.sandboxes.add("dev-site");
	assert.equal(await notHeld.provider.running("site"), null);

	const listedUp = await setup({ listStatus: "Running" });
	listedUp.sandboxes.add("dev-site");
	assert.equal((await listedUp.provider.running("site"))?.start, "running");
	assert.equal(listedUp.calls.filter((c) => c.kind === "start").length, 0);

	const held = await setup();
	await held.provider.open("site");
	assert.equal((await held.provider.running("site"))?.name, "dev-site");
});


test("runCommand builds the exec array with the ten-minute limit and returns the output", async () => {
	const { provider, calls } = await setup({
		answer: (args) => (args.includes("echo") ? { exitCode: 3, stdout: "out", stderr: "err" } : undefined),
	});
	const sandbox = await provider.open("site");
	const result = await sandbox.runCommand({ cmd: "echo", args: ["a b", "--x"], cwd: "/vercel/sandbox/app", env: { A: "1" } });
	assert.equal(result.exitCode, 3);
	assert.equal(await result.stdout(), "out");
	assert.equal(await result.stderr(), "err");
	const call = calls.find((c) => c.args.includes("echo"));
	assert.deepEqual(call?.args, ["--no-input", "exec", "--no-progress", "--workdir", "/vercel/sandbox/app", "--env", "A=1", "dev-site", "--", "echo", "a b", "--x"]);
	assert.equal(call?.timeoutMs, COMMAND_TIMEOUT_MS);
	assert.equal(COMMAND_TIMEOUT_MS, 10 * 60 * 1000);
});


test("a command past its limit raises DevSandboxStuckError (from the provider and from the real runner)", async () => {
	const { provider } = await setup({
		answer: (args) => {
			if (args.includes("hang")) {
				throw new DevSandboxStuckError("sbx exec", 1);
			}
			return undefined;
		},
	});
	const sandbox = await provider.open("site");
	await assert.rejects(sandbox.runCommand({ cmd: "hang" }), DevSandboxStuckError);

	// The real runner, against node itself (not sbx): killed at its limit.
	const runner = makeSbxRunner(process.execPath);
	const begun = Date.now();
	await assert.rejects(runner.run(["-e", "setTimeout(() => {}, 20000)"], { timeoutMs: 300 }), DevSandboxStuckError);
	assert.ok(Date.now() - begun < 5000);
	const done = await runner.run(["-e", "process.stdout.write('hi'); process.stderr.write('e'); process.exit(4)"], { timeoutMs: 10000 });
	assert.deepEqual(done, { exitCode: 4, stdout: "hi", stderr: "e" });
	const echoed = await runner.run(["-e", "process.stdin.pipe(process.stdout)"], { timeoutMs: 10000, stdin: "piped" });
	assert.equal(echoed.stdout, "piped");
});


test("writeFiles lands in the workspace on the host, and goes through exec elsewhere", async () => {
	const { provider, calls, root } = await setup();
	const sandbox = await provider.open("site");
	const workspace = path.join(root, "dev-site");

	const before = calls.length;
	await sandbox.writeFiles([
		{ path: path.join(workspace, "a/b/c.txt"), content: "hello" },
		{ path: path.join(workspace, "bytes.bin"), content: new Uint8Array([1, 2, 3]) },
	]);
	assert.equal(calls.length, before, "no sbx call for a file in the workspace");
	assert.equal(await readFile(path.join(workspace, "a/b/c.txt"), "utf8"), "hello");
	assert.deepEqual([...(await readFile(path.join(workspace, "bytes.bin")))], [1, 2, 3]);

	// Outside the workspace: mkdir, base64 pieces as arguments, then mv.
	const big = "x".repeat(200 * 1024);
	await sandbox.writeFiles([{ path: "/vercel/sandbox/.harness/big.txt", content: big }]);
	const writes = calls.slice(before).map((c) => c.args.slice(c.args.indexOf("--") + 1));
	assert.deepEqual(writes[0], ["mkdir", "-p", "/vercel/sandbox/.harness"]);
	const pieces = writes.filter((w) => w[0] === "sh");
	assert.ok(pieces.length >= 2);
	assert.equal(pieces.map((w) => w[4]).join(""), Buffer.from(big).toString("base64"));
	assert.match(pieces[0][2], /> "\$2"$/);
	assert.match(pieces[1][2], />> "\$2"$/);
	const last = writes[writes.length - 1];
	assert.equal(last[0], "mv");
	assert.equal(last[3], "/vercel/sandbox/.harness/big.txt");
});


test("writeFiles refuses escapes: .., a linked folder, a linked file, a relative path", async () => {
	const { provider, root } = await setup();
	const sandbox = await provider.open("site");
	const workspace = path.join(root, "dev-site");
	const outside = await mkdtemp(path.join(os.tmpdir(), "sbx-outside-"));
	roots.push(outside);

	await assert.rejects(sandbox.writeFiles([{ path: `${workspace}/../escape.txt`, content: "x" }]), /\.\./);

	await symlink(outside, path.join(workspace, "link"));
	await assert.rejects(sandbox.writeFiles([{ path: path.join(workspace, "link/x.txt"), content: "x" }]), /out of the workspace/);
	await assert.rejects(sandbox.writeFiles([{ path: path.join(workspace, "link/new/deep/x.txt"), content: "x" }]), /out of the workspace/);
	await assert.rejects(stat(path.join(outside, "new")), "no folder made outside");

	await writeFile(path.join(outside, "target.txt"), "keep");
	await symlink(path.join(outside, "target.txt"), path.join(workspace, "file-link.txt"));
	await assert.rejects(sandbox.writeFiles([{ path: path.join(workspace, "file-link.txt"), content: "x" }]), /link/);
	assert.equal(await readFile(path.join(outside, "target.txt"), "utf8"), "keep");

	await assert.rejects(sandbox.writeFiles([{ path: "relative.txt", content: "x" }]), /absolute/);
});


test("domain gives the published host port and throws for any other", async () => {
	const { provider } = await setup();
	const sandbox = await provider.open("site");
	const ports = hostPortsFor("dev-site");
	assert.equal(sandbox.domain(PREVIEW_PORT), `http://localhost:${ports.get(PREVIEW_PORT)}`);
	assert.equal(sandbox.domain(OPENCODE_PORT), `http://localhost:${ports.get(OPENCODE_PORT)}`);
	assert.throws(() => sandbox.domain(5555), /not published/);
});


test("host ports are stable, in range, and differ between the two ports and between sites", () => {
	const a = hostPortsFor("dev-site-a");
	assert.deepEqual(a, hostPortsFor("dev-site-a"));
	const values = [...a.values()];
	assert.equal(new Set(values).size, values.length);
	for (const port of values) {
		assert.ok(port >= HOST_PORT_FROM && port <= HOST_PORT_TO);
	}
	assert.notDeepEqual(a, hostPortsFor("dev-site-b"));
});


test("stop ends the started commands and the keep-up, then stops the sandbox", async () => {
	const { provider, calls, started } = await setup();
	const sandbox = await provider.open("site");
	await sandbox.startCommand({ cmd: "next", args: ["dev"] });
	assert.equal(started.length, 2);
	await sandbox.stop();
	assert.ok(started.every((s) => s.stopped));
	assert.deepEqual(calls[calls.length - 1].args, ["--no-input", "stop", "dev-site"]);

	// Forgotten: the next open holds it up again.
	await provider.open("site");
	assert.equal(started.length, 3);
});


test("remove deletes the sandbox and only the workspace folder inside the root", async () => {
	const { provider, calls, root, sandboxes } = await setup();
	await provider.open("site");
	const workspace = path.join(root, "dev-site");
	await writeFile(path.join(workspace, "f.txt"), "x");
	const sibling = path.join(root, "keep-me");
	await mkdir(sibling);

	assert.deepEqual(await provider.remove("site"), { existed: true });
	assert.ok(named(calls, "rm").some((c) => c.args.join(" ") === "--no-input rm --force dev-site"));
	assert.equal(sandboxes.has("dev-site"), false);
	await assert.rejects(stat(workspace));
	assert.ok((await stat(sibling)).isDirectory());
	assert.ok((await stat(root)).isDirectory());

	assert.deepEqual(await provider.remove("never-made"), { existed: false });
	assert.equal(named(calls, "rm").length, 1, "nothing to rm for a site with no sandbox");
});


test("the idle timer stops a sandbox nothing uses, and a heartbeat holds it off", async () => {
	const { provider, calls, started } = await setup({}, { idleMs: 80 });
	await provider.open("busy");
	await provider.open("idle");

	const beat = setInterval(() => {
		provider.keepAlive("busy").catch(() => undefined);
	}, 20);
	await new Promise((resolve) => setTimeout(resolve, 300));
	clearInterval(beat);

	const stops = named(calls, "stop").map((c) => c.args[c.args.length - 1]);
	assert.ok(stops.includes("dev-idle"));
	assert.ok(!stops.includes("dev-busy"));
	assert.ok(started.find((s) => s.args.includes("dev-idle"))?.stopped);

	await provider.remove("busy");
});


test("two providers in one process share the idle timer when given the same process state", async () => {
	for (const shared of [true, false]) {
		const { runner, calls, settings } = await setup({}, { idleMs: 80 });
		const processState = shared ? newDockerSandboxesProcessState() : undefined;
		const first = makeDockerSandboxes(runner, settings, undefined, processState);
		const second = makeDockerSandboxes(runner, settings, undefined, processState);
		await first.open("busy");

		// The page's heartbeats now reach the second provider (made after a
		// code reload); the first one's timer is still set.
		const beat = setInterval(() => {
			second.keepAlive("busy").catch(() => undefined);
		}, 20);
		await new Promise((resolve) => setTimeout(resolve, 300));
		clearInterval(beat);

		const stopped = named(calls, "stop").some((c) => c.args.includes("dev-busy"));
		assert.equal(stopped, !shared, shared ? "shared state: the second provider's use holds the first one's timer off" : "separate state: the first provider's timer stops it");
		await second.remove("busy");
		await first.remove("busy").catch(() => undefined);
	}
});


test("two providers sharing the process state: one keep-up, a command in flight on either holds the timer off, and a stop from either ends every started command", async () => {
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const { runner, calls, settings, started } = await setup(
		{ answer: (args) => (args.includes("long-run") ? held.then(() => ({ exitCode: 0, stdout: "", stderr: "" })) : undefined) },
		{ idleMs: 60 },
	);
	const processState = newDockerSandboxesProcessState();
	const first = makeDockerSandboxes(runner, settings, undefined, processState);
	const second = makeDockerSandboxes(runner, settings, undefined, processState);

	// One keep-up for the sandbox, whichever provider opens it.
	const before = await first.open("site");
	await second.open("site");
	assert.equal(started.filter((s) => s.args.includes("sleep")).length, 1, "the second provider sees the first one's keep-up");

	// The dev server, started through the first provider.
	await before.startCommand({ cmd: "next", args: ["dev"] });

	// An agent run going through the second provider holds off the first one's timer.
	const box = await second.open("site");
	const run = box.runCommand({ cmd: "long-run" });
	await new Promise((resolve) => setTimeout(resolve, 250));
	assert.equal(named(calls, "stop").length, 0, "not stopped mid-command");
	release();
	await run;

	// A stop through the second provider ends what the first one started.
	await box.stop();
	assert.equal(started.length, 2);
	assert.ok(started.every((s) => s.stopped), "the keep-up and the dev server are both ended");
	assert.equal(processState.children.size, 0);
	assert.equal(processState.keepUps.size, 0);
	assert.equal(processState.idleTimers.size, 0);
	await first.remove("site");
});


test("inspectRunning runs bash -c only in a running sandbox, and does not count as use", async () => {
	const { provider, calls } = await setup({ answer: (args) => (args.includes("bash") ? { exitCode: 0, stdout: "mark=1\n", stderr: "" } : undefined) });
	assert.equal(await provider.inspectRunning("dev-site", "echo"), null);
	assert.equal(await provider.inspectRunning("--bad", "echo"), null);
	assert.equal(named(calls, "exec").length, 0);

	await provider.open("site");
	const seen = await provider.inspectRunning("dev-site", "echo mark");
	assert.equal(seen?.stdout, "mark=1\n");
	assert.deepEqual(calls.find((c) => c.args.includes("bash"))?.args, ["--no-input", "exec", "--no-progress", "dev-site", "--", "bash", "-c", "echo mark"]);
	await seen?.stop();
	assert.deepEqual(calls[calls.length - 1].args, ["--no-input", "stop", "dev-site"]);
});


test("checkpoint records the workspace and deleteCheckpoint does nothing", async () => {
	const { provider, calls } = await setup();
	const sandbox = await provider.open("site");
	const before = calls.length;
	assert.deepEqual(await provider.checkpoint(sandbox), { imageId: "host-workspace:dev-site" });
	await provider.deleteCheckpoint("host-workspace:dev-site");
	assert.equal(calls.length, before);
	assert.equal(provider.endsWithoutHeartbeats, false);
	assert.equal(provider.mainPidFile, null);
});


test("the machine policy check: warns once when it is not deny-all", async () => {
	assert.equal(judgeMachinePolicy("[]"), "deny-all");
	assert.equal(judgeMachinePolicy('[{"resource":"github.com"}]'), "not-deny-all");
	assert.equal(judgeMachinePolicy("{}"), "unknown");
	assert.equal(judgeMachinePolicy("nope"), "unknown");
	assert.deepEqual(policyListDefaultAllowsArgs(), ["--no-input", "policy", "ls", "--json", "--type", "network", "--created-via", "default", "--decision", "allow"]);

	const warned: string[] = [];
	const original = console.warn;
	console.warn = (message: string) => warned.push(message);
	try {
		const { provider } = await setup({ answer: (args) => (args.includes("ls") && args.includes("policy") ? { exitCode: 0, stdout: '[{"x":1}]', stderr: "" } : undefined) });
		await provider.open("one");
		await provider.open("two");
	} finally {
		console.warn = original;
	}
	assert.equal(warned.length, 1);
	assert.match(warned[0], /sbx policy init deny-all/);
});


test("listedAsRunning reads status or state, defensively", () => {
	const entry = (raw: Record<string, unknown>) => ({ name: "dev-a", raw: { name: "dev-a", ...raw } });
	assert.equal(listedAsRunning(entry({ status: "running" })), true);
	assert.equal(listedAsRunning(entry({ state: "Running" })), true);
	assert.equal(listedAsRunning(entry({ status: "stopped" })), false);
	assert.equal(listedAsRunning(entry({ status: 1 })), false);
	assert.equal(listedAsRunning(entry({})), false);
	assert.equal(listedAsRunning(undefined), false);
});


test("settings: defaults, and a clear error for each bad value", () => {
	assert.deepEqual(readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "/tmp/ws/" }), { sbxPath: "sbx", workspacesRoot: "/tmp/ws", hostPort: 3000, idleMs: 15 * 60 * 1000 });
	assert.deepEqual(
		readDockerSandboxSettings({ SBX_PATH: "/usr/local/bin/sbx", DOCKER_SANDBOX_WORKSPACES: "/w", DOCKER_SANDBOX_HOST_PORT: "4000", DOCKER_SANDBOX_IDLE_MS: "1000" }),
		{ sbxPath: "/usr/local/bin/sbx", workspacesRoot: "/w", hostPort: 4000, idleMs: 1000 },
	);
	assert.throws(() => readDockerSandboxSettings({}), /DOCKER_SANDBOX_WORKSPACES is not set/);
	assert.throws(() => readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "rel/ws" }), /DOCKER_SANDBOX_WORKSPACES must be an absolute/);
	assert.throws(() => readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "/a b" }), /DOCKER_SANDBOX_WORKSPACES may not contain/);
	assert.throws(() => readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "/a:ro" }), /DOCKER_SANDBOX_WORKSPACES may not contain/);
	assert.throws(() => readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "/" }), /root folder/);
	assert.throws(() => readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "/w", DOCKER_SANDBOX_HOST_PORT: "abc" }), /DOCKER_SANDBOX_HOST_PORT/);
	assert.throws(() => readDockerSandboxSettings({ DOCKER_SANDBOX_WORKSPACES: "/w", DOCKER_SANDBOX_IDLE_MS: "-5" }), /DOCKER_SANDBOX_IDLE_MS/);
});



test("a file written to the working copy lands in its folder on this machine, with no sbx call", async () => {
	const { provider, calls, root } = await setup();
	const sandbox = await provider.open("site");
	const before = calls.length;
	await sandbox.writeFiles([{ path: `${APP_DIR}/src/page.tsx`, content: "hello" }]);
	assert.equal(calls.length, before);
	assert.equal(await readFile(path.join(root, "dev-site", "app", "src", "page.tsx"), "utf8"), "hello");
	await assert.rejects(sandbox.writeFiles([{ path: `${APP_DIR}/../escape.txt`, content: "x" }]));
});


test("the idle timer leaves a sandbox alone while a command is still running in it", async () => {
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const { provider, calls } = await setup(
		{ answer: (args) => (args.includes("long-run") ? held.then(() => ({ exitCode: 0, stdout: "", stderr: "" })) : undefined) },
		{ idleMs: 60 },
	);
	const sandbox = await provider.open("busy");
	const run = sandbox.runCommand({ cmd: "long-run" });
	await new Promise((resolve) => setTimeout(resolve, 250));
	assert.equal(named(calls, "stop").length, 0, "not stopped mid-command");
	release();
	await run;
	await new Promise((resolve) => setTimeout(resolve, 250));
	assert.equal(named(calls, "stop").length, 1, "stopped once nothing is running");
});



test("sbx is started without any model credential from the app's own environment", () => {
	const env = sbxEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "x", SANDBOX_ANTHROPIC_API_KEY: "x", ANTHROPIC_AUTH_TOKEN: "x", CLAUDE_CODE_OAUTH_TOKEN: "x", HOME: "/h" });
	assert.deepEqual(env, { PATH: "/bin", HOME: "/h" });
});
