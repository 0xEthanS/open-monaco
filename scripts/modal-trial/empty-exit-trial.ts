// @/scripts/modal-trial/empty-exit-trial.ts
//
// A sandbox with no servers ends itself. On 2026-12-03 an open hung on its
// first file write, before any server was started. That write, a command
// from outside that never ended, held the sandbox past its idle limit; there
// was no proxy (its watchdog) and no editor to stop it, and it ran for its
// whole 24 hours. The supervisor now ends when nothing it started is running
// and nothing has used the sandbox for a while (supervisor-script.ts), and
// the main command writes the current supervisor over the one a sandbox was
// saved with (MODAL_MAIN_COMMAND in image.ts). This asks, on Modal:
//
//   - does a sandbox start with the new main command at all
//   - does a sandbox started from saved files that hold an older supervisor
//     come up running the current one
//   - with a command from outside left running and no server started, does
//     the sandbox end, how soon, and are its files saved
//
// The limit is 30 seconds here (HARNESS_EMPTY_LIMIT_MS), ten minutes for real.
// It makes its own unnamed sandboxes in a Modal app of its own and touches no
// site's sandbox and no database.
//
// From the repository's root:
//
//   node --import tsx --env-file=.env.local scripts/modal-trial/empty-exit-trial.ts
//
// Not part of the app. Results are printed and saved to empty-exit-results.json.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { ModalClient, type Sandbox } from "modal";

import { MODAL_IMAGE_BASE, MODAL_LOG_DIR, MODAL_MAIN_COMMAND, MODAL_SUPERVISOR_FILE, modalImageCommands } from "@/services/dev-environment/providers/modal/image";
import { SUPERVISOR_SCRIPT } from "@/services/dev-environment/providers/modal/supervisor-script";






const APP_NAME = "harness-trial";
const LIMIT_MS = 30 * 1000;
const COMMAND = ["env", `HARNESS_EMPTY_LIMIT_MS=${LIMIT_MS}`, ...MODAL_MAIN_COMMAND];
const CURRENT = createHash("sha256").update(SUPERVISOR_SCRIPT.trimStart()).digest("hex");

const results: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));


function say(key: string, value: unknown) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function sh(sandbox: Sandbox, script: string) {
	const run = await sandbox.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe", timeoutMs: 60 * 1000 });
	const [stdout, stderr] = await Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]);
	return (stdout + stderr).trim();
}

const supervisorOnDisk = (sandbox: Sandbox) => sh(sandbox, `sha256sum ${MODAL_SUPERVISOR_FILE} | cut -d" " -f1`);






async function main() {


	const modal = new ModalClient();
	const app = await modal.apps.fromName(APP_NAME, { createIfMissing: true });
	const image = await modal.images.fromRegistry(MODAL_IMAGE_BASE).dockerfileCommands(modalImageCommands()).build(app);
	const options = { command: COMMAND, timeoutMs: 10 * 60 * 1000, idleTimeoutMs: 5 * 60 * 1000, cpu: 0.25, memoryMiB: 1024, experimentalOptions: { enable_exit_snapshot: true } };

	let first: Sandbox | null = null;
	let second: Sandbox | null = null;
	const images: string[] = [];


	try {


		// ============================================
		// 1. A sandbox starts with the new main command
		// ============================================
		console.log("\n1. A new sandbox");
		first = await modal.sandboxes.create(app, image, options as never);
		await sleep(3000);
		say("first: supervisor log", (await sh(first, `tail -2 ${MODAL_LOG_DIR}/supervisor.log`)).replace(/\s+/g, " "));
		say("first: runs the current supervisor", (await supervisorOnDisk(first)) === CURRENT);


		// ============================================
		// 2. Saved with an older supervisor, started again with the current one
		// ============================================
		console.log("\n2. Started from saved files that hold an older supervisor");
		await sh(first, `echo "// an older supervisor" > ${MODAL_SUPERVISOR_FILE}; echo kept > /opt/harness/marker.txt`);
		await first.terminate({ wait: true } as never);
		const saved = await first.experimentalGetExitSnapshot({ timeoutMs: 120 * 1000 });
		images.push(saved.imageId);
		first = null;
		second = await modal.sandboxes.create(app, saved, options as never);
		await sleep(3000);
		say("second: its files came back", (await sh(second, "cat /opt/harness/marker.txt")) === "kept");
		say("second: runs the current supervisor", (await supervisorOnDisk(second)) === CURRENT);
		say("second: supervisor log", (await sh(second, `tail -1 ${MODAL_LOG_DIR}/supervisor.log`)).replace(/\s+/g, " "));


		// ============================================
		// 3. A command from outside that never ends, and no server
		// ============================================
		console.log(`\n3. A stuck command from outside, no server (limit ${LIMIT_MS / 1000}s)`);
		// Started and never read or waited for, as the hung write was.
		void second.exec(["sleep", "3600"], { stdout: "ignore", stderr: "ignore" }).catch(() => undefined);
		const from = Date.now();
		let ended: number | null = null;
		while (Date.now() - from < 3 * 60 * 1000) {
			await sleep(5000);
			if ((await second.poll()) !== null) {
				ended = Math.round((Date.now() - from) / 1000);
				break;
			}
		}
		say("second: ended by itself", ended !== null);
		say("second: seconds until it had ended", ended);
		if (ended !== null) {
			const after = await second.experimentalGetExitSnapshot({ timeoutMs: 120 * 1000 });
			images.push(after.imageId);
			say("second: its files were saved as it ended", true);
			second = null;
		}


	} catch (error) {
		say("FAILED", String((error as Error)?.message ?? error).slice(0, 400));
	} finally {
		await first?.terminate().catch(() => undefined);
		await second?.terminate().catch(() => undefined);
		for (const imageId of images) {
			await modal.images.delete(imageId).catch(() => undefined);
		}
	}


	writeFileSync(path.join(process.cwd(), "scripts/modal-trial/empty-exit-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), limitMs: LIMIT_MS, ...results }, null, "\t")}\n`);


}


main().then(() => process.exit(0)).catch((error) => {
	console.error(error);
	process.exit(1);
});
