// Does taking a recorded copy (a filesystem snapshot) of a running sandbox hold
// up what is running in it, and a command started while it is being taken?
// Found 2026-12-02: a user's first change on a new site took 170 s, 130 s of it
// one trivial command that then ran in 0.01 s.
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/copy-freeze-trial.ts new-test-repo
// The copy it takes is deleted again; the site's own recorded copy is untouched.
import { openDevEnvironment } from "@/services/dev-environment";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	await openDevEnvironment(repo);
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) throw new Error("not running");
	const run = async (script: string) => {
		const started = Date.now();
		const result = await sandbox.runCommand({ cmd: "bash", args: ["-c", script] });
		return { ms: Date.now() - started, out: (await result.stdout()).trim() };
	};

	// A clock inside the sandbox: one line every 0.2 s for 4 minutes.
	await run("rm -f /tmp/tick.log; nohup bash -c 'for i in $(seq 1 1200); do date +%s.%N >> /tmp/tick.log; sleep 0.2; done' >/dev/null 2>&1 &");
	await wait(3000);
	console.log("a command before the copy:", (await run("ls /vercel/sandbox/app | wc -l")).ms, "ms");

	const copyStarted = Date.now();
	const copying = modalSandboxes.checkpoint(sandbox).then((c) => ({ ...c, ms: Date.now() - copyStarted }));
	// Commands started while the copy is being taken, half a second apart.
	const during: number[] = [];
	let done = false;
	copying.then(() => { done = true; }, () => { done = true; });
	await wait(300);
	while (!done && during.length < 60) {
		during.push((await run("grep -rn buttonVariants /vercel/sandbox/app/app 2>/dev/null | head -1")).ms);
		await wait(500);
	}
	const copy = await copying;
	console.log("the copy took:", copy.ms, "ms | image", copy.imageId);
	console.log("commands started during it (ms each):", during.join(", "));
	console.log("a command after the copy:", (await run("true")).ms, "ms");

	await wait(1500);
	const ticks = (await run("cat /tmp/tick.log")).out.split("\n").map(Number).filter(Number.isFinite);
	let worst = 0;
	for (let i = 1; i < ticks.length; i++) worst = Math.max(worst, ticks[i] - ticks[i - 1]);
	console.log("the sandbox's own clock: ticks", ticks.length, "| longest gap between ticks", worst.toFixed(2), "s (0.2 s is no pause)");
	await run("pkill -f 'seq 1 1200'; true");

	await modalSandboxes.deleteCheckpoint(copy.imageId);
	console.log("trial copy deleted");
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).slice(0, 500)); process.exit(1); });
