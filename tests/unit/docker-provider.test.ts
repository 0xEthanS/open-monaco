// @/tests/unit/docker-provider.test.ts
//
// The plain Docker provider's logic (services/harness/providers/docker/
// core.ts) with a fake docker: the fake records every argument array (and
// the env and stdin each call was given) and answers from a small pretend
// set of containers, networks and volumes. Nothing here runs `docker`.
// Workspaces go in a temporary folder; settings are passed in, never read
// from the environment, except the model key, which core.ts reads from
// process.env at the one moment it starts a proxy: a recognisable fake value
// is set for that, and every recorded call is scanned for it.
//
// The proxy and image values (providers/docker/proxy.ts and image.ts) are
// NOT imported: a small stand-in (standIn below) is handed to the factory,
// so these tests do not depend on those files.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, test } from "node:test";

import { APP_DIR, HOME_DIR, NEXT_PORT, OPENCODE_PORT, PREVIEW_PORT, TOOLS_DIR } from "../../services/harness/config";
import { hostPortsFor } from "../../services/harness/providers/docker-sandboxes/core";
import { makeSbxRunner, type SbxRunner, type SbxRunResult } from "../../services/harness/providers/docker-sandboxes/run";
import { AGENT_PIDS_LIMIT, BUILD_TIMEOUT_MS, COMMAND_TIMEOUT_MS, type DockerProviderDeps, FORWARDED_PORTS, forwardsFor, makeDockerProvider, newDockerProcessState } from "../../services/harness/providers/docker/core";
import { agentRunArgs, assertMountPath, assertNonRootUser, execArgs, LABEL_FORWARDS, LABEL_OWNER, LABEL_PROJECT, LABEL_ROLE, namesFor, networkConnectArgs, OWNER_VALUE, parseJsonLines, proxyRunArgs } from "../../services/harness/providers/docker/docker";
import { type DockerSettings, readDockerSettings } from "../../services/harness/providers/docker/settings";






// ============================================
// The stand-in for proxy.ts and image.ts
// ============================================
const KEY_ENV = "UPSTREAM_ANTHROPIC_KEY";
const TOKEN_ENV = "SANDBOX_TOKEN";
const HOST_PORT_ENV = "HOST_APP_PORT";
const AGENT_ENV = "AGENT_CONTAINER";
const FORWARD_PORTS_ENV = "FORWARD_PORTS";
const ADMIN_ENV = "PROXY_ADMIN_SECRET";
const ADMIN_SCRIPT = "// the admin client\n";
const FAKE_KEY = "sk-ant-FAKE-KEY-never-in-an-argument-7c1d";
const GITHUB_SHAPED = /gh[pousr]_|github_pat_/;


type Mint = { repoName: string; write: boolean };


function standIn(options: { appReady?: boolean; tokenLifeMs?: number } = {}): DockerProviderDeps & { tokens: string[]; adminSecrets: string[]; mints: Mint[]; githubTokens: string[]; appReady: boolean } {
	const tokens: string[] = [];
	const adminSecrets: string[] = [];
	const mints: Mint[] = [];
	const githubTokens: string[] = [];
	const deps = {
		tokens,
		adminSecrets,
		mints,
		githubTokens,
		appReady: options.appReady ?? true,
		agentImage: "harness-agent:test",
		agentDockerfile: "FROM node:22-bookworm-slim\nUSER 1000\n",
		agentUser: "1000:1000",
		agentHome: HOME_DIR,
		proxyImage: "node:22-alpine",
		proxyPort: 8080,
		proxyScriptPath: "/proxy/proxy.mjs",
		proxyScript: "// the proxy\n",
		proxyKeyEnv: KEY_ENV,
		proxyTokenEnv: TOKEN_ENV,
		proxyHostPortEnv: HOST_PORT_ENV,
		proxyAgentEnv: AGENT_ENV,
		proxyForwardPortsEnv: FORWARD_PORTS_ENV,
		proxyAdminSecretEnv: ADMIN_ENV,
		proxyAdminScript: ADMIN_SCRIPT,
		newSandboxToken: () => {
			const token = `tok-${tokens.length + 1}`;
			tokens.push(token);
			return token;
		},
		newAdminSecret: () => {
			const secret = `adm-${adminSecrets.length + 1}`;
			adminSecrets.push(secret);
			return secret;
		},
		agentEnv: (proxyName: string, token: string) => ({
			ANTHROPIC_BASE_URL: `http://${proxyName}:8080`,
			ANTHROPIC_API_KEY: token,
			CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
			HTTPS_PROXY: `http://sandbox:${token}@${proxyName}:8080`,
			NO_PROXY: `${proxyName},localhost,127.0.0.1`,
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: `url.http://sandbox:${token}@${proxyName}:8080/github/.insteadOf`,
			GIT_CONFIG_VALUE_0: "https://github.com/",
		}),
		proxyEnvNames: () => [KEY_ENV, TOKEN_ENV, ADMIN_ENV, HOST_PORT_ENV, AGENT_ENV, FORWARD_PORTS_ENV],
		githubOrg: "test-org",
		githubAppReady: () => deps.appReady,
		mintRepoToken: async ({ repoName, write }: Mint) => {
			mints.push({ repoName, write });
			// Recognisable, and GitHub-shaped (ghs_ is an installation token's prefix).
			const token = `ghs_FAKEgithubTOKEN${mints.length}${write ? "write" : "read"}`;
			githubTokens.push(token);
			return { token, expiresAt: Date.now() + (options.tokenLifeMs ?? 60 * 60 * 1000), write };
		},
		sleep: async () => undefined,
	};
	return deps;
}


const basicOf = (token: string) => Buffer.from(`x-access-token:${token}`).toString("base64");






// ============================================
// A pretend docker
// ============================================
type Call = { args: string[]; timeoutMs: number; env?: Record<string, string>; stdin?: string };
type Thing = { state: string; labels: Record<string, string> };


function labelsOf(args: string[]): Record<string, string> {
	const labels: Record<string, string> = {};
	args.forEach((arg, i) => {
		if (arg === "--label") {
			const [k, ...v] = args[i + 1].split("=");
			labels[k] = v.join("=");
		}
	});
	return labels;
}


function fakeDocker(options: { daemonDown?: boolean; imagePresent?: boolean; ignoreFilters?: boolean; answer?: (args: string[]) => SbxRunResult | Promise<SbxRunResult> | undefined } = {}) {
	const calls: Call[] = [];
	const containers = new Map<string, Thing>();
	const networks = new Map<string, Thing>();
	const volumes = new Map<string, Thing>();
	// What each pretend proxy holds for its GitHub route: emptied whenever
	// the container is run, started, stopped or removed, as a real one's
	// memory is.
	const proxyGithub = new Map<string, { repo: string; allowPush: boolean; expiresAt: string | null; loaded: boolean; basic: string }>();
	let imagePresent = options.imagePresent ?? true;
	const ok = (stdout = ""): SbxRunResult => ({ exitCode: 0, stdout, stderr: "" });
	const fail = (stderr: string, exitCode = 1): SbxRunResult => ({ exitCode, stdout: "", stderr });

	const filtered = (args: string[], things: Map<string, Thing>, nameKey: "Names" | "Name") => {
		const wanted = args.flatMap((a, i) => (a === "--filter" ? [args[i + 1].replace(/^label=/, "")] : []));
		return [...things].filter(([, t]) => options.ignoreFilters || wanted.every((w) => {
			const [k, v] = w.split("=");
			return t.labels[k] === v;
		})).map(([name, t]) => JSON.stringify({ [nameKey]: name, State: t.state, Labels: Object.entries(t.labels).map(([k, v]) => `${k}=${v}`).join(",") })).join("\n");
	};

	const runner: SbxRunner = {
		async run(args, { timeoutMs, env, stdin }) {
			calls.push({ args, timeoutMs, env, stdin });
			const custom = await options.answer?.(args);
			if (custom) {
				return custom;
			}
			const [a, b] = args;
			if (a === "version") {
				return options.daemonDown ? { exitCode: 1, stdout: '{"Client":{},"Server":null}', stderr: "Cannot connect to the Docker daemon" } : ok('{"Client":{},"Server":{"Version":"27.3.1"}}');
			}
			if (a === "image" && b === "inspect") {
				return imagePresent ? ok("sha256:abc") : fail("No such image");
			}
			if (a === "build") {
				imagePresent = true;
				return ok();
			}
			if (a === "ps") {
				return ok(filtered(args, containers, "Names"));
			}
			if ((a === "network" || a === "volume") && b === "ls") {
				return ok(filtered(args, a === "network" ? networks : volumes, "Name"));
			}
			if (a === "network" && b === "create") {
				networks.set(args[args.length - 1], { state: "", labels: labelsOf(args) });
				return ok();
			}
			if (a === "network" && b === "rm") {
				networks.delete(args[2]);
				return ok();
			}
			if (a === "volume" && b === "create") {
				volumes.set(args[args.length - 1], { state: "", labels: labelsOf(args) });
				return ok();
			}
			if (a === "volume" && b === "rm") {
				for (const name of args.slice(3)) {
					volumes.delete(name);
				}
				return ok();
			}
			if (a === "run") {
				const name = args[args.indexOf("--name") + 1];
				if (containers.has(name)) {
					return fail("Conflict. The container name is already in use", 125);
				}
				containers.set(name, { state: "running", labels: labelsOf(args) });
				proxyGithub.delete(name);
				return ok("containerid\n");
			}
			if (a === "start" || a === "stop") {
				for (const name of args.slice(1)) {
					const thing = containers.get(name);
					if (thing) {
						thing.state = a === "start" ? "running" : "exited";
					}
					proxyGithub.delete(name);
				}
				return ok();
			}
			if (a === "rm") {
				for (const name of args.slice(2)) {
					containers.delete(name);
					proxyGithub.delete(name);
				}
				return ok();
			}
			// The admin client: `exec [--interactive] <proxy> node -e <script> post|get`.
			if (a === "exec" && args.includes("-e") && args[args.indexOf("-e") - 1] === "node") {
				const container = args[args.indexOf("node") - 1];
				const mode = args[args.length - 1];
				if (mode === "post") {
					const body = JSON.parse(stdin ?? "{}");
					proxyGithub.set(container, { repo: body.repo, allowPush: body.allowPush, expiresAt: body.expiresAt, loaded: true, basic: body.basic });
					return ok("200");
				}
				const held = proxyGithub.get(container);
				return ok(`200\n${JSON.stringify(held ? { repo: held.repo, allowPush: held.allowPush, expiresAt: held.expiresAt, loaded: true } : { repo: null, allowPush: false, expiresAt: null, loaded: false })}`);
			}
			if (a === "exec" && args.includes("wget")) {
				return ok("ok");
			}
			return ok();
		},
		start() {
			throw new Error("the plain Docker provider holds no long-running child");
		},
	};

	return { runner, calls, containers, networks, volumes, proxyGithub };
}






