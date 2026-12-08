// @/scripts/modal-trial/provider-trial.ts
//
// The Modal provider (services/dev-environment/providers/modal/provider.ts)
// driven for real, through the same interface the dev environment uses:
// open, run, write, start a server, stop, open again from saved files, two
// opens at once, rebuild. It uses a made-up site name, so no real site and
// no repository is involved, and it never calls setNetworkAccess (which the
// provider still refuses).
//
// From the repository's root (react-server is the condition under which
// "server-only" is an empty module, as it is inside Next):
//
//   MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/provider-trial.ts
//
// Not part of the app. Results are printed and saved to provider-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { PREVIEW_PORT, sandboxNameFor } from "@/services/dev-environment/config";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";
import type { DevSandbox } from "@/services/dev-environment/providers/types";






const REPO = "trial-provider";
const NAME = sandboxNameFor(REPO);
const results: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));


function say(key: string, value: unknown) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function timed<T>(work: () => Promise<T>) {
	const started = Date.now();
	const value = await work();
	return { value, ms: Date.now() - started };
}

async function sh(sandbox: DevSandbox, script: string) {
	const run = await sandbox.runCommand({ cmd: "bash", args: ["-c", script] });
	return { exitCode: run.exitCode, stdout: (await run.stdout()).trim(), stderr: (await run.stderr()).trim() };
}

// Every body read to the end (an unread one would hold the sandbox up).
async function get(url: string) {
	try {
		const response = await fetch(url);
		return `${response.status} ${(await response.text()).slice(0, 40)}`;
	} catch (error) {
		return `failed: ${String((error as Error).message).slice(0, 80)}`;
	}
}

async function untilGone(label: string) {
	const started = Date.now();
	while (Date.now() - started < 120_000) {
		if (!(await modalSandboxes.running(REPO))) {
			return `${label} after ${Math.round((Date.now() - started) / 1000)}s`;
		}
		await sleep(2000);
	}
	return "still running after 120s";
}






