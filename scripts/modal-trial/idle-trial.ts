// @/scripts/modal-trial/idle-trial.ts
//
// Step 5 of the move to Modal, tried for real: an editor that has gone idle
// gets its sandbox stopped by the server (heartbeat in
// services/dev-environment/index.ts), because on Modal an open tab keeps a
// sandbox up by itself. It must NOT be stopped when another editor has
// shown itself lately or when something is changing the site.
//
// The editor's side (when it decides it is idle) is not run here: that is
// a browser. This calls what the editor's request calls.
//
// From the repository's root, for the small test site:
//
//   DEV_ENV_PROVIDER=modal MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/idle-trial.ts new-test-repo
//
// Not part of the app. It edits nothing in the site.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { heartbeat, openDevEnvironment } from "@/services/dev-environment";
import { TOOLS_DIR } from "@/services/dev-environment/config";
import { devSandboxProviderName } from "@/services/dev-environment/providers";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";






const REPO = process.argv[2] ?? "new-test-repo";
const BEAT_MARK = `${TOOLS_DIR}/last-beat`;
const RUN_LOCK = `${TOOLS_DIR}/run.lock`;
const results: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));


function say(key: string, value: unknown) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

// A command in the running sandbox, the way the test sets a scene.
async function inSandbox(script: string) {
	const sandbox = await modalSandboxes.running(REPO);
	if (!sandbox) {
		return "(not running)";
	}
	const run = await sandbox.runCommand({ cmd: "bash", args: ["-c", script] });
	return (await run.stdout()).trim();
}

async function isRunning() {
	return (await modalSandboxes.running(REPO)) !== null;
}






async function main() {


	if (devSandboxProviderName() !== "modal") {
		console.log("DEV_ENV_PROVIDER is not \"modal\". Stopping.");
		return;
	}


	try {


		console.log("\n▶ A site open in an editor");
		await modalSandboxes.remove(REPO);
		const opened = await openDevEnvironment(REPO);
		say("opened", opened.sandboxName);
		say("openLeftABeatMark", await inSandbox(`test -f ${BEAT_MARK} && echo yes || echo no`));


		console.log("\n▶ A heartbeat from an editor someone is working in");
		await inSandbox(`touch -d '20 minutes ago' ${BEAT_MARK}`);
		say("heartbeat", await heartbeat(REPO));
		say("beatMarkAgeSeconds", await inSandbox(`echo $(( $(date +%s) - $(stat -c %Y ${BEAT_MARK}) ))`));


		console.log("\n▶ One editor goes idle while another was active a moment ago");
		say("idleNotice", await heartbeat(REPO, { idle: true }));
		say("stillRunning", await isRunning());


		console.log("\n▶ An editor goes idle while a change is being made (no recent heartbeat)");
		await inSandbox(`touch -d '20 minutes ago' ${BEAT_MARK}; mkdir -p ${RUN_LOCK}`);
		say("idleNotice", await heartbeat(REPO, { idle: true }));
		say("stillRunning", await isRunning());
		await inSandbox(`rmdir ${RUN_LOCK}`);


		console.log("\n▶ The only editor goes idle: nobody else for 20 minutes, nothing changing");
		await inSandbox(`touch -d '20 minutes ago' ${BEAT_MARK}`);
		const started = Date.now();
		say("idleNotice", await heartbeat(REPO, { idle: true }));
		say("idleNoticeTookMs", Date.now() - started);
		await sleep(1500);
		say("stillRunning", await isRunning());
		say("heartbeatAfterwards", await heartbeat(REPO));
		say("idleNoticeWhenAlreadyStopped", await heartbeat(REPO, { idle: true }));


		console.log("\n▶ Someone comes back: the editor opens it again");
		const again = Date.now();
		const reopened = await openDevEnvironment(REPO);
		say("reopenSeconds", Math.round((Date.now() - again) / 100) / 10);
		say("sync", reopened.sync);
		say("beatMarkIsFresh", Number(await inSandbox(`echo $(( $(date +%s) - $(stat -c %Y ${BEAT_MARK}) ))`)) < 60);
		const response = await fetch(reopened.previewUrl);
		say("preview", `${response.status}, ${Math.round((await response.text()).length / 1024)} KB`);


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 900)}`);
	} finally {
		console.log("\nCleaning up…");
		say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
		writeFileSync(path.join(process.cwd(), "scripts/modal-trial/idle-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/idle-results.json");
	}


}

main().then(() => process.exit(0), (error) => {
	console.log(`\nStopped: ${String((error as Error)?.message ?? error).slice(0, 600)}`);
	process.exit(1);
});