// ============================================
// Setup
// ============================================
const roots: string[] = [];
const keyBefore = process.env.SANDBOX_ANTHROPIC_API_KEY;

before(() => {
	process.env.SANDBOX_ANTHROPIC_API_KEY = FAKE_KEY;
});

afterEach(() => {
	process.env.SANDBOX_ANTHROPIC_API_KEY = FAKE_KEY;
});

after(async () => {
	if (keyBefore === undefined) {
		delete process.env.SANDBOX_ANTHROPIC_API_KEY;
	} else {
		process.env.SANDBOX_ANTHROPIC_API_KEY = keyBefore;
	}
	await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});


async function setup(fakeOptions: Parameters<typeof fakeDocker>[0] = {}, overrides: Partial<DockerSettings> = {}, depsOptions: Parameters<typeof standIn>[0] = {}) {
	const root = await mkdtemp(path.join(os.tmpdir(), "docker-provider-"));
	roots.push(root);
	const settings: DockerSettings = { dockerPath: "/usr/local/bin/docker", workspacesRoot: root, hostPort: 3000, idleMs: 60 * 60 * 1000, memory: "4g", cpus: "2", keyEnvName: "SANDBOX_ANTHROPIC_API_KEY", githubTokenEnvName: null, ...overrides };
	const fake = fakeDocker(fakeOptions);
	const deps = standIn(depsOptions);
	return { ...fake, root, settings, deps, provider: makeDockerProvider(fake.runner, settings, deps) };
}


const verb = (call: Call) => (["network", "volume", "image"].includes(call.args[0]) ? `${call.args[0]} ${call.args[1]}` : call.args[0]);
const runsOf = (calls: Call[], role: string) => calls.filter((c) => c.args[0] === "run" && c.args.includes(`${LABEL_ROLE}=${role}`));
const envOf = (args: string[]) => args.flatMap((a, i) => (a === "--env" ? [args[i + 1]] : []));
const networksOf = (args: string[]) => args.flatMap((a, i) => (a === "--network" || a === "--net" ? [args[i + 1]] : []));
const publishedOf = (args: string[]) => args.flatMap((a, i) => (a === "--publish" || a === "-p" ? [args[i + 1]] : []));
const adminCalls = (calls: Call[], mode: "post" | "get") => calls.filter((c) => c.args[0] === "exec" && c.args.includes(ADMIN_SCRIPT) && c.args[c.args.length - 1] === mode);
const deliverArgs = (proxy: string) => ["exec", "--interactive", proxy, "node", "-e", ADMIN_SCRIPT, "post"];






////////////////////////////////////////////////////////////////////////////
// The daemon and the image
////////////////////////////////////////////////////////////////////////////


test("a daemon that cannot be reached: one clear error naming DOCKER_PATH, nothing else run", async () => {
	const { provider, calls } = await setup({ daemonDown: true });
	await assert.rejects(provider.open("site"), (error: Error) => {
		assert.match(error.message, /Docker is not running or not installed; set DOCKER_PATH/);
		assert.match(error.message, /\/usr\/local\/bin\/docker/);
		return true;
	});
	assert.deepEqual(calls.map((c) => c.args), [["version", "--format", "{{json .}}"]]);
});


test("the agent image is built from the Dockerfile on stdin when missing, once, with the long limit", async () => {
	const { provider, calls, deps } = await setup({ imagePresent: false });
	await provider.open("site");
	await provider.open("site");
	const builds = calls.filter((c) => c.args[0] === "build");
	assert.equal(builds.length, 1);
	assert.deepEqual(builds[0].args, ["build", "--tag", "harness-agent:test", "--label", `${LABEL_OWNER}=${OWNER_VALUE}`, "--label", `${LABEL_ROLE}=image`, "-"]);
	assert.equal(builds[0].stdin, deps.agentDockerfile);
	assert.equal(builds[0].timeoutMs, BUILD_TIMEOUT_MS);
	assert.equal(BUILD_TIMEOUT_MS, 15 * 60 * 1000);

	const present = await setup();
	await present.provider.open("site");
	assert.equal(present.calls.filter((c) => c.args[0] === "build").length, 0);
});






////////////////////////////////////////////////////////////////////////////
// Opening
////////////////////////////////////////////////////////////////////////////


test("open makes network, then proxy, then agent, once; the next open reuses them", async () => {
	const { provider, calls, root } = await setup();
	const first = await provider.open("My_Site");
	assert.equal(first.name, "dev-my-site");
	assert.equal(first.start, "fresh");
	assert.ok((await stat(path.join(root, "dev-my-site", "app"))).isDirectory());

	const order = calls.map(verb).filter((v) => !["version", "image inspect", "ps", "network ls"].includes(v));
	// The last exec hands the new proxy its GitHub credential.
	assert.deepEqual(order, ["network create", "run", "network connect", "exec", "volume create", "volume create", "run", "exec"]);
	assert.deepEqual(calls[calls.length - 1].args, deliverArgs("dev-my-site-proxy"));
	assert.equal(runsOf(calls, "proxy").length, 1);
	assert.equal(runsOf(calls, "agent").length, 1);
	assert.ok(calls.findIndex((c) => runsOf([c], "proxy").length) < calls.findIndex((c) => runsOf([c], "agent").length), "proxy before agent");
	// Started on the default bridge (its ports are published there), then
	// put on the internal network under its own name, then checked.
	assert.deepEqual(calls.find((c) => c.args[0] === "network" && c.args[1] === "connect")?.args, ["network", "connect", "--alias", "dev-my-site-proxy", "dev-my-site-net", "dev-my-site-proxy"]);
	assert.equal(networksOf(runsOf(calls, "proxy")[0].args).join(","), "bridge");
	assert.deepEqual(calls.find((c) => c.args[0] === "exec")?.args, ["exec", "dev-my-site-proxy", "wget", "-qO-", "http://127.0.0.1:8080/healthz"]);

	const before = calls.length;
	const second = await provider.open("My_Site");
	assert.equal(second.start, "running");
	assert.equal(calls.slice(before).filter((c) => ["run", "network create", "start", "rm"].includes(verb(c))).length, 0);
});


