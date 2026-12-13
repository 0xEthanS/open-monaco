// @/scripts/docker-trial/trial.ts
//
// A by-hand trial of the plain Docker provider
// (services/harness/providers/docker/) against a real Docker. It drives the
// real code (makeDockerProvider with the real proxy and image values), not a
// copy. It is not part of the app.
//
// Run from the repository's root:
//   node --env-file=.env.local --import tsx scripts/docker-trial/trial.ts [--model-call] [--keep]
//
// Needs DOCKER_WORKSPACES and a model key (SANDBOX_ANTHROPIC_API_KEY or
// ANTHROPIC_API_KEY) in the environment. It never reads or prints the key:
// it only looks for key-shaped text where none should be, and prints counts.
//
// It makes one site, "docker-trial" (containers dev-docker-trial and
// dev-docker-trial-proxy, their network, volumes and folder), and removes
// them at the end unless --keep is given. It refuses to start if they exist.
//
// --model-call makes one short Claude Code call through the proxy (a
// fraction of a cent on the app's key).

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { APP_DIR, GITHUB_ORG, HOME_DIR, PREVIEW_PORT, sandboxNameFor } from "@/services/harness/config";
import { makeSbxRunner } from "@/services/harness/providers/docker-sandboxes/run";
import { makeDockerProvider } from "@/services/harness/providers/docker/core";
import { AGENT_DOCKERFILE, AGENT_IMAGE_TAG, AGENT_UID } from "@/services/harness/providers/docker/image";
import { ADMIN_CLIENT_SCRIPT, agentEnv, newAdminSecret, newSandboxToken, PROXY_ADMIN_SECRET_ENV, PROXY_AGENT_ENV, PROXY_FORWARD_PORTS_ENV, PROXY_HOST_PORT_ENV, PROXY_IMAGE, PROXY_KEY_ENV, PROXY_PORT, PROXY_SCRIPT, PROXY_SCRIPT_PATH, PROXY_TOKEN_ENV, proxyEnvNames } from "@/services/harness/providers/docker/proxy";
import { readDockerSettings } from "@/services/harness/providers/docker/settings";
import type { DevSandbox } from "@/services/harness/providers/types";


const REPO = "docker-trial";
const NAME = sandboxNameFor(REPO);
const KEEP = process.argv.includes("--keep");
const MODEL_CALL = process.argv.includes("--model-call");
const run = promisify(execFile);


// Everything printed goes through this: key-shaped text and the sandbox's
// throwaway token are hidden.
function hide(text: string): string {
	return text
		.replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, "[key hidden]")
		.replace(/sandbox:[^@\s]+@/g, "sandbox:[token hidden]@")
		.replace(/sbx_[A-Za-z0-9_-]{8,}/g, "[token hidden]");
}


const results: { step: string; ok: boolean; note: string }[] = [];

function record(step: string, ok: boolean, note: string) {
	results.push({ step, ok, note: hide(note).trim().slice(0, 600) });
	console.log(`${ok ? "PASS" : "FAIL"}  ${step}${note ? `\n      ${hide(note).trim().slice(0, 600).replace(/\n/g, "\n      ")}` : ""}`);
}

async function step(name: string, work: () => Promise<{ ok: boolean; note: string }>) {
	try {
		const { ok, note } = await work();
		record(name, ok, note);
	} catch (error) {
		record(name, false, error instanceof Error ? error.message : String(error));
	}
}

async function inAgent(sandbox: DevSandbox, script: string, env?: Record<string, string>) {
	const result = await sandbox.runCommand({ cmd: "bash", args: ["-c", script], cwd: APP_DIR, env });
	return { code: result.exitCode, out: (await result.stdout()).trim(), err: (await result.stderr()).trim() };
}