async function main() {
try {


	console.log("\n▶ Start clean");
	say("removedBefore", await modalSandboxes.remove(REPO));
	say("runningBeforeAnyOpen", (await modalSandboxes.running(REPO)) !== null);
	say("keepAliveBeforeAnyOpen", await modalSandboxes.keepAlive(REPO));


	console.log("\n▶ First open (nothing to restore)");
	const first = await timed(() => modalSandboxes.open(REPO));
	const sandbox = first.value;
	say("firstOpenMs", first.ms);
	say("name", sandbox.name === NAME);
	const address = sandbox.domain(PREVIEW_PORT);
	say("previewAddress", address.replace(/\/\/[^.]+\./, "//<random>."));

	const echo = await sh(sandbox, "echo out; echo err >&2; exit 7");
	say("commandResult", `${echo.exitCode} / ${echo.stdout} / ${echo.stderr}`);
	const where = await sandbox.runCommand({ cmd: "bash", args: ["-c", "pwd; echo $GREETING"], cwd: "/tmp", env: { GREETING: "hello" } });
	say("cwdAndEnv", (await where.stdout()).trim().replace(/\n/g, " / "));

	// Files into folders that do not exist yet, text and bytes, as runHelper and the photo upload do.
	const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
	const wrote = await timed(() => sandbox.writeFiles([
		{ path: "/vercel/sandbox/.harness/run-abc/helper.mjs", content: "console.log('helper ran')\n" },
		{ path: "/vercel/sandbox/.harness/run-abc/payload.json", content: JSON.stringify({ a: 1 }) },
		{ path: "/vercel/sandbox/app/public/uploads/2026/photo.bin", content: bytes },
		{ path: "/vercel/sandbox/app/marker.txt", content: "kept" },
	]));
	say("writeFourFilesMs", wrote.ms);
	const read = await sh(sandbox, "node /vercel/sandbox/.harness/run-abc/helper.mjs; cat /vercel/sandbox/.harness/run-abc/payload.json; echo; od -An -tu1 /vercel/sandbox/app/public/uploads/2026/photo.bin | tr -s ' '");
	say("filesReadBack", read.stdout.replace(/\n/g, " / "));

	// A server started and left running, through the supervisor.
	await sandbox.writeFiles([{ path: "/vercel/sandbox/app/server.js", content: `require("http").createServer((q, r) => r.end("served " + process.env.WHO)).listen(${PREVIEW_PORT});\n` }]);
	await sandbox.startCommand({ cmd: "node", args: ["server.js"], cwd: "/vercel/sandbox/app", env: { WHO: "by-supervisor" } });
	await sh(sandbox, `for i in $(seq 1 30); do curl -s -m 2 http://localhost:${PREVIEW_PORT}/ >/dev/null && break; sleep 0.5; done`);
	say("serverFromOutside", await get(address));


	console.log("\n▶ Open again while it runs, and look without waking");
	const second = await timed(() => modalSandboxes.open(REPO));
	say("secondOpenMs", second.ms);
	say("sameAddress", second.value.domain(PREVIEW_PORT) === address);
	say("running", (await modalSandboxes.running(REPO)) !== null);
	say("keepAlive", await modalSandboxes.keepAlive(REPO));
	const seen = await modalSandboxes.inspectRunning(NAME, "echo mark=abc; cat /vercel/sandbox/app/marker.txt");
	say("inspectRunning", seen ? seen.stdout.trim().replace(/\n/g, " / ") : null);
	try {
		await modalSandboxes.setNetworkAccess(sandbox, { repoName: REPO });
		say("setNetworkAccess", "allowed (unexpected)");
	} catch (error) {
		say("setNetworkAccess", `refused: ${(error as Error).message}`);
	}


	console.log("\n▶ Stop, then an open straight away (while it is still ending)");
	const stopped = await timed(() => sandbox.stop());
	say("stopReturnedMs", stopped.ms);
	const again = await timed(() => modalSandboxes.open(REPO));
	const restored = again.value;
	say("openAfterStopMs", again.ms);
	const kept = await sh(restored, `cat /vercel/sandbox/app/marker.txt; test -f /vercel/sandbox/app/public/uploads/2026/photo.bin && echo photo-kept; pgrep -f "[s]erver.js" >/dev/null && echo server-running || echo server-not-running; ls /opt/harness/queue | wc -l`);
	say("afterRestore", kept.stdout.replace(/\n/g, " | "));
	say("addressChanged", restored.domain(PREVIEW_PORT) !== address);
	await restored.startCommand({ cmd: "node", args: ["server.js"], cwd: "/vercel/sandbox/app", env: { WHO: "after-restore" } });
	await sh(restored, `for i in $(seq 1 30); do curl -s -m 2 http://localhost:${PREVIEW_PORT}/ >/dev/null && break; sleep 0.5; done`);
	say("serverAfterRestore", await get(restored.domain(PREVIEW_PORT)));
	say("oldAddressNow", await get(address));


	console.log("\n▶ Stopped, then three opens at the same moment");
	await sh(restored, "echo second-session > /vercel/sandbox/app/marker.txt");
	await restored.stop();
	const race = await timed(() => Promise.all([modalSandboxes.open(REPO), modalSandboxes.open(REPO), modalSandboxes.open(REPO)]));
	say("threeOpensMs", race.ms);
	say("allTheSameSandbox", new Set(race.value.map((one) => one.domain(PREVIEW_PORT))).size === 1);
	say("filesFromTheLastSession", (await sh(race.value[0], "cat /vercel/sandbox/app/marker.txt")).stdout);


	console.log("\n▶ A stop through inspectRunning (the dashboard's stop after a read)");
	const look = await modalSandboxes.inspectRunning(NAME, "echo still-here");
	say("lookBeforeStop", look?.stdout.trim() ?? null);
	await look?.stop();
	say("goneAfterThatStop", await untilGone("gone"));
	say("inspectWhenStopped", await modalSandboxes.inspectRunning(NAME, "echo should-not-run"));
	say("keepAliveWhenStopped", await modalSandboxes.keepAlive(REPO));


	console.log("\n▶ Rebuild: remove, then open must start from nothing");
	const removed = await timed(() => modalSandboxes.remove(REPO));
	say("removed", removed.value);
	say("removeMs", removed.ms);
	const fresh = await timed(() => modalSandboxes.open(REPO));
	say("openAfterRemoveMs", fresh.ms);
	say("oldFilesGone", (await sh(fresh.value, "test -f /vercel/sandbox/app/marker.txt && echo STILL-THERE || echo gone")).stdout);
	say("imageStillHasItsTools", (await sh(fresh.value, "test -x /home/vercel-sandbox/.opencode/bin/opencode && pgrep -f supervisor.mjs >/dev/null && echo yes || echo no")).stdout);


} catch (error) {
	say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 600)}`);
} finally {
	console.log("\nCleaning up…");
	say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
	writeFileSync(path.join(process.cwd(), "scripts/modal-trial/provider-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, "\t")}\n`);
	console.log("Saved to scripts/modal-trial/provider-results.json");
}

}

main().then(() => process.exit(0));