test("the agent's run carries every hardening flag, none of the forbidden ones, and only the internal network", async () => {
	const { provider, calls, root } = await setup({}, { memory: "3g", cpus: "1.5" });
	await provider.open("site");
	const args = runsOf(calls, "agent")[0].args;

	assert.deepEqual(args, [
		"run", "--detach",
		"--name", "dev-site",
		"--label", `${LABEL_OWNER}=${OWNER_VALUE}`, "--label", `${LABEL_PROJECT}=dev-site`, "--label", `${LABEL_ROLE}=agent`,
		"--init",
		"--restart", "no",
		"--user", "1000:1000",
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--pids-limit", String(AGENT_PIDS_LIMIT),
		"--memory", "3g",
		"--cpus", "1.5",
		"--network", "dev-site-net",
		"--mount", `type=bind,src=${path.join(root, "dev-site", "app")},dst=${APP_DIR}`,
		"--mount", `type=volume,src=dev-site-tools,dst=${TOOLS_DIR}`,
		"--mount", `type=volume,src=dev-site-home,dst=${HOME_DIR}`,
		"--workdir", APP_DIR,
		"--env", "ANTHROPIC_BASE_URL=http://dev-site-proxy:8080",
		"--env", "ANTHROPIC_API_KEY=tok-1",
		"--env", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
		"--env", "HTTPS_PROXY=http://sandbox:tok-1@dev-site-proxy:8080",
		"--env", "NO_PROXY=dev-site-proxy,localhost,127.0.0.1",
		"--env", "GIT_CONFIG_COUNT=1",
		"--env", "GIT_CONFIG_KEY_0=url.http://sandbox:tok-1@dev-site-proxy:8080/github/.insteadOf",
		"--env", "GIT_CONFIG_VALUE_0=https://github.com/",
		"--env", `HOME=${HOME_DIR}`,
		"harness-agent:test",
		"sleep", "infinity",
	]);

	for (const forbidden of ["--privileged", "--cap-add", "-p", "--publish", "--publish-all", "-P", "--device", "--pid", "--ipc", "--userns", "-v", "--volume", "--volumes-from"]) {
		assert.ok(!args.includes(forbidden), `${forbidden} must not be given`);
	}
	assert.ok(!args.some((a) => a.includes("docker.sock")), "no docker socket");
	const networks = args.flatMap((a, i) => (a === "--network" || a === "--net" ? [args[i + 1]] : []));
	assert.deepEqual(networks, ["dev-site-net"], "the internal network only");
	assert.ok(!args.some((a) => a.startsWith("--network=") || a.startsWith("--publish=") || /^-p./.test(a)));
	assert.deepEqual(publishedOf(args), [], "no published port on the agent");
	// The network it is on was made --internal.
	assert.ok(calls.find((c) => c.args[0] === "network" && c.args[1] === "create")?.args.includes("--internal"));
	// Never connected to anything else afterwards.
	assert.ok(!calls.some((c) => c.args[0] === "network" && c.args[1] === "connect" && c.args[3] === "dev-site"));
});


test("the proxy's run: hardened, on the bridge with its ports published on 127.0.0.1, the script read-only, and the key passed bare", async () => {
	const { provider, calls, root } = await setup({}, { hostPort: 3456 });
	await provider.open("site");
	const proxy = runsOf(calls, "proxy");
	assert.equal(proxy.length, 1);
	const ports = hostPortsFor("dev-site", [PREVIEW_PORT, OPENCODE_PORT]);
	const preview = ports.get(PREVIEW_PORT) as number;
	const opencode = ports.get(OPENCODE_PORT) as number;
	assert.deepEqual(proxy[0].args, [
		"run", "--detach",
		"--name", "dev-site-proxy",
		"--label", `${LABEL_OWNER}=${OWNER_VALUE}`, "--label", `${LABEL_PROJECT}=dev-site`, "--label", `${LABEL_ROLE}=proxy`,
		"--label", `${LABEL_FORWARDS}=${PREVIEW_PORT}:${preview};${OPENCODE_PORT}:${opencode}`,
		"--init",
		"--restart", "no",
		"--read-only",
		"--user", "node",
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--pids-limit", "64",
		"--memory", "256m",
		"--network", "bridge",
		"--publish", `127.0.0.1:${preview}:${PREVIEW_PORT}`,
		"--publish", `127.0.0.1:${opencode}:${OPENCODE_PORT}`,
		"--add-host", "host.docker.internal:host-gateway",
		"--mount", `type=bind,src=${path.join(root, "dev-site", "proxy", "proxy.mjs")},dst=/proxy/proxy.mjs,readonly`,
		"--env", "SANDBOX_TOKEN=tok-1",
		"--env", "PROXY_ADMIN_SECRET=adm-1",
		"--env", "HOST_APP_PORT=3456",
		"--env", "AGENT_CONTAINER=dev-site",
		"--env", `FORWARD_PORTS=${PREVIEW_PORT},${OPENCODE_PORT}`,
		"--env", "UPSTREAM_ANTHROPIC_KEY",
		"node:22-alpine",
		"node", "/proxy/proxy.mjs",
	]);
	// The script is on this machine, beside the working copy, not in it.
	assert.equal(await readFile(path.join(root, "dev-site", "proxy", "proxy.mjs"), "utf8"), "// the proxy\n");
});


test("the real key's value is in no argument and no stdin of any call, only in the env of the one proxy run", async () => {
	const { provider, calls } = await setup();
	const sandbox = await provider.open("site");
	await sandbox.runCommand({ cmd: "env" });
	await sandbox.startCommand({ cmd: "next", args: ["dev"] });
	await sandbox.writeFiles([{ path: `${APP_DIR}/a.txt`, content: "a" }, { path: `${TOOLS_DIR}/b.txt`, content: "b" }]);
	await provider.keepAlive("site");
	await sandbox.stop();
	await provider.open("site");
	await provider.inspectRunning("dev-site", "echo");
	await provider.remove("site");
	await provider.open("site");

	const withKey: Call[] = [];
	for (const call of calls) {
		for (const arg of call.args) {
			assert.ok(!arg.includes(FAKE_KEY), `the key is in an argument of: ${call.args.slice(0, 2).join(" ")}`);
		}
		assert.ok(!(call.stdin ?? "").includes(FAKE_KEY));
		if (Object.values(call.env ?? {}).some((v) => v.includes(FAKE_KEY))) {
			withKey.push(call);
		}
	}
	// Two proxies were made (before and after the remove): each run, and nothing else, had it.
	assert.equal(withKey.length, 2);
	for (const call of withKey) {
		assert.ok(runsOf([call], "proxy").length === 1);
		assert.deepEqual(call.env, { [KEY_ENV]: FAKE_KEY });
		assert.ok(envOf(call.args).includes(KEY_ENV), "--env UPSTREAM_ANTHROPIC_KEY, bare");
		assert.ok(!envOf(call.args).some((e) => e.startsWith(`${KEY_ENV}=`)));
	}
});


test("the agent's env has the token and the proxy's address, and nothing key-shaped", async () => {
	const { provider, calls } = await setup();
	await provider.open("site");
	const env = envOf(runsOf(calls, "agent")[0].args);
	assert.ok(env.includes("ANTHROPIC_API_KEY=tok-1"));
	assert.ok(env.includes("ANTHROPIC_BASE_URL=http://dev-site-proxy:8080"));
	assert.ok(!env.some((e) => e.startsWith(`${KEY_ENV}`) || e.startsWith("ANTHROPIC_AUTH_TOKEN") || e.startsWith("SANDBOX_ANTHROPIC") || e.startsWith(TOKEN_ENV)));
	assert.ok(!env.some((e) => /sk-ant/.test(e)));
	// The tunnel proxy carries the token, and plain HTTP has no proxy at all.
	assert.ok(env.includes("HTTPS_PROXY=http://sandbox:tok-1@dev-site-proxy:8080"));
	assert.ok(env.some((e) => e.startsWith("NO_PROXY=dev-site-proxy,")));
	assert.ok(!env.some((e) => /^http_proxy=/i.test(e)));
	assert.equal(runsOf(calls, "agent")[0].env, undefined, "the agent's run is given no extra environment");
	// The proxy's token is the agent's.
	assert.ok(envOf(runsOf(calls, "proxy")[0].args).includes(`${TOKEN_ENV}=tok-1`));
});


test("a recreated agent gets a new token, and its proxy is recreated with it", async () => {
	const { provider, calls, containers, root } = await setup();
	await provider.open("site");
	await writeFile(path.join(root, "dev-site", "app", "package.json"), "{}");

	// The agent container went away (removed by hand, say).
	containers.delete("dev-site");
	const before = calls.length;
	const again = await provider.open("site");
	assert.equal(again.start, "restored", "its working copy folder was there");
	const later = calls.slice(before);
	assert.deepEqual(later.find((c) => c.args[0] === "rm")?.args, ["rm", "--force", "dev-site-proxy"]);
	assert.ok(envOf(runsOf(later, "proxy")[0].args).includes(`${TOKEN_ENV}=tok-2`));
	assert.ok(envOf(runsOf(later, "agent")[0].args).includes("ANTHROPIC_API_KEY=tok-2"));

	// The proxy went away instead: the agent is made anew too, with a third token.
	containers.delete("dev-site-proxy");
	const mark = calls.length;
	await provider.open("site");
	const last = calls.slice(mark);
	assert.deepEqual(last.find((c) => c.args[0] === "rm")?.args, ["rm", "--force", "dev-site"]);
	assert.ok(envOf(runsOf(last, "proxy")[0].args).includes(`${TOKEN_ENV}=tok-3`));
	assert.ok(envOf(runsOf(last, "agent")[0].args).includes("ANTHROPIC_API_KEY=tok-3"));
});