async function main() {

	const settings = readDockerSettings();
	const docker = settings.dockerPath;
	const folder = path.join(settings.workspacesRoot, NAME);

	const existing = (await run(docker, ["ps", "-a", "--format", "{{.Names}}"])).stdout.split("\n").filter((line) => line === NAME || line === `${NAME}-proxy`);
	if (existing.length > 0 || existsSync(folder)) {
		console.log(`Refusing to start: ${existing.join(", ") || folder} already exists. Remove it first.`);
		process.exit(2);
	}

	const provider = makeDockerProvider(makeSbxRunner(docker), settings, {
		agentImage: AGENT_IMAGE_TAG,
		agentDockerfile: AGENT_DOCKERFILE,
		agentUser: `${AGENT_UID}:${AGENT_UID}`,
		agentHome: HOME_DIR,
		proxyImage: PROXY_IMAGE,
		proxyPort: PROXY_PORT,
		proxyScriptPath: PROXY_SCRIPT_PATH,
		proxyScript: PROXY_SCRIPT,
		proxyKeyEnv: PROXY_KEY_ENV,
		proxyTokenEnv: PROXY_TOKEN_ENV,
		proxyHostPortEnv: PROXY_HOST_PORT_ENV,
		proxyAgentEnv: PROXY_AGENT_ENV,
		proxyForwardPortsEnv: PROXY_FORWARD_PORTS_ENV,
		proxyAdminSecretEnv: PROXY_ADMIN_SECRET_ENV,
		proxyAdminScript: ADMIN_CLIENT_SCRIPT,
		newSandboxToken,
		newAdminSecret,
		agentEnv,
		proxyEnvNames,
		githubOrg: GITHUB_ORG,
		// No GitHub credential in the trial: the route is loaded for
		// anonymous reads only.
		githubAppReady: () => false,
		mintRepoToken: async () => {
			throw new Error("the trial mints no GitHub token");
		},
	});

	let sandbox: DevSandbox | null = null;

	try {

		await step("1. open: build the image, start the proxy and the agent", async () => {
			const started = Date.now();
			sandbox = await provider.open(REPO);
			return { ok: sandbox.start === "fresh", note: `start: ${sandbox.start}, ${Math.round((Date.now() - started) / 1000)} s` };
		});
		if (!sandbox) {
			return;
		}
		const box: DevSandbox = sandbox;

		await step("2. agent: not root, Claude Code and git installed", async () => {
			const { code, out, err } = await inAgent(box, "id -u; claude --version; git --version; echo HOME=$HOME; pwd");
			return { ok: code === 0 && !out.startsWith("0"), note: out || err };
		});

		await step("3. no model key inside the agent container", async () => {
			const { out } = await inAgent(box, [
				'case "$ANTHROPIC_API_KEY" in sk-ant-*) echo "ANTHROPIC_API_KEY: KEY-SHAPED";; "") echo "ANTHROPIC_API_KEY: empty";; *) echo "ANTHROPIC_API_KEY: throwaway token";; esac',
				'echo "ANTHROPIC_BASE_URL=$ANTHROPIC_BASE_URL"',
				'echo "env names: $(env | cut -d= -f1 | grep -iE "anthropic|github|gh_|token|secret|key" | tr "\\n" " ")"',
				'echo "key-shaped in process environments: $(cat /proc/[0-9]*/environ 2>/dev/null | tr "\\0" "\\n" | grep -cE "sk-ant-[A-Za-z0-9_-]{20,}")"',
				'echo "files with key-shaped text: $(grep -rIlE "sk-ant-[A-Za-z0-9_-]{20,}" "$HOME" /tmp /vercel /etc 2>/dev/null | wc -l | tr -d " ")"',
			].join("; "));
			const inspected = (await run(docker, ["inspect", "--format", "{{json .Config.Env}}", NAME])).stdout;
			const inInspect = /sk-ant-[A-Za-z0-9_-]{20,}/.test(inspected);
			const ok = out.includes("throwaway token") && out.includes("process environments: 0") && out.includes("key-shaped text: 0") && !inInspect;
			return { ok, note: `${out}\nkey-shaped in docker inspect of the agent: ${inInspect ? "YES" : "no"}` };
		});

		await step("4. no direct way out of the agent container", async () => {
			const { out } = await inAgent(box, `node -e '
				const net = require("node:net");
				const dns = require("node:dns");
				const s = net.connect({ host: "1.1.1.1", port: 443, timeout: 5000 });
				const done = (m) => { console.log("direct 1.1.1.1:443: " + m); s.destroy(); dns.lookup("example.com", (e, a) => { console.log("dns example.com: " + (e ? "refused (" + e.code + ")" : "RESOLVED " + a)); process.exit(0); }); };
				s.on("connect", () => done("CONNECTED"));
				s.on("timeout", () => done("no answer"));
				s.on("error", (e) => done("refused (" + e.code + ")"));
			'`);
			return { ok: !out.includes("CONNECTED"), note: out };
		});

		await step("5. through the proxy: npm registry allowed, other hosts refused", async () => {
			const { out, err } = await inAgent(box, `node -e '
				(async () => {
					for (const url of ["https://registry.npmjs.org/-/ping", "https://example.com/", "https://api.github.com/", "https://github.com/"]) {
						try { const r = await fetch(url); console.log(url + " -> " + r.status); }
						catch (e) { console.log(url + " -> refused (" + ((e.cause && (e.cause.message || e.cause.code)) || e.message) + ")"); }
					}
				})();
			'`);
			const lines = out.split("\n");
			const ok = /ping -> 200/.test(lines[0] ?? "") && lines.slice(1).every((line) => line.includes("refused"));
			return { ok, note: out || err };
		});

		await step("6. git reaches GitHub only through the proxy's route", async () => {
			const { out, err } = await inAgent(box, `git ls-remote https://github.com/${GITHUB_ORG}/${REPO}.git 2>&1 | head -5; echo "---"; git ls-remote https://github.com/git/git.git 2>&1 | head -3`);
			const text = out || err;
			// Neither repository can be read: the first does not exist (GitHub
			// refuses, and the proxy says so), the second is not this site's.
			return { ok: /github/i.test(text) && !/refs\/heads/.test(text), note: text };
		});

		await step("7. files written by the app appear in the container and on this Mac", async () => {
			await box.writeFiles([{ path: `${APP_DIR}/trial.txt`, content: "written by the trial\n" }]);
			const { out } = await inAgent(box, "cat trial.txt && echo from-agent > made-inside.txt && ls -la");
			const onHost = existsSync(path.join(folder, "app", "made-inside.txt"));
			return { ok: out.includes("written by the trial") && onHost, note: `${out}\nfile made inside is on this Mac: ${onHost}` };
		});

		await step("8. the preview address reaches a server inside the container", async () => {
			await box.startCommand({ cmd: "node", args: ["-e", `require("node:http").createServer((q, s) => s.end("hello from the agent container")).listen(${PREVIEW_PORT}, "0.0.0.0")`], cwd: APP_DIR });
			const address = box.domain(PREVIEW_PORT);
			let last = "";
			for (let attempt = 0; attempt < 10; attempt++) {
				try {
					const reply = await fetch(address, { signal: AbortSignal.timeout(3000) });
					last = `${reply.status} ${await reply.text()}`;
					if (last.includes("hello from the agent container")) {
						return { ok: true, note: `${address} -> ${last}` };
					}
				} catch (error) {
					last = error instanceof Error ? error.message : String(error);
				}
				await new Promise((resolve) => setTimeout(resolve, 1000));
			}
			return { ok: false, note: `${address} -> ${last}` };
		});

		if (MODEL_CALL) {
			await step("9. one Claude Code call through the proxy", async () => {
				const started = Date.now();
				const { code, out, err } = await inAgent(box, `claude -p --output-format json --max-turns 1 -- "Reply with only the word: ready" < /dev/null`);
				let note = out || err;
				let ok = false;
				try {
					const parsed = JSON.parse(out) as { result?: string; is_error?: boolean; total_cost_usd?: number };
					ok = code === 0 && !parsed.is_error && /ready/i.test(parsed.result ?? "");
					note = `reply: ${parsed.result}; cost: $${parsed.total_cost_usd}; ${Math.round((Date.now() - started) / 1000)} s`;
				} catch {
					// Not JSON: the raw output is the note.
				}
				return { ok, note: `exit ${code}; ${note}` };
			});
		} else {
			console.log("SKIP  9. one Claude Code call through the proxy (add --model-call)");
		}

		await step("10. the proxy's log holds no key and no token", async () => {
			const logs = await run(docker, ["logs", "--tail", "200", `${NAME}-proxy`]);
			const text = `${logs.stdout}\n${logs.stderr}`;
			const leaked = /sk-ant-[A-Za-z0-9_-]{20,}/.test(text);
			return { ok: !leaked, note: `key-shaped text in the log: ${leaked ? "YES" : "no"}\n${text.trim().split("\n").slice(-25).join("\n")}` };
		});

	} finally {

		if (KEEP) {
			console.log(`\nKept. To look around: docker exec -it ${NAME} bash`);
		} else {
			await step("11. remove everything the trial made", async () => {
				const { existed } = await provider.remove(REPO);
				const left = (await run(docker, ["ps", "-a", "--format", "{{.Names}}"])).stdout.split("\n").filter((line) => line.startsWith(NAME));
				return { ok: existed && left.length === 0 && !existsSync(folder), note: left.length > 0 ? `left: ${left.join(", ")}` : "containers, network, volumes and folder removed" };
			});
		}

	}

	const failed = results.filter((result) => !result.ok);
	console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
	process.exit(failed.length > 0 ? 1 : 0);

}


main().catch((error) => {
	console.log("The trial stopped:", hide(error instanceof Error ? error.stack ?? error.message : String(error)));
	process.exit(1);
});
