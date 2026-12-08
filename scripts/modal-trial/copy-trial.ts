// @/scripts/modal-trial/copy-trial.ts
//
// The recorded copy (the provider's checkpoint, and the order open starts a
// sandbox from: services/dev-environment/providers/modal/provider.ts) driven
// for real on a site-sized filesystem. It answers what reading the code
// could not:
//
//   - how long a copy takes with a real site's packages in the sandbox, and
//     whether the sandbox goes on working while and after one is taken
//   - that an open prefers the last sandbox's own files ("restored")
//   - that with those gone it starts from the recorded copy ("checkpoint"),
//     with what was written before the copy and not what came after
//   - whether a sandbox still works, and still saves its files as it ends,
//     once the image it was started from has been deleted (which decides
//     whether a replaced copy can be deleted instead of left to expire)
//   - that with every copy gone the start says so ("lost")
//
// It needs a real repository (making a sandbox needs a GitHub token for it)
// and throws that site's sandbox away at the start and the end, so it only
// runs in a Modal app of its own: it refuses the production app's name.
// The database is not touched.
//
// From the repository's root:
//
//   MODAL_APP_NAME=harness-trial node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/copy-trial.ts [repo]
//
// Not part of the app. Results are printed and saved to copy-results.json.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { ModalClient } from "modal";

import { APP_DIR, repoUrlFor, TOOLS_DIR } from "@/services/dev-environment/config";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";
import type { DevSandbox } from "@/services/dev-environment/providers/types";






const REPO = process.argv[2] ?? "new-test-repo";
const results: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Every image this trial made, so all of them are deleted at the end.
const images: string[] = [];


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

// Which of the trial's marks are in the sandbox, and whether the packages are.
async function look(sandbox: DevSandbox) {
	const seen = await sh(sandbox, [
		`cd ${TOOLS_DIR} 2>/dev/null && ls mark-* 2>/dev/null | tr '\n' ' '`,
		`echo "| packages=$(test -d ${APP_DIR}/node_modules && echo kept || echo none)"`,
	].join("; "));
	return seen.stdout;
}

async function mark(sandbox: DevSandbox, name: string) {
	await sandbox.writeFiles([{ path: `${TOOLS_DIR}/mark-${name}`, content: name }]);
}

async function untilGone() {
	const started = Date.now();
	while (Date.now() - started < 120_000) {
		if (!(await modalSandboxes.running(REPO))) {
			return `gone after ${Math.round((Date.now() - started) / 1000)}s`;
		}
		await sleep(2000);
	}
	return "still running after 120s";
}

async function copy(sandbox: DevSandbox, label: string) {
	const taken = await timed(() => modalSandboxes.checkpoint(sandbox));
	images.push(taken.value.imageId);
	say(`${label}Ms`, taken.ms);
	return taken.value.imageId;
}