test("stopped containers are started again, proxy first, with no new token", async () => {
	const { provider, calls, deps } = await setup();
	const sandbox = await provider.open("site");
	await sandbox.stop();
	const before = calls.length;
	const again = await provider.open("site");
	assert.equal(again.start, "restored");
	const later = calls.slice(before).filter((c) => ["start", "run", "exec"].includes(c.args[0]));
	assert.deepEqual(later.map((c) => c.args), [
		["start", "dev-site-proxy"],
		["exec", "dev-site-proxy", "wget", "-qO-", "http://127.0.0.1:8080/healthz"],
		["start", "dev-site"],
		// The started proxy remembers no GitHub credential: it is given one again.
		deliverArgs("dev-site-proxy"),
	]);
	assert.deepEqual(deps.tokens, ["tok-1"]);
	assert.deepEqual(deps.adminSecrets, ["adm-1"], "the same proxy, the same admin secret");
});


test("start: restored when the working copy was there, lost only with earlier work and nothing left", async () => {
	const b = await setup();
	await mkdir(path.join(b.root, "dev-folder", "app"), { recursive: true });
	await writeFile(path.join(b.root, "dev-folder", "app", "package.json"), "{}");
	assert.equal((await b.provider.open("folder")).start, "restored");

	const e = await setup();
	await mkdir(path.join(e.root, "dev-empty", "app"), { recursive: true });
	assert.equal((await e.provider.open("empty")).start, "fresh");

	const c = await setup();
	assert.equal((await c.provider.open("gone", { checkpointImageId: "host-workspace:dev-gone" })).start, "lost");
	const d = await setup();
	assert.equal((await d.provider.open("gone", { checkpointImageId: "host-workspace:dev-gone", expectFresh: true })).start, "fresh");
});


test("a proxy that never answers /healthz stops the open with a clear error", async () => {
	const { provider, calls } = await setup({ answer: (args) => (args.includes("wget") ? { exitCode: 1, stdout: "", stderr: "connection refused" } : undefined) });
	await assert.rejects(provider.open("site"), /did not answer \/healthz.*connection refused/);
	assert.equal(runsOf(calls, "agent").length, 0, "no agent without a working proxy");
});


test("a key variable emptied after start-up: the open stops before any proxy is run, naming only the variable", async () => {
	const { provider, calls } = await setup();
	process.env.SANDBOX_ANTHROPIC_API_KEY = "";
	await assert.rejects(provider.open("site"), /SANDBOX_ANTHROPIC_API_KEY is no longer set/);
	assert.equal(runsOf(calls, "proxy").length, 0);
});






////////////////////////////////////////////////////////////////////////////
// Commands and files
////////////////////////////////////////////////////////////////////////////


test("runCommand is docker exec with --workdir and --env, the ten-minute limit, and its output", async () => {
	const { provider, calls } = await setup({ answer: (args) => (args.includes("echo") ? { exitCode: 3, stdout: "out", stderr: "err" } : undefined) });
	const sandbox = await provider.open("site");
	const result = await sandbox.runCommand({ cmd: "echo", args: ["a b", "--x"], cwd: APP_DIR, env: { A: "1" } });
	assert.equal(result.exitCode, 3);
	assert.equal(await result.stdout(), "out");
	assert.equal(await result.stderr(), "err");
	const call = calls.find((c) => c.args.includes("echo"));
	assert.deepEqual(call?.args, ["exec", "--workdir", APP_DIR, "--env", "A=1", "dev-site", "echo", "a b", "--x"]);
	assert.equal(call?.timeoutMs, COMMAND_TIMEOUT_MS);
});


test("a model key, or the proxy's own variables, are refused on their way into the agent container", async () => {
	const { provider, calls } = await setup();
	const sandbox = await provider.open("site");
	const before = calls.length;
	for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", KEY_ENV, TOKEN_ENV]) {
		await assert.rejects(sandbox.runCommand({ cmd: "env", env: { [name]: "sk-ant-secret-value" } }), (error: Error) => {
			assert.match(error.message, new RegExp(name));
			assert.ok(!error.message.includes("sk-ant-secret-value"));
			return true;
		});
		await assert.rejects(sandbox.startCommand({ cmd: "env", env: { [name]: "x" } }));
	}
	assert.equal(calls.length, before, "nothing was run");
});


test("startCommand is a detached exec: nothing is held in this process", async () => {
	const { provider, calls } = await setup();
	const sandbox = await provider.open("site");
	await sandbox.startCommand({ cmd: "next", args: ["dev"], cwd: APP_DIR });
	assert.deepEqual(calls[calls.length - 1].args, ["exec", "--detach", "--workdir", APP_DIR, "dev-site", "next", "dev"]);
});


test("writeFiles: APP_DIR lands in the host folder with no docker call; elsewhere goes through exec", async () => {
	const { provider, calls, root } = await setup();
	const sandbox = await provider.open("site");
	const before = calls.length;
	await sandbox.writeFiles([
		{ path: `${APP_DIR}/src/page.tsx`, content: "hello" },
		{ path: `${APP_DIR}/bytes.bin`, content: new Uint8Array([1, 2, 3]) },
	]);
	assert.equal(calls.length, before);
	assert.equal(await readFile(path.join(root, "dev-site", "app", "src", "page.tsx"), "utf8"), "hello");
	assert.deepEqual([...(await readFile(path.join(root, "dev-site", "app", "bytes.bin")))], [1, 2, 3]);

	// Outside the working copy: mkdir, base64 pieces as arguments, then mv, in the container.
	const big = "x".repeat(200 * 1024);
	await sandbox.writeFiles([{ path: `${TOOLS_DIR}/big.txt`, content: big }]);
	const writes = calls.slice(before).map((c) => c.args.slice(c.args.indexOf("dev-site") + 1));
	assert.deepEqual(writes[0], ["mkdir", "-p", TOOLS_DIR]);
	const pieces = writes.filter((w) => w[0] === "sh");
	assert.ok(pieces.length >= 2);
	assert.equal(pieces.map((w) => w[4]).join(""), Buffer.from(big).toString("base64"));
	assert.equal(writes[writes.length - 1][0], "mv");
	assert.equal(writes[writes.length - 1][3], `${TOOLS_DIR}/big.txt`);

	// A host path that is not under APP_DIR is never written on the host.
	const hostPath = path.join(root, "dev-site", "proxy", "proxy.mjs");
	await sandbox.writeFiles([{ path: hostPath, content: "evil" }]);
	assert.equal(await readFile(hostPath, "utf8"), "// the proxy\n");
});


test("a private file (a tool server's token) goes on stdin of one exec, never in an argument; never into the working copy", async () => {
	const { provider, calls, root } = await setup();
	const sandbox = await provider.open("site");
	const before = calls.length;
	const secret = '{"mcpServers":{"s":{"headers":{"Authorization":"Bearer PRIVATE-VALUE-123"}}}}';
	await sandbox.writeFiles([{ path: `${HOME_DIR}/.harness-tool-servers.json`, content: secret, private: true }]);
	const made = calls.slice(before);
	assert.equal(made.length, 1);
	assert.deepEqual(made[0].args.slice(0, 3), ["exec", "--interactive", "dev-site"]);
	assert.equal(made[0].args[3], "sh");
	assert.match(made[0].args[5], /^umask 077 && /);
	assert.equal(made[0].args[7], `${HOME_DIR}/.harness-tool-servers.json`);
	assert.equal(Buffer.from(made[0].stdin ?? "", "base64").toString("utf8"), secret);
	const base64 = Buffer.from(secret).toString("base64");
	assert.ok(!made[0].args.some((arg) => arg.includes("PRIVATE-VALUE") || arg.includes(base64)));

	await assert.rejects(sandbox.writeFiles([{ path: `${APP_DIR}/mcp.json`, content: secret, private: true }]), /never written into the working copy/);
	assert.ok(!existsSync(path.join(root, "dev-site", "app", "mcp.json")));
});


test("hostApp: the proxy's /host route with the container's own token as x-api-key; nothing that is not token-shaped is handed on", async () => {
	const TOKEN = "sbxtok_" + "a".repeat(43);
	let answerToken = TOKEN;
	const { provider, calls } = await setup({
		answer: (args) => (args[0] === "exec" && args.includes("printenv") ? { exitCode: 0, stdout: `${answerToken}\n`, stderr: "" } : undefined),
	});
	const sandbox = await provider.open("site");

	// Without the route in the deps: no address.
	assert.equal(await sandbox.hostApp?.(), null);

	const withRoute = await setup({
		answer: (args) => (args[0] === "exec" && args.includes("printenv") ? { exitCode: 0, stdout: `${answerToken}\n`, stderr: "" } : undefined),
	});
	const deps = { ...withRoute.deps, hostRoute: { prefix: "/host/", tokenEnv: "ANTHROPIC_API_KEY", isToken: (value: string) => /^sbxtok_[A-Za-z0-9_-]{40,}$/.test(value) } };
	const routed = await makeDockerProvider(withRoute.runner, withRoute.settings, deps).open("site");
	assert.deepEqual(await routed.hostApp?.(), { url: "http://dev-site-proxy:8080/host", headers: { "x-api-key": TOKEN } });
	const read = withRoute.calls.filter((c) => c.args.includes("printenv")).at(-1);
	assert.deepEqual(read?.args, ["exec", "dev-site", "printenv", "ANTHROPIC_API_KEY"]);

	// A real key, or anything else not token-shaped: null, and never logged.
	for (const bad of [FAKE_KEY, "", "tok-1"]) {
		answerToken = bad;
		assert.equal(await routed.hostApp?.(), null, bad);
	}
	assert.ok(calls.every((c) => c.args.every((arg) => !arg.includes(TOKEN))));
});


