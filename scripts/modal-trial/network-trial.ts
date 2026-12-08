// @/scripts/modal-trial/network-trial.ts
//
// Step 4 of the move to Modal, tried for real: the credentials added to a
// sandbox's requests on the way out, with no list of allowed hosts (Modal
// does not take both: policy-probe.mjs)
// (services/dev-environment/providers/modal/network.ts, and the two helpers
// provider.ts builds them with).
//
// Only made-up values are used: no real GitHub token and no real model key
// leave this machine. Whether a made-up credential reached GitHub and
// Anthropic is read from how they refuse it.
//
// From the repository's root:
//
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/network-trial.ts
//
// Not part of the app. Results are printed and saved to network-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { ModalClient, type Sandbox } from "modal";

import { MODAL_IMAGE_BASE, MODAL_MAIN_COMMAND, modalImageCommands } from "@/services/dev-environment/providers/modal/image";
import {
	ANTHROPIC_SECRET_KEY,
	GITHUB_SECRET_KEY,
	githubBasic,
	modalHeaderRules,
	modalSecretNames,
} from "@/services/dev-environment/providers/modal/network";
import { modalOutboundPolicy, writeModalSecret } from "@/services/dev-environment/providers/modal/provider";






const PREFIX = "harness-trial";
const SANDBOX_NAME = "dev-trial-net";
const ECHO_HOST = "httpbin.org";
const names = modalSecretNames(SANDBOX_NAME, PREFIX);
const results: Record<string, unknown> = {};
const sandboxes: Sandbox[] = [];


function say(key: string, value: unknown) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function sh(sandbox: Sandbox, script: string) {
	const run = await sandbox.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]);
	return { code, out: out.trim(), err: err.trim() };
}

// The status a request ends with, "000" when it never got out.
function status(url: string) {
	return `curl -s -o /dev/null -m 12 -w "%{http_code}" ${url} || true`;
}






async function main() {

	const modal = new ModalClient();

	try {


		const app = await modal.apps.fromName("harness-trial", { createIfMissing: true });
		const image = await modal.images.fromRegistry(MODAL_IMAGE_BASE).dockerfileCommands(modalImageCommands()).build(app);


		console.log("\n▶ The two secrets, with made-up values");
		await writeModalSecret(names.github, { [GITHUB_SECRET_KEY]: githubBasic("made-up-token-one") });
		await writeModalSecret(names.anthropic, { [ANTHROPIC_SECRET_KEY]: "made-up-model-key" });
		say("secretNames", names);


		// The real rules, and one more that sends the GitHub secret to a host
		// that answers with the headers it was sent, so the value can be seen.
		const template = "Basic $" + GITHUB_SECRET_KEY;
		const rules = [
			...modalHeaderRules(SANDBOX_NAME, PREFIX),
			{ domain: ECHO_HOST, secret: names.github, headers: { Authorization: template } },
		];


		console.log("\n▶ A sandbox made with the list and the rules");
		const sandbox = await modal.sandboxes.create(app, image, {
			command: MODAL_MAIN_COMMAND,
			timeoutMs: 10 * 60 * 1000,
			experimentalOutboundPolicy: await modalOutboundPolicy(rules),
		});
		sandboxes.push(sandbox);


		console.log("\n▶ What gets out");
		const reach = await sh(sandbox, [
			`echo "npm=$(${status("https://registry.npmjs.org/left-pad")})"`,
			`echo "fonts=$(${status("https://fonts.googleapis.com/css2?family=Inter")})"`,
			`echo "opencode=$(${status("https://opencode.ai/install")})"`,
			`echo "models=$(${status("https://models.dev/api.json")})"`,
			`echo "githubApi=$(${status("https://api.github.com/zen")})"`,
			`echo "rawGithub=$(${status("https://raw.githubusercontent.com/octocat/Hello-World/master/README")})"`,
			`echo "otherHost=$(${status("https://example.com/")})"`,
			`echo "plainHttp=$(${status("http://registry.npmjs.org/left-pad")})"`,
			`echo "byAddress=$(${status("https://1.1.1.1/")})"`,
		].join("\n"));
		say("reach", reach.out.replace(/\n/g, " "));
		const install = await sh(sandbox, "mkdir -p /tmp/p && cd /tmp/p && npm init -y >/dev/null 2>&1 && npm install --no-audit --no-fund --silent left-pad 2>&1 | tail -2; test -d node_modules/left-pad && echo installed || echo NOT-installed");
		say("npmInstall", install.out.split("\n").pop());


		console.log("\n▶ The credentials: added outside, absent inside");
		const expected = githubBasic("made-up-token-one");
		const echoed = await sh(sandbox, `curl -s -m 15 https://${ECHO_HOST}/headers`);
		say("githubSecretArrives", echoed.out.includes(`Basic ${expected}`));
		const environment = await sh(sandbox, "env; cat /proc/1/environ | tr '\\0' '\\n'");
		say("valuesReadableInside", environment.out.includes("made-up") || environment.out.includes(expected));

		// GitHub refuses a made-up credential even for a public repository, so a
		// refusal here means the header reached it.
		const git = await sh(sandbox, "GIT_TERMINAL_PROMPT=0 git ls-remote https://github.com/octocat/Hello-World.git 2>&1 | tail -2");
		say("githubWithAMadeUpToken", git.out.replace(/\n/g, " ").slice(0, 200));
		// Anthropic says which: no key at all, or a key it does not know.
		const model = await sh(sandbox, `curl -s -m 15 https://api.anthropic.com/v1/models -H "anthropic-version: 2023-06-01"`);
		say("anthropicWithAMadeUpKey", model.out.replace(/\s+/g, " ").slice(0, 200));


		console.log("\n▶ Replacing a token while the sandbox runs (a Publish; an hourly renewal)");
		const second = githubBasic("made-up-token-two");
		await writeModalSecret(names.github, { [GITHUB_SECRET_KEY]: second });
		const before = await sh(sandbox, `curl -s -m 15 https://${ECHO_HOST}/headers`);
		say("afterReplacingTheSecretOnly", before.out.includes(second) ? "the new value" : before.out.includes(expected) ? "still the old value" : "neither");
		const started = Date.now();
		await sandbox.experimentalUpdateOutboundPolicy(await modalOutboundPolicy(rules));
		const after = await sh(sandbox, `curl -s -m 15 https://${ECHO_HOST}/headers`);
		say("afterGivingTheRulesAgain", after.out.includes(second) ? "the new value" : after.out.includes(expected) ? "still the old value" : "neither");
		say("givingTheRulesAgainMs", Date.now() - started);


		console.log("\n▶ git itself (no credential, a public repository)");
		const plain = await modal.sandboxes.create(app, image, {
			command: MODAL_MAIN_COMMAND,
			timeoutMs: 10 * 60 * 1000,
		});
		sandboxes.push(plain);
		const clone = await sh(plain, "cd /tmp && git clone -q --depth 1 https://github.com/octocat/Hello-World.git hw 2>&1 | tail -2; test -f hw/README && echo cloned || echo NOT-cloned");
		say("gitClone", clone.out.replace(/\n/g, " "));


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 600)}`);
	} finally {
		console.log("\nCleaning up…");
		await Promise.all(sandboxes.map((sandbox) => sandbox.terminate().catch(() => undefined)));
		await modal.secrets.delete(names.github, { allowMissing: true }).catch(() => undefined);
		await modal.secrets.delete(names.anthropic, { allowMissing: true }).catch(() => undefined);
		writeFileSync(path.join(process.cwd(), "scripts/modal-trial/network-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/network-results.json");
	}

}

main().then(() => process.exit(0));
