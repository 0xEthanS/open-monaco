// @/scripts/modal-trial/self-exit-trial.ts
//
// A sandbox that ends itself. The earlier trials showed that Modal saves a
// sandbox's files when it is stopped from outside, when it reaches its idle
// limit and when it reaches its time limit. This asks the one case they left
// out, which the proxy's watchdog (services/dev-environment/proxy-script.ts)
// depends on:
//
//   - when the sandbox's own main command (the supervisor) is told to end
//     from inside the sandbox, does the sandbox end, and how soon
//   - are its files saved, so the next open starts from them ("restored")
//
// It throws that site's sandbox away at the start and the end, so it only
// runs in a Modal app of its own: it refuses the production app's name.
// The database is not touched.
//
// From the repository's root:
//
//   MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/self-exit-trial.ts [repo]
//
// Not part of the app. Results are printed and saved to self-exit-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { TOOLS_DIR } from "@/services/dev-environment/config";
import { MODAL_SUPERVISOR_DIR } from "@/services/dev-environment/providers/modal/image";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";
import type { DevSandbox } from "@/services/dev-environment/providers/types";






const REPO = process.argv[2] ?? "new-test-repo";
const results: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));


function say(key: string, value: unknown) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function sh(sandbox: DevSandbox, script: string) {
	const run = await sandbox.runCommand({ cmd: "bash", args: ["-c", script] });
	return { exitCode: run.exitCode, stdout: (await run.stdout()).trim(), stderr: (await run.stderr()).trim() };
}

async function untilGone() {
	const started = Date.now();
	while (Date.now() - started < 120_000) {
		if (!(await modalSandboxes.running(REPO))) {
			return `gone after ${Math.round((Date.now() - started) / 1000)}s`;
		}
		await sleep(1000);
	}
	return "still running after 120s";
}






async function main() {


	const appName = process.env.MODAL_APP_NAME || "";
	if (!appName || appName === "harness-dev-env") {
		console.log("Set MODAL_APP_NAME to a trial app (for example harness-trial). This trial throws a site's sandbox away, so it does not run in the production app.");
		return;
	}


	try {


		console.log(`\n▶ A sandbox with something in it (${REPO}, Modal app ${appName})`);
		say("removedBefore", await modalSandboxes.remove(REPO));
		let sandbox = await modalSandboxes.open(REPO, { expectFresh: true });
		say("firstStart", sandbox.start);
		await sandbox.writeFiles([{ path: `${TOOLS_DIR}/mark-before-exit`, content: "kept" }]);
		say("supervisorPid", (await sh(sandbox, `cat ${MODAL_SUPERVISOR_DIR}/supervisor.pid`)).stdout);


		console.log("\n▶ The supervisor is told to end, from inside the sandbox");
		// A moment later and from a process of its own, as the watchdog does:
		// the command that asks for it has returned by the time it happens.
		const asked = await sh(sandbox, `nohup bash -c 'sleep 2; kill -TERM $(cat ${MODAL_SUPERVISOR_DIR}/supervisor.pid)' > /dev/null 2>&1 & echo asked`);
		say("asked", asked.stdout);
		say("afterSelfExit", await untilGone());


		console.log("\n▶ Opened again: its files should be there");
		const started = Date.now();
		sandbox = await modalSandboxes.open(REPO, {});
		say("reopenMs", Date.now() - started);
		say("startAfterSelfExit", sandbox.start);
		say("markAfterSelfExit", (await sh(sandbox, `cat ${TOOLS_DIR}/mark-before-exit 2>/dev/null || echo missing`)).stdout);
		say("supervisorLog", (await sh(sandbox, `tail -n 6 ${MODAL_SUPERVISOR_DIR}/logs/supervisor.log`)).stdout);


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 900)}`);
	} finally {
		console.log("\nCleaning up…");
		say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
		writeFileSync(path.join(process.cwd(), "scripts/modal-trial/self-exit-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), site: REPO, results }, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/self-exit-results.json");
	}


}

main();