async function main() {


	const appName = process.env.MODAL_APP_NAME || "";
	if (!appName || appName === "harness-dev-env") {
		console.log("Set MODAL_APP_NAME to a trial app (for example harness-trial). This trial throws a site's sandbox away, so it does not run in the production app.");
		return;
	}


	try {


		console.log(`\n▶ Start clean (${REPO}, Modal app ${appName})`);
		say("removedBefore", await modalSandboxes.remove(REPO));


		console.log("\n▶ A sandbox with a real site in it");
		const first = await timed(() => modalSandboxes.open(REPO, { expectFresh: true }));
		let sandbox = first.value;
		say("firstOpenMs", first.ms);
		say("firstStart", sandbox.start);
		const setup = await timed(() => sh(sandbox, [
			`git clone -q ${repoUrlFor(REPO)} ${APP_DIR}`,
			`cd ${APP_DIR}`,
			// As installDependencies in index.ts: a lockfile npm ci refuses
			// (out of step with package.json) falls back to npm install.
			`if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --silent || npm install --no-audit --no-fund --silent;`,
			`elif [ -f pnpm-lock.yaml ]; then corepack pnpm install --frozen-lockfile;`,
			`else npm install --no-audit --no-fund --silent; fi`,
		].join("\n")));
		say("cloneAndInstall", `exit ${setup.value.exitCode} in ${Math.round(setup.ms / 1000)}s ${setup.value.exitCode === 0 ? "" : `${setup.value.stderr} ${setup.value.stdout}`.slice(-400)}`);
		say("siteSize", (await sh(sandbox, `du -sh ${APP_DIR} | cut -f1`)).stdout);
		await mark(sandbox, "one");


		console.log("\n▶ A recorded copy of the running sandbox");
		const firstCopy = await copy(sandbox, "firstCopy");
		say("stillWorksAfterACopy", (await sh(sandbox, "echo yes")).stdout);
		say("stillTheRunningOne", (await modalSandboxes.running(REPO)) !== null);
		await mark(sandbox, "two");
		const secondCopy = await copy(sandbox, "secondCopyOfLittleNew");
		await mark(sandbox, "three");


		console.log("\n▶ Stopped, then opened: the last sandbox's own files come first");
		await sandbox.stop();
		say("afterStop", await untilGone());
		const restored = await timed(() => modalSandboxes.open(REPO, { checkpointImageId: secondCopy }));
		sandbox = restored.value;
		say("openFromOwnFilesMs", restored.ms);
		say("startWithBothCopies", sandbox.start);
		say("hasAfterOwnFiles", await look(sandbox));


		console.log("\n▶ Those files gone: the recorded copy is what it starts from");
		say("removedOwnFiles", await modalSandboxes.remove(REPO));
		const fallback = await timed(() => modalSandboxes.open(REPO, { checkpointImageId: secondCopy }));
		sandbox = fallback.value;
		say("openFromCopyMs", fallback.ms);
		say("startWithOnlyTheCopy", sandbox.start);
		say("hasAfterCopy", await look(sandbox));


		console.log("\n▶ The image a running sandbox was started from is deleted under it");
		const modal = new ModalClient();
		say("deletedItsImage", await modal.images.delete(secondCopy).then(() => "deleted", (error) => `refused: ${String(error).slice(0, 200)}`));
		say("deletedTheOlderImage", await modal.images.delete(firstCopy).then(() => "deleted", (error) => `refused: ${String(error).slice(0, 200)}`));
		say("worksWithoutItsImage", (await sh(sandbox, `ls ${APP_DIR}/node_modules | wc -l`)).stdout);
		await mark(sandbox, "four");
		const laterCopy = await copy(sandbox, "copyAfterItsImageWasDeleted").catch((error) => {
			say("copyAfterItsImageWasDeleted", `failed: ${String(error).slice(0, 300)}`);
			return null;
		});
		await sandbox.stop();
		say("afterSecondStop", await untilGone());
		const afterDelete = await timed(() => modalSandboxes.open(REPO, {}));
		sandbox = afterDelete.value;
		say("startAfterItsImageWasDeleted", sandbox.start);
		say("hasAfterItsImageWasDeleted", await look(sandbox));


		console.log("\n▶ Every copy gone: the start says so");
		say("removedOwnFilesAgain", await modalSandboxes.remove(REPO));
		const lost = await timed(() => modalSandboxes.open(REPO, { checkpointImageId: secondCopy }));
		sandbox = lost.value;
		say("openWithNothingLeftMs", lost.ms);
		say("startWithNothingLeft", sandbox.start);
		say("hasWithNothingLeft", await look(sandbox));


		if (laterCopy) {
			console.log("\n▶ The copy taken after the deletion can still be started from");
			say("removedOnceMore", await modalSandboxes.remove(REPO));
			const fromLater = await modalSandboxes.open(REPO, { checkpointImageId: laterCopy });
			say("startFromTheLaterCopy", fromLater.start);
			say("hasFromTheLaterCopy", await look(fromLater));
		}


	} catch (error) {
		say("stoppedOn", `${(error as Error)?.name ?? "Error"}: ${String((error as Error)?.message ?? error).slice(0, 900)}`);
	} finally {
		console.log("\nCleaning up…");
		say("removedAtTheEnd", await modalSandboxes.remove(REPO).catch((error) => String(error).slice(0, 200)));
		const modal = new ModalClient();
		const left: string[] = [];
		for (const imageId of images) {
			await modal.images.delete(imageId).catch((error) => {
				if (!/NOT_FOUND|not found/i.test(String(error))) {
					left.push(imageId);
				}
			});
		}
		say("imagesLeftBehind", left);
		writeFileSync(path.join(process.cwd(), "scripts/modal-trial/copy-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), site: REPO, results }, null, "\t")}\n`);
		console.log("Saved to scripts/modal-trial/copy-results.json");
	}


}

main();