test("writeFiles refuses escapes: .., a linked folder, a linked file, a relative path", async () => {
	const { provider, root } = await setup();
	const sandbox = await provider.open("site");
	const app = path.join(root, "dev-site", "app");
	const outside = await mkdtemp(path.join(os.tmpdir(), "docker-outside-"));
	roots.push(outside);

	await assert.rejects(sandbox.writeFiles([{ path: `${APP_DIR}/../escape.txt`, content: "x" }]), /\.\./);

	await symlink(outside, path.join(app, "link"));
	await assert.rejects(sandbox.writeFiles([{ path: `${APP_DIR}/link/x.txt`, content: "x" }]), /out of the working copy/);
	await assert.rejects(sandbox.writeFiles([{ path: `${APP_DIR}/link/new/deep/x.txt`, content: "x" }]), /out of the working copy/);
	await assert.rejects(stat(path.join(outside, "new")), "no folder made outside");

	await writeFile(path.join(outside, "target.txt"), "keep");
	await symlink(path.join(outside, "target.txt"), path.join(app, "file-link.txt"));
	await assert.rejects(sandbox.writeFiles([{ path: `${APP_DIR}/file-link.txt`, content: "x" }]), /link/);
	assert.equal(await readFile(path.join(outside, "target.txt"), "utf8"), "keep");

	await assert.rejects(sandbox.writeFiles([{ path: "relative.txt", content: "x" }]), /absolute/);
});


test("domain: the proxy's published loopback ports for the preview and opencode, and a throw for any other", async () => {
	const { provider } = await setup();
	const sandbox = await provider.open("site");
	const ports = hostPortsFor("dev-site", [PREVIEW_PORT, OPENCODE_PORT]);
	assert.equal(sandbox.domain(PREVIEW_PORT), `http://localhost:${ports.get(PREVIEW_PORT)}`);
	assert.equal(sandbox.domain(OPENCODE_PORT), `http://localhost:${ports.get(OPENCODE_PORT)}`);
	assert.deepEqual(FORWARDED_PORTS, [PREVIEW_PORT, OPENCODE_PORT]);
	for (const other of [NEXT_PORT, 8080, 22, 0]) {
		assert.throws(() => sandbox.domain(other), /not published/);
	}
	// The same sandbox, from running(), has the same addresses; another site has its own.
	assert.equal((await provider.running("site"))?.domain(PREVIEW_PORT), sandbox.domain(PREVIEW_PORT));
	const other = await provider.open("other");
	assert.notEqual(other.domain(PREVIEW_PORT), sandbox.domain(PREVIEW_PORT));
	for (const f of forwardsFor("dev-site")) {
		assert.ok(f.hostPort >= 41000 && f.hostPort <= 48999);
	}
});


test("a host port already in use: one plain error naming the port and the project, and no agent", async () => {
	const ports = hostPortsFor("dev-site", [PREVIEW_PORT, OPENCODE_PORT]);
	const taken = ports.get(OPENCODE_PORT) as number;
	const { provider, calls } = await setup({
		answer: (args) => (args[0] === "run" && args.includes(`${LABEL_ROLE}=proxy`)
			? { exitCode: 125, stdout: "", stderr: `docker: Error response from daemon: driver failed programming external connectivity on endpoint dev-site-proxy: Bind for 127.0.0.1:${taken} failed: port is already allocated.` }
			: undefined),
	});
	await assert.rejects(provider.open("site"), (error: Error) => {
		assert.match(error.message, new RegExp(`^Port ${taken} \\(for the sandbox's port ${OPENCODE_PORT}\\) on this machine is already in use, so the proxy for dev-site could not publish it`));
		assert.ok(!error.message.includes(FAKE_KEY));
		return true;
	});
	assert.equal(runsOf(calls, "agent").length, 0);

	// docker start of a stopped proxy can hit it too; a message naming no
	// port of ours names both.
	let failStart = false;
	const busy = await setup({ answer: (args) => (failStart && args[0] === "start" ? { exitCode: 1, stdout: "", stderr: "Ports are not available: exposing port TCP: listen tcp: bind: address already in use" } : undefined) });
	const sandbox = await busy.provider.open("site");
	await sandbox.stop();
	failStart = true;
	await assert.rejects(busy.provider.open("site"), new RegExp(`Port ${ports.get(PREVIEW_PORT)} .* or ${taken} .*already in use, so the proxy for dev-site`));
});


test("a proxy made without this version's port forwards is made anew, with a new agent", async () => {
	const { provider, calls, containers } = await setup();
	await provider.open("site");
	// As an older version left it: no forwards label.
	const old = containers.get("dev-site-proxy")!;
	delete old.labels[LABEL_FORWARDS];
	const before = calls.length;
	const again = await provider.open("site");
	assert.equal(again.start, "restored");
	const later = calls.slice(before);
	assert.deepEqual(later.filter((c) => c.args[0] === "rm").map((c) => c.args), [["rm", "--force", "dev-site-proxy"], ["rm", "--force", "dev-site"]]);
	assert.equal(runsOf(later, "proxy").length, 1);
	assert.equal(runsOf(later, "agent").length, 1);
	assert.ok(envOf(runsOf(later, "agent")[0].args).includes("ANTHROPIC_API_KEY=tok-2"));
	assert.equal(containers.get("dev-site-proxy")?.labels[LABEL_FORWARDS], forwardsFor("dev-site").map((f) => `${f.port}:${f.hostPort}`).join(";"));
});






////////////////////////////////////////////////////////////////////////////
// Stopping and removing
////////////////////////////////////////////////////////////////////////////


test("stop stops this project's two labelled containers, and keeps them", async () => {
	const { provider, calls, containers } = await setup();
	const sandbox = await provider.open("site");
	await provider.open("other");
	await sandbox.stop();
	assert.deepEqual(calls[calls.length - 1].args, ["stop", "dev-site", "dev-site-proxy"]);
	assert.equal(containers.get("dev-site")?.state, "exited");
	assert.equal(containers.get("dev-other")?.state, "running");
	assert.equal(await provider.running("site"), null);
});


test("stop and remove never touch an object without this harness's label and this project's name", async () => {
	// A docker that ignores the filters, with look-alikes that are not ours.
	const { provider, calls, containers, volumes, networks } = await setup({ ignoreFilters: true });
	containers.set("dev-site", { state: "running", labels: { other: "x" } });
	containers.set("dev-site-proxy", { state: "running", labels: { [LABEL_OWNER]: OWNER_VALUE, [LABEL_PROJECT]: "dev-other", [LABEL_ROLE]: "proxy" } });
	volumes.set("dev-site-home", { state: "", labels: {} });
	networks.set("dev-site-net", { state: "", labels: { [LABEL_OWNER]: "someone-else", [LABEL_PROJECT]: "dev-site" } });

	assert.equal(await provider.running("site"), null);
	assert.equal(await provider.inspectRunning("dev-site", "echo"), null);
	assert.deepEqual(await provider.remove("site"), { existed: false });
	for (const call of calls) {
		assert.ok(!["stop", "rm", "start"].includes(call.args[0]), `${call.args.join(" ")}`);
		assert.ok(!(call.args[1] === "rm"), `${call.args.join(" ")}`);
	}
	assert.ok(containers.has("dev-site") && containers.has("dev-site-proxy") && volumes.has("dev-site-home") && networks.has("dev-site-net"));
});


test("remove deletes the containers, volumes, network and only the site's folder inside the root", async () => {
	const { provider, calls, root, containers, volumes, networks } = await setup();
	await provider.open("site");
	await provider.open("other");
	const sibling = path.join(root, "keep-me");
	await mkdir(sibling);

	assert.deepEqual(await provider.remove("site"), { existed: true });
	assert.ok(calls.some((c) => c.args.join(" ") === "rm --force dev-site dev-site-proxy"));
	assert.ok(calls.some((c) => c.args.join(" ") === "volume rm --force dev-site-tools dev-site-home"));
	assert.ok(calls.some((c) => c.args.join(" ") === "network rm dev-site-net"));
	assert.deepEqual([...containers.keys()].sort(), ["dev-other", "dev-other-proxy"]);
	assert.deepEqual([...volumes.keys()].sort(), ["dev-other-home", "dev-other-tools"]);
	assert.deepEqual([...networks.keys()], ["dev-other-net"]);
	await assert.rejects(stat(path.join(root, "dev-site")));
	assert.ok((await stat(sibling)).isDirectory());
	assert.ok((await stat(path.join(root, "dev-other", "app"))).isDirectory());

	assert.deepEqual(await provider.remove("never-made"), { existed: false });
});






