// @/scripts/modal-trial/open-trial.ts
//
// A real site opened on Modal, through the dev environment's own code: the
// same openDevEnvironment the editor calls, with the provider switched to
// Modal for this one process. It clones the site with a GitHub App token
// added outside the sandbox, installs its packages, starts `next dev`, the
// proxy and opencode, and syncs with main. Then it stops the sandbox and
// opens it again from what Modal saved.
//
// It changes nothing in the site: no edit, no agent run, no publish. It does
// copy the sandbox model key (SANDBOX_ANTHROPIC_API_KEY, or ANTHROPIC_API_KEY
// when that is not set) into Modal's secret store, which is where Modal
// reads it from.
//
// From the repository's root, for the small test site:
//
//   DEV_ENV_PROVIDER=modal MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/open-trial.ts new-test-repo
//
// Not part of the app. Results are printed and saved to open-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { getChanges, heartbeat, openDevEnvironment, stopDevEnvironment } from "@/services/dev-environment";
import { devSandboxProviderName } from "@/services/dev-environment/providers";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";






const REPO = process.argv[2] ?? "new-test-repo";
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

// Every body read to the end (an unread one would hold the sandbox up).
async function page(url: string) {
	try {
		const response = await fetch(url);
		const body = await response.text();
		const title = /<title>([^<]*)<\/title>/i.exec(body)?.[1] ?? "";
		return `${response.status}, ${Math.round(body.length / 1024)} KB, title "${title.slice(0, 60)}", bridge ${body.includes("__harness") ? "present" : "MISSING"}`;
	} catch (error) {
		return `failed: ${String((error as Error).message).slice(0, 100)}`;
	}
}

async function untilStopped() {
	const started = Date.now();
	while (Date.now() - started < 120_000) {
		if (!(await heartbeat(REPO)).running) {
			return `stopped after ${Math.round((Date.now() - started) / 1000)}s`;
		}
		await sleep(2000);
	}
	return "still running after 120s";
}






async function main() {


	if (devSandboxProviderName() !== "modal") {
		console.log("DEV_ENV_PROVIDER is not \"modal\": this would open the site's real Vercel sandbox. Stopping.");
		return;
	}
	say("site", REPO);
	say("modelKeyCopiedToModal", process.env.SANDBOX_ANTHROPIC_API_KEY ? "SANDBOX_ANTHROPIC_API_KEY" : "ANTHROPIC_API_KEY (no key of its own is set for sandboxes)");


	try {


		console.log("\n▶ Nothing left from an earlier run");
		say("removedBefore", await modalSandboxes.remove(REPO));


		console.log("\n▶ First open: clone, install, start the servers, sync with main");
		const first = await timed(() => openDevEnvironment(REPO));
		say("firstOpenSeconds", Math.round(first.ms / 100) / 10);
		say("sandbox", first.value.sandboxName);
		say("previewHost", new URL(first.value.previewUrl).host.replace(/^[^.]+/, "<random>"));
		say("sync", first.value.sync);
		say("unpublishedChanges", first.value.changedFiles.length);
		say("preview", await page(first.value.previewUrl));
		say("bridgeScript", await fetch(`${first.value.previewUrl}/__harness/bridge.js`).then(async (response) => `${response.status}, ${Math.round((await response.text()).length / 1024)} KB`));


		console.log("\n▶ How big it is");
		const live = await modalSandboxes.running(REPO);
		if (live) {
			const size = await live.runCommand({ cmd: "bash", args: ["-c", [
				`cd /vercel/sandbox/app`,
				`echo "site=$(du -sh . | cut -f1) packages=$(du -sh node_modules 2>/dev/null | cut -f1) buildCache=$(du -sh .next 2>/dev/null | cut -f1) git=$(du -sh .git | cut -f1)"`,
				`echo "files=$(git ls-files | wc -l) processesRssMiB=$(ps -eo rss= | awk '{s+=$1} END {print int(s/1024)}')"`,
				`ps -eo rss=,args= --sort=-rss | head -3 | awk '{printf "%dMiB %s %s; ", $1/1024, $2, $3}'`,
			].join("\n")] });
			say("size", (await size.stdout()).trim().replace(/\n/g, " | "));
		}


		console.log("\n▶ While it runs");
		const second = await timed(() => openDevEnvironment(REPO));
		say("secondOpenSeconds", Math.round(second.ms / 100) / 10);
		say("sameAddress", second.value.previewUrl === first.value.previewUrl);
		say("heartbeat", await heartbeat(REPO));
		const changes = await getChanges(REPO);
		say("changesRead", `${changes.files.length} unpublished files`);


		console.log("\n▶ Stop, then open again from what Modal saved");
		await stopDevEnvironment(REPO);
		say("afterStop", await untilStopped());
		const again = await timed(() => openDevEnvironment(REPO));
		say("reopenSeconds", Math.round(again.ms / 100) / 10);
		say("addressChanged", again.value.previewUrl !== first.value.previewUrl);
		say("syncAfterReopen", again.value.sync);
		say("previewAfterReopen", await page(again.value.previewUrl));


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 900)}`);
	} finally {
		console.log("\nCleaning up…");
		await stopDevEnvironment(REPO).catch(() => undefined);
		say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
		writeFileSync(path.join(process.cwd(), "scripts/modal-trial/open-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/open-results.json");
	}


}

main().then(() => process.exit(0), (error) => {
	console.log(`\nStopped: ${String((error as Error)?.message ?? error).slice(0, 600)}`);
	process.exit(1);
});
