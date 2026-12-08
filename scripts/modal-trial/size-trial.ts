// @/scripts/modal-trial/size-trial.ts
//
// What the processor share a sandbox asks for (RESOURCES in
// services/dev-environment/providers/modal/provider.ts) does to how fast a
// site works. Modal bills the share every second, so a small one is cheap;
// this measures what it costs in speed. Run it once per share and compare:
//
//   - installing the site's packages
//   - `next dev` coming up, the first page (a cold compile), the same page
//     again, and the page after one of its files is edited
//   - a fixed piece of arithmetic on one thread, and on four at once, which
//     shows how much processor the sandbox really gets beyond its share
//
// It throws that site's sandbox away at the start and the end, so it only
// runs in a Modal app of its own: it refuses the production app's name.
// Nothing in the site's repository is changed, and the database is not
// touched.
//
// From the repository's root, once for each share:
//
//   MODAL_SANDBOX_CPU=1 MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/size-trial.ts [repo]
//   MODAL_SANDBOX_CPU=0.25 MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/size-trial.ts [repo]
//
// Not part of the app. Results are printed and saved to size-results.json,
// one entry per share.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { APP_DIR, repoUrlFor } from "@/services/dev-environment/config";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";
import type { DevSandbox } from "@/services/dev-environment/providers/types";






const REPO = process.argv[2] ?? "new-test-repo";
const SHARE = process.env.MODAL_SANDBOX_CPU || "0.25 (the default)";
const PORT = 3111;
const RESULTS_FILE = path.join(process.cwd(), "scripts/modal-trial/size-results.json");
const results: Record<string, unknown> = {};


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

// A fixed amount of arithmetic, timed, on `threads` threads at once.
function arithmetic(threads: number) {
	const work = `let x = 0; for (let i = 0; i < 4e8; i++) { x += i % 7; }`;
	return [
		`start=$(date +%s%N)`,
		`for n in $(seq ${threads}); do node -e '${work}' & done; wait`,
		`echo "$(( ($(date +%s%N) - start) / 1000000 ))ms"`,
	].join("; ");
}

// How long one request for the home page takes, as curl measures it.
const PAGE = `curl -s -o /dev/null -w '%{http_code} in %{time_total}s' --max-time 170 http://localhost:${PORT}/`;






async function main() {


	const appName = process.env.MODAL_APP_NAME || "";
	if (!appName || appName === "harness-dev-env") {
		console.log("Set MODAL_APP_NAME to a trial app (for example harness-trial). This trial throws a site's sandbox away, so it does not run in the production app.");
		return;
	}


	try {


		console.log(`\n▶ A sandbox asking for ${SHARE} of a core (${REPO}, Modal app ${appName})`);
		say("removedBefore", await modalSandboxes.remove(REPO));
		const opened = await timed(() => modalSandboxes.open(REPO, { expectFresh: true }));
		const sandbox = opened.value;
		say("openMs", opened.ms);
		say("processorsSeen", (await sh(sandbox, "nproc")).stdout);


		console.log("\n▶ The processor it really gets");
		say("arithmeticOneThread", (await sh(sandbox, arithmetic(1))).stdout);
		say("arithmeticFourThreads", (await sh(sandbox, arithmetic(4))).stdout);


		console.log("\n▶ The site's packages");
		const setup = await timed(() => sh(sandbox, [
			`git clone -q ${repoUrlFor(REPO)} ${APP_DIR}`,
			`cd ${APP_DIR}`,
			`if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --silent || npm install --no-audit --no-fund --silent;`,
			`elif [ -f pnpm-lock.yaml ]; then corepack pnpm install --frozen-lockfile;`,
			`else npm install --no-audit --no-fund --silent; fi`,
		].join("\n")));
		say("cloneAndInstall", `exit ${setup.value.exitCode} in ${Math.round(setup.ms / 1000)}s ${setup.value.exitCode === 0 ? "" : `${setup.value.stderr} ${setup.value.stdout}`.slice(-400)}`);
		say("siteSize", (await sh(sandbox, `du -sh ${APP_DIR} | cut -f1`)).stdout);


		console.log("\n▶ next dev, and the pages it compiles");
		const ready = await sh(sandbox, [
			`cd ${APP_DIR}`,
			`start=$(date +%s%N)`,
			`nohup npx next dev -p ${PORT} > /tmp/size-trial-dev.log 2>&1 &`,
			`for i in $(seq 240); do grep -q -i -E "ready|error" /tmp/size-trial-dev.log && break; sleep 0.5; done`,
			`echo "$(( ($(date +%s%N) - start) / 1000000 ))ms | $(grep -i -E "ready|error" /tmp/size-trial-dev.log | head -1)"`,
		].join("\n"));
		say("devServerReady", ready.stdout);
		say("firstPage", (await sh(sandbox, PAGE)).stdout);
		say("samePageAgain", (await sh(sandbox, PAGE)).stdout);
		const edited = await sh(sandbox, [
			`cd ${APP_DIR}`,
			`page=$(ls app/page.tsx src/app/page.tsx app/page.jsx app/page.js 2>/dev/null | head -1)`,
			`test -n "$page" || { echo "no home page file found"; exit 0; }`,
			`echo "// size trial" >> "$page"`,
			`sleep 0.2`,
			`echo "$page: $(${PAGE})"`,
		].join("\n"));
		say("pageAfterAnEdit", edited.stdout);
		say("arithmeticFourThreadsWithDevServer", (await sh(sandbox, arithmetic(4))).stdout);
		say("memory", (await sh(sandbox, `ps -eo rss= | awk '{ s += $1 } END { printf "%d MiB in all processes", s / 1024 }'`)).stdout);
		say("devLogTail", (await sh(sandbox, "tail -c 500 /tmp/size-trial-dev.log")).stdout);


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 900)}`);
	} finally {
		console.log("\nCleaning up…");
		say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
		const all = existsSync(RESULTS_FILE) ? JSON.parse(readFileSync(RESULTS_FILE, "utf8")) : {};
		all[`cpu ${SHARE}`] = { ranAt: new Date().toISOString(), site: REPO, results };
		writeFileSync(RESULTS_FILE, `${JSON.stringify(all, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/size-results.json");
	}


}

main();