////////////////////////////////////////////////////////////////////////////
// The rest of the interface
////////////////////////////////////////////////////////////////////////////


test("running and keepAlive only list: never create or start anything", async () => {
	const { provider, calls } = await setup();
	assert.equal(await provider.running("site"), null);
	assert.deepEqual(await provider.keepAlive("site"), { running: false });
	assert.deepEqual([...new Set(calls.map(verb))], ["version", "image inspect", "ps"]);

	await provider.open("site");
	assert.equal((await provider.running("site"))?.start, "running");
	assert.deepEqual(await provider.keepAlive("site"), { running: true });
});


test("the idle timer stops a site nothing uses, and a heartbeat holds it off", async () => {
	const { provider, calls } = await setup({}, { idleMs: 80 });
	await provider.open("busy");
	await provider.open("idle");

	const beat = setInterval(() => {
		provider.keepAlive("busy").catch(() => undefined);
	}, 20);
	await new Promise((resolve) => setTimeout(resolve, 300));
	clearInterval(beat);

	const stops = calls.filter((c) => c.args[0] === "stop").map((c) => c.args.slice(1).join(" "));
	assert.ok(stops.includes("dev-idle dev-idle-proxy"));
	assert.ok(!stops.some((s) => s.includes("dev-busy")));

	await provider.remove("busy");
});


// `next dev` loads the provider's module again after an edit, so the app can
// hold two providers at once. They must share one set of idle timers, or the
// first one's timer stops a site only the second one is seen using.
test("two providers in one process share the idle timer when given the same process state", async () => {
	for (const shared of [true, false]) {
		const { runner, calls, settings, deps } = await setup({}, { idleMs: 80 });
		const processState = shared ? newDockerProcessState() : undefined;
		const first = makeDockerProvider(runner, settings, { ...deps, processState });
		const second = makeDockerProvider(runner, settings, { ...deps, processState });
		await first.open("busy");

		const beat = setInterval(() => {
			second.keepAlive("busy").catch(() => undefined);
		}, 20);
		await new Promise((resolve) => setTimeout(resolve, 300));
		clearInterval(beat);

		const stopped = calls.some((c) => c.args[0] === "stop" && c.args.includes("dev-busy"));
		assert.equal(stopped, !shared, shared ? "shared state: the second provider's use holds the first one's timer off" : "separate state: the first provider's timer stops it");
		await second.remove("busy");
		await first.remove("busy").catch(() => undefined);
	}
});


test("the idle timer leaves a site alone while a command is still running in it", async () => {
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
	assert.equal(calls.filter((c) => c.args[0] === "stop").length, 0, "not stopped mid-command");
	release();
	await run;
	await new Promise((resolve) => setTimeout(resolve, 250));
	assert.equal(calls.filter((c) => c.args[0] === "stop").length, 1, "stopped once nothing is running");
});


test("inspectRunning runs bash -c only when both containers are up, and its stop stops them", async () => {
	const { provider, calls } = await setup({ answer: (args) => (args.includes("bash") ? { exitCode: 0, stdout: "mark=1\n", stderr: "" } : undefined) });
	assert.equal(await provider.inspectRunning("dev-site", "echo"), null);
	assert.equal(await provider.inspectRunning("--bad", "echo"), null);
	assert.equal(calls.filter((c) => c.args[0] === "exec").length, 0);

	await provider.open("site");
	const seen = await provider.inspectRunning("dev-site", "echo mark");
	assert.equal(seen?.stdout, "mark=1\n");
	assert.deepEqual(calls.find((c) => c.args.includes("bash"))?.args, ["exec", "dev-site", "bash", "-c", "echo mark"]);
	await seen?.stop();
	assert.deepEqual(calls[calls.length - 1].args, ["stop", "dev-site", "dev-site-proxy"]);
});


test("checkpoint records the folder, and deleteCheckpoint runs nothing", async () => {
	const { provider, calls } = await setup();
	const sandbox = await provider.open("site");
	const before = calls.length;
	assert.deepEqual(await provider.checkpoint(sandbox), { imageId: "host-workspace:dev-site" });
	await provider.deleteCheckpoint("host-workspace:dev-site");
	assert.equal(calls.length, before);
	assert.equal(provider.endsWithoutHeartbeats, false);
	assert.equal(provider.mainPidFile, null);
});






////////////////////////////////////////////////////////////////////////////
// The GitHub credential
////////////////////////////////////////////////////////////////////////////


// Every place a value could show up in a recorded call.
function whereIs(calls: Call[], value: string) {
	return {
		args: calls.filter((c) => c.args.some((a) => a.includes(value))),
		env: calls.filter((c) => Object.values(c.env ?? {}).some((v) => v.includes(value))),
		stdin: calls.filter((c) => (c.stdin ?? "").includes(value)),
	};
}


test("setNetworkAccess: a read token on open, a write token only with allowPush, then read again", async () => {
	const { provider, calls, deps, proxyGithub } = await setup();
	const sandbox = await provider.open("site");
	assert.deepEqual(deps.mints, [{ repoName: "site", write: false }]);
	assert.deepEqual(proxyGithub.get("dev-site-proxy")?.allowPush, false);
	assert.equal(proxyGithub.get("dev-site-proxy")?.repo, "test-org/site");

	// The open's applyNetworkPolicy: what the proxy holds fits, checked with the proxy itself.
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	assert.equal(deps.mints.length, 1);
	assert.equal(adminCalls(calls, "get").length, 1);

	// A Publish: write for the push, then read again.
	await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
	assert.deepEqual(deps.mints[1], { repoName: "site", write: true });
	assert.equal(proxyGithub.get("dev-site-proxy")?.allowPush, true);
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	assert.deepEqual(deps.mints[2], { repoName: "site", write: false });
	assert.equal(proxyGithub.get("dev-site-proxy")?.allowPush, false);

	// What each delivery carried.
	const posts = adminCalls(calls, "post");
	assert.equal(posts.length, 3);
	posts.forEach((call, i) => {
		assert.deepEqual(call.args, deliverArgs("dev-site-proxy"));
		const body = JSON.parse(call.stdin ?? "");
		assert.deepEqual(Object.keys(body).sort(), ["allowPush", "basic", "expiresAt", "repo"]);
		assert.equal(body.repo, "test-org/site");
		assert.equal(body.allowPush, i === 1);
		assert.equal(body.basic, basicOf(deps.githubTokens[i]));
		assert.ok(Date.parse(body.expiresAt) > Date.now());
		assert.equal(call.env, undefined, "no environment given to the deliver call");
	});
});


test("the GitHub token is in no argument and no environment of any call; its Basic form only on the stdin of its one deliver call", async () => {
	const { provider, calls, deps } = await setup();
	const sandbox = await provider.open("site");
	await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	await sandbox.runCommand({ cmd: "git", args: ["fetch", "origin", "main"] });
	await sandbox.stop();
	await provider.open("site");
	assert.equal(deps.githubTokens.length, 4);

	for (const token of deps.githubTokens) {
		const raw = whereIs(calls, token);
		assert.deepEqual([raw.args.length, raw.env.length, raw.stdin.length], [0, 0, 0], "the raw token is never handed on");
		const basic = whereIs(calls, basicOf(token));
		assert.equal(basic.args.length, 0);
		assert.equal(basic.env.length, 0);
		assert.equal(basic.stdin.length, 1, "on one stdin");
		assert.deepEqual(basic.stdin[0].args, deliverArgs("dev-site-proxy"));
	}
	// Nothing GitHub-token-shaped in any argument or environment at all.
	for (const call of calls) {
		assert.ok(!call.args.some((a) => GITHUB_SHAPED.test(a)), call.args.slice(0, 3).join(" "));
		assert.ok(!Object.values(call.env ?? {}).some((v) => GITHUB_SHAPED.test(v)));
	}
});


test("the admin secret: only in the proxy run's env arguments, never the agent's, never on stdin", async () => {
	const { provider, calls, deps } = await setup();
	const sandbox = await provider.open("site");
	await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
	assert.deepEqual(deps.adminSecrets, ["adm-1"]);
	const found = whereIs(calls, "adm-1");
	assert.equal(found.args.length, 1);
	assert.ok(runsOf(found.args, "proxy").length === 1);
	assert.ok(envOf(found.args[0].args).includes(`${ADMIN_ENV}=adm-1`));
	assert.equal(found.env.length, 0);
	assert.equal(found.stdin.length, 0);
	assert.ok(!envOf(runsOf(calls, "agent")[0].args).some((e) => e.includes("adm-1") || e.startsWith(ADMIN_ENV)));

	// A command in the agent may not set the proxy's admin variable either.
	await assert.rejects(sandbox.runCommand({ cmd: "env", env: { [ADMIN_ENV]: "x" } }), new RegExp(ADMIN_ENV));
});


