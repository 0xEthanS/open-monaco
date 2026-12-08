// @/scripts/modal-trial/watchdog-trial.ts
//
// The proxy's watchdog (services/dev-environment/proxy-script.ts) in a real
// sandbox: the proxy as the app writes and starts it, with a short limit so
// the trial takes a couple of minutes. It answers:
//
//   - while something calls /__harness/beat (as the bridge does from a tab
//     that is on screen), does the sandbox stay up past the limit
//   - while a change is being made (run.lock) and nothing calls, does it stay
//   - when the calls stop and nothing else uses it, does the sandbox end,
//     and how long after the limit
//   - are its files there at the next open ("restored")
//
// It throws that site's sandbox away at the start and the end, so it only
// runs in a Modal app of its own: it refuses the production app's name.
// The database is not touched.
//
// From the repository's root:
//
//   MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/watchdog-trial.ts [repo]
//
// Not part of the app. Results are printed and saved to watchdog-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { TOOLS_DIR } from "@/services/dev-environment/config";
import { PROXY_SCRIPT } from "@/services/dev-environment/proxy-script";
import { MODAL_LOG_DIR } from "@/services/dev-environment/providers/modal/image";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";
import type { DevSandbox } from "@/services/dev-environment/providers/types";






const REPO = process.argv[2] ?? "new-test-repo";
const LIMIT_MS = 30 * 1000;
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

const BEAT = `curl -s -o /dev/null -w '%{http_code}' -X POST --max-time 5 http://localhost:3000/__harness/beat`;

async function untilGone(limitMs: number) {
	const started = Date.now();
	while (Date.now() - started < limitMs) {
		if (!(await modalSandboxes.running(REPO))) {
			return `gone after ${Math.round((Date.now() - started) / 1000)}s`;
		}
		await sleep(2000);
	}
	return `still running after ${Math.round(limitMs / 1000)}s`;
}






async function main() {


	const appName = process.env.MODAL_APP_NAME || "";
	if (!appName || appName === "harness-dev-env") {
		console.log("Set MODAL_APP_NAME to a trial app (for example harness-trial). This trial throws a site's sandbox away, so it does not run in the production app.");
		return;
	}


	try {


		console.log(`\n▶ A sandbox with the proxy in it, limit ${LIMIT_MS / 1000}s (${REPO}, Modal app ${appName})`);
		say("removedBefore", await modalSandboxes.remove(REPO));
		let sandbox = await modalSandboxes.open(REPO, { expectFresh: true });
		say("firstStart", sandbox.start);
		say("mainPidFile", modalSandboxes.mainPidFile);
		await sandbox.writeFiles([
			{ path: `${TOOLS_DIR}/proxy.mjs`, content: PROXY_SCRIPT },
			{ path: `${TOOLS_DIR}/mark-before-watchdog`, content: "kept" },
		]);
		await sandbox.startCommand({
			cmd: "node",
			args: ["proxy.mjs"],
			cwd: TOOLS_DIR,
			env: { HARNESS_WATCHDOG_PID_FILE: modalSandboxes.mainPidFile ?? "", HARNESS_WATCHDOG_LIMIT_MS: String(LIMIT_MS) },
		});
		await sleep(3000);
		say("firstBeat", (await sh(sandbox, BEAT)).stdout);


		console.log("\n▶ Seen: a call every 10 seconds for twice the limit");
		for (let i = 0; i < 6; i++) {
			await sleep(10_000);
			await sh(sandbox, BEAT);
		}
		say("runningWhileSeen", (await modalSandboxes.running(REPO)) !== null);


		console.log("\n▶ Not seen, but a change is being made: nothing calls for twice the limit");
		await sh(sandbox, `mkdir ${TOOLS_DIR}/run.lock`);
		await sleep(LIMIT_MS * 2);
		say("runningWhileAChangeIsMade", (await modalSandboxes.running(REPO)) !== null);


		console.log("\n▶ Not seen and nothing using it");
		// The change ends and, as the bridge would when a tab was looked at
		// last, one final call: the limit is counted from here.
		await sh(sandbox, `rm -rf ${TOOLS_DIR}/run.lock; ${BEAT}`);
		const quietFrom = Date.now();
		say("afterTheCallsStopped", await untilGone(LIMIT_MS + 60_000));
		say("secondsFromLastCallToGone", Math.round((Date.now() - quietFrom) / 1000));


		console.log("\n▶ Opened again: its files should be there");
		sandbox = await modalSandboxes.open(REPO, {});
		say("startAfterTheWatchdog", sandbox.start);
		say("markAfterTheWatchdog", (await sh(sandbox, `cat ${TOOLS_DIR}/mark-before-watchdog 2>/dev/null || echo missing`)).stdout);
		say("proxyLog", (await sh(sandbox, `cat ${MODAL_LOG_DIR}/*proxy*.log ${MODAL_LOG_DIR}/*node*.log 2>/dev/null | tail -n 4`)).stdout);


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 900)}`);
	} finally {
		console.log("\nCleaning up…");
		say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
		writeFileSync(path.join(process.cwd(), "scripts/modal-trial/watchdog-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), site: REPO, results }, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/watchdog-results.json");
	}


}

main();