test("the agent's env: the git rewrite to the proxy's GitHub route with the sandbox token, nothing GitHub-token-shaped", async () => {
	const { provider, calls } = await setup();
	await provider.open("site");
	const env = envOf(runsOf(calls, "agent")[0].args);
	assert.ok(env.includes("GIT_CONFIG_COUNT=1"));
	assert.ok(env.includes("GIT_CONFIG_KEY_0=url.http://sandbox:tok-1@dev-site-proxy:8080/github/.insteadOf"));
	assert.ok(env.includes("GIT_CONFIG_VALUE_0=https://github.com/"));
	assert.ok(!env.some((e) => GITHUB_SHAPED.test(e)));
	assert.ok(!env.some((e) => /^GITHUB_|^GH_TOKEN=/.test(e)));
});


test("the cache: a fitting read credential is not made again; an old one is; a recreated or emptied proxy is given it again", async () => {
	const { provider, deps, containers, proxyGithub, calls } = await setup();
	await provider.open("site");
	await provider.open("site");
	assert.equal(deps.mints.length, 1, "a running site's open mints nothing");

	// The proxy was removed (by hand, say): made anew, with a new token pair, and given a credential.
	containers.delete("dev-site-proxy");
	const sandbox = await provider.open("site");
	assert.equal(deps.mints.length, 2);
	assert.equal(proxyGithub.get("dev-site-proxy")?.loaded, true);
	assert.deepEqual(deps.adminSecrets, ["adm-1", "adm-2"]);

	// Restarted behind this process's back: its memory is empty. The cache
	// says it fits, the proxy says it holds nothing, so it is given it again.
	proxyGithub.delete("dev-site-proxy");
	const before = calls.length;
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	assert.equal(deps.mints.length, 3);
	assert.deepEqual(calls.slice(before).map((c) => c.args[c.args.length - 1]), ["get", "post"]);
	assert.equal(proxyGithub.get("dev-site-proxy")?.loaded, true);

	// A token with less than the margin left is replaced on the next open.
	const short = await setup({}, {}, { tokenLifeMs: 10 * 60 * 1000 });
	await short.provider.open("site");
	await short.provider.open("site");
	assert.equal(short.deps.mints.length, 2);
});


test("the heartbeat renews a read token near its end, never a write one, and never fails for it", async () => {
	const { provider, deps } = await setup({}, {}, { tokenLifeMs: 10 * 60 * 1000 });
	const sandbox = await provider.open("site");
	assert.equal(deps.mints.length, 1);
	assert.deepEqual(await provider.keepAlive("site"), { running: true });
	assert.deepEqual(deps.mints[1], { repoName: "site", write: false });

	await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
	const mid = deps.mints.length;
	await provider.keepAlive("site");
	assert.equal(deps.mints.length, mid, "a Publish's write token is left alone");

	// Minting fails: the heartbeat still answers.
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	deps.mintRepoToken = async () => {
		throw new Error("GitHub App: POST /app/installations/1/access_tokens answered 500");
	};
	assert.deepEqual(await provider.keepAlive("site"), { running: true });
});


test("a project with no repository (a folder of files): with the App and a plain token set, nothing is minted, the proxy is never called, nothing fails", async () => {
	const previous = process.env.GITHUB_TOKEN_FOR_SANDBOXES;
	process.env.GITHUB_TOKEN_FOR_SANDBOXES = "ghp_plain-token-that-must-not-be-sent";
	try {
		// The App is set up, but minting for a repository that does not exist fails.
		const noRepo = () => {
			throw new Error("GitHub App: no installation can reach test-org/files-project");
		};
		const { provider, deps, calls } = await setup({}, { githubTokenEnvName: "GITHUB_TOKEN_FOR_SANDBOXES" }, { appReady: true });
		deps.mintRepoToken = async () => noRepo();
		deps.hasRepository = () => false;
		const sandbox = await provider.open("files-project");
		assert.equal(sandbox.start, "fresh");
		await provider.setNetworkAccess(sandbox, { repoName: "files-project" });
		await provider.setNetworkAccess(sandbox, { repoName: "files-project", allowPush: true });
		assert.deepEqual(await provider.keepAlive("files-project"), { running: true });
		assert.equal(deps.mints.length, 0);
		assert.equal(adminCalls(calls, "post").length, 0, "no credential handed to the proxy");
		assert.equal(adminCalls(calls, "get").length, 0, "the proxy is not even asked");
		assert.ok(!calls.some((c) => JSON.stringify(c).includes("ghp_plain")), "the plain token is in no call");

		// The same settings for a project that has a repository: the failed mint fails the open's network step.
		const site = await setup({}, { githubTokenEnvName: "GITHUB_TOKEN_FOR_SANDBOXES" }, { appReady: true });
		site.deps.mintRepoToken = async () => noRepo();
		const box = await site.provider.open("site");
		await assert.rejects(site.provider.setNetworkAccess(box, { repoName: "site" }), /no installation/);
	} finally {
		if (previous === undefined) {
			delete process.env.GITHUB_TOKEN_FOR_SANDBOXES;
		} else {
			process.env.GITHUB_TOKEN_FOR_SANDBOXES = previous;
		}
	}
});


test("no GitHub App and no plain token: the open succeeds, nothing is minted, the proxy is told to read the one repository anonymously", async () => {
	const { provider, deps, calls, proxyGithub } = await setup({}, {}, { appReady: false });
	const sandbox = await provider.open("site");
	assert.equal(sandbox.start, "fresh");
	await provider.setNetworkAccess(sandbox, { repoName: "site" });
	await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
	assert.equal(deps.mints.length, 0);
	const bodies = adminCalls(calls, "post").map((c) => JSON.parse(c.stdin ?? ""));
	assert.deepEqual(bodies, [
		{ repo: "test-org/site", basic: "", allowPush: false, expiresAt: null },
		{ repo: "test-org/site", basic: "", allowPush: true, expiresAt: null },
	]);
	// The proxy refuses the push itself (no credential): see docker-proxy.test.ts.
	assert.equal(proxyGithub.get("dev-site-proxy")?.basic, "");
});


test("a plain token from the app's environment: read at delivery, the credential for the site's repository; the App wins when both are set", async () => {
	const PLAIN = "ghp_FAKEplainTOKENfromTheAppEnv";
	const before = process.env.GITHUB_TOKEN_FOR_SANDBOXES;
	process.env.GITHUB_TOKEN_FOR_SANDBOXES = PLAIN;
	try {
		const { provider, deps, calls } = await setup({}, { githubTokenEnvName: "GITHUB_TOKEN_FOR_SANDBOXES" }, { appReady: false });
		const sandbox = await provider.open("site");
		await provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true });
		assert.equal(deps.mints.length, 0);
		const bodies = adminCalls(calls, "post").map((c) => JSON.parse(c.stdin ?? ""));
		assert.deepEqual(bodies, [
			{ repo: "test-org/site", basic: basicOf(PLAIN), allowPush: false, expiresAt: null },
			{ repo: "test-org/site", basic: basicOf(PLAIN), allowPush: true, expiresAt: null },
		]);
		assert.deepEqual([whereIs(calls, PLAIN).args.length, whereIs(calls, PLAIN).env.length, whereIs(calls, PLAIN).stdin.length], [0, 0, 0]);
		assert.equal(whereIs(calls, basicOf(PLAIN)).args.length, 0);

		// The App set up as well: it wins, and a token is minted for the next call.
		deps.appReady = true;
		await provider.setNetworkAccess(sandbox, { repoName: "site" });
		assert.deepEqual(deps.mints, [{ repoName: "site", write: false }]);
		assert.equal(JSON.parse(adminCalls(calls, "post").at(-1)?.stdin ?? "").basic, basicOf(deps.githubTokens[0]));

		// Emptied after start-up (and no App): a clear error naming only the variable.
		deps.appReady = false;
		process.env.GITHUB_TOKEN_FOR_SANDBOXES = "";
		await assert.rejects(provider.setNetworkAccess(sandbox, { repoName: "site" }), /GITHUB_TOKEN_FOR_SANDBOXES is no longer set/);
	} finally {
		if (before === undefined) {
			delete process.env.GITHUB_TOKEN_FOR_SANDBOXES;
		} else {
			process.env.GITHUB_TOKEN_FOR_SANDBOXES = before;
		}
	}
});


test("a proxy that does not take the credential: the open goes on, setNetworkAccess throws, and neither says the credential", async () => {
	const { provider, deps } = await setup({ answer: (args) => (args[args.length - 1] === "post" && args.includes(ADMIN_SCRIPT) ? { exitCode: 1, stdout: "403", stderr: "" } : undefined) });
	const sandbox = await provider.open("site");
	await assert.rejects(provider.setNetworkAccess(sandbox, { repoName: "site", allowPush: true }), (error: Error) => {
		assert.match(error.message, /did not take the GitHub credential.*answer "403"/);
		for (const token of deps.githubTokens) {
			assert.ok(!error.message.includes(token) && !error.message.includes(basicOf(token)));
		}
		return true;
	});
});






////////////////////////////////////////////////////////////////////////////
// Settings, builders, runner
////////////////////////////////////////////////////////////////////////////


test("settings: defaults, and a clear error for each bad value", () => {
	const key = { SANDBOX_ANTHROPIC_API_KEY: "k" };
	assert.deepEqual(readDockerSettings({ DOCKER_WORKSPACES: "/tmp/ws/", ...key }), { dockerPath: "docker", workspacesRoot: "/tmp/ws", hostPort: 3000, idleMs: 15 * 60 * 1000, memory: "4g", cpus: "2", keyEnvName: "SANDBOX_ANTHROPIC_API_KEY", githubTokenEnvName: null });
	assert.deepEqual(
		readDockerSettings({ DOCKER_PATH: "/usr/local/bin/docker", DOCKER_WORKSPACES: "/w", DOCKER_HOST_PORT: "4000", DOCKER_IDLE_MS: "1000", DOCKER_MEMORY: "2g", DOCKER_CPUS: "0.5", ANTHROPIC_API_KEY: "k" }),
		{ dockerPath: "/usr/local/bin/docker", workspacesRoot: "/w", hostPort: 4000, idleMs: 1000, memory: "2g", cpus: "0.5", keyEnvName: "ANTHROPIC_API_KEY", githubTokenEnvName: null },
	);
	// A plain GitHub token: only whether it is set (non-empty) is kept.
	const withToken = readDockerSettings({ DOCKER_WORKSPACES: "/w", ...key, GITHUB_TOKEN_FOR_SANDBOXES: "ghp_FAKEplainTOKEN" });
	assert.equal(withToken.githubTokenEnvName, "GITHUB_TOKEN_FOR_SANDBOXES");
	assert.ok(!JSON.stringify(withToken).includes("ghp_FAKEplainTOKEN"));
	assert.equal(readDockerSettings({ DOCKER_WORKSPACES: "/w", ...key, GITHUB_TOKEN_FOR_SANDBOXES: "  " }).githubTokenEnvName, null);
	// The same choice as Modal's: SANDBOX_ first, an empty one counts as unset.
	assert.equal(readDockerSettings({ DOCKER_WORKSPACES: "/w", SANDBOX_ANTHROPIC_API_KEY: "", ANTHROPIC_API_KEY: "k" }).keyEnvName, "ANTHROPIC_API_KEY");
	assert.equal(readDockerSettings({ DOCKER_WORKSPACES: "/w", SANDBOX_ANTHROPIC_API_KEY: "a", ANTHROPIC_API_KEY: "b" }).keyEnvName, "SANDBOX_ANTHROPIC_API_KEY");

	assert.throws(() => readDockerSettings(key), /DOCKER_WORKSPACES is not set/);
	assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: "rel/ws", ...key }), /DOCKER_WORKSPACES must be an absolute/);
	for (const bad of ["/a b", "/a:ro", "/a,b", "/a=b"]) {
		assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: bad, ...key }), /DOCKER_WORKSPACES may not contain/);
	}
	assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: "/", ...key }), /root folder/);
	assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: "/w", DOCKER_HOST_PORT: "abc", ...key }), /DOCKER_HOST_PORT/);
	assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: "/w", DOCKER_IDLE_MS: "-5", ...key }), /DOCKER_IDLE_MS/);
	assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: "/w", DOCKER_MEMORY: "lots", ...key }), /DOCKER_MEMORY/);
	assert.throws(() => readDockerSettings({ DOCKER_WORKSPACES: "/w", DOCKER_CPUS: "0", ...key }), /DOCKER_CPUS/);
});


test("settings: no key variable is a clear error naming both, and printing nothing from the environment", () => {
	const env = { DOCKER_WORKSPACES: "/w", SOME_OTHER_SECRET: "zzz-other-secret-zzz", PATH: "/bin" };
	assert.throws(() => readDockerSettings(env), (error: Error) => {
		assert.match(error.message, /SANDBOX_ANTHROPIC_API_KEY/);
		assert.match(error.message, /ANTHROPIC_API_KEY\)/);
		assert.ok(!error.message.includes("zzz-other-secret-zzz"));
		assert.ok(!error.message.includes("/bin"));
		assert.ok(!error.message.includes("/w"));
		return true;
	});
	// The settings hold the name, never a value.
	const settings = readDockerSettings({ DOCKER_WORKSPACES: "/w", SANDBOX_ANTHROPIC_API_KEY: FAKE_KEY });
	assert.ok(!JSON.stringify(settings).includes(FAKE_KEY));
});


test("the builders refuse flags, bad paths and root", () => {
	assert.throws(() => namesFor("-rm"));
	assert.throws(() => execArgs({ container: "--privileged", command: "ls" }));
	assert.deepEqual(execArgs({ container: "dev-a-proxy", command: "node", args: ["-e", "x", "post"], interactive: true }), ["exec", "--interactive", "dev-a-proxy", "node", "-e", "x", "post"]);
	assert.throws(() => execArgs({ container: "dev-a-proxy", command: "cat", interactive: true, detach: true }), /both detached and interactive/);
	assert.throws(() => assertMountPath("/a,dst=/etc"));
	assert.throws(() => assertMountPath("/a/../etc"));
	assert.throws(() => assertNonRootUser("root"));
	assert.throws(() => assertNonRootUser("0:0"));
	assert.equal(assertNonRootUser("1000:1000"), "1000:1000");
	const agent = { project: "dev-a", image: "img:1", user: "1000:1000", hostAppFolder: "/w/dev-a/app", appDir: APP_DIR, toolsDir: TOOLS_DIR, home: "/home/agent", memory: "4g", cpus: "2", pidsLimit: 512, env: {} };
	assert.throws(() => agentRunArgs({ ...agent, user: "root" }));
	assert.throws(() => agentRunArgs({ ...agent, image: "--privileged" }));
	assert.throws(() => agentRunArgs({ ...agent, env: { "A=B": "x" } }));
	const proxy = { project: "dev-a", image: "node:22-alpine", hostScriptFile: "/w/p.mjs", scriptPath: "/proxy/p.mjs", env: {}, inheritedEnv: [], publish: [{ port: 3000, hostPort: 41000 }] };
	assert.throws(() => proxyRunArgs({ ...proxy, inheritedEnv: ["BAD=x"] }));
	assert.throws(() => proxyRunArgs({ ...proxy, publish: [{ port: 3000, hostPort: 80 }] }), /1024 or above/);
	assert.throws(() => proxyRunArgs({ ...proxy, publish: [{ port: 0, hostPort: 41000 }] }));
	assert.throws(() => proxyRunArgs({ ...proxy, publish: [{ port: 3000, hostPort: 70000 }] }));
	assert.deepEqual(publishedOf(proxyRunArgs(proxy)), ["127.0.0.1:41000:3000"]);
	assert.deepEqual(networkConnectArgs("dev-a-net", "dev-a-proxy", "dev-a-proxy"), ["network", "connect", "--alias", "dev-a-proxy", "dev-a-net", "dev-a-proxy"]);
	assert.throws(() => networkConnectArgs("dev-a-net", "dev-a-proxy", "--x"));
});


test("parseJsonLines reads docker's one-object-a-line output", () => {
	const out = `${JSON.stringify({ Names: "dev-a", State: "running", Labels: `${LABEL_OWNER}=${OWNER_VALUE},${LABEL_PROJECT}=dev-a` })}\n${JSON.stringify({ Name: "dev-a-net", Labels: "" })}\n`;
	const [container, network] = parseJsonLines(out);
	assert.equal(container.name, "dev-a");
	assert.equal(container.state, "running");
	assert.deepEqual(container.labels, { [LABEL_OWNER]: OWNER_VALUE, [LABEL_PROJECT]: "dev-a" });
	assert.equal(network.name, "dev-a-net");
	assert.deepEqual(network.labels, {});
	assert.deepEqual(parseJsonLines(""), []);
});


test("the runner's env option reaches the child, over the stripped environment, for that call only", async () => {
	const runner = makeSbxRunner(process.execPath);
	const read = ["-e", "process.stdout.write(process.env.TEST_ANTHROPIC_EXTRA || 'none')"];
	const before = process.env.TEST_ANTHROPIC_EXTRA;
	process.env.TEST_ANTHROPIC_EXTRA = "from-the-app";
	try {
		// The app's own value is stripped (its name has ANTHROPIC in it)…
		assert.equal((await runner.run(read, { timeoutMs: 10000 })).stdout, "none");
		// …and the one given for this call is there.
		assert.equal((await runner.run(read, { timeoutMs: 10000, env: { TEST_ANTHROPIC_EXTRA: "given" } })).stdout, "given");
		assert.equal((await runner.run(read, { timeoutMs: 10000 })).stdout, "none");
	} finally {
		if (before === undefined) {
			delete process.env.TEST_ANTHROPIC_EXTRA;
		} else {
			process.env.TEST_ANTHROPIC_EXTRA = before;
		}
	}
});
