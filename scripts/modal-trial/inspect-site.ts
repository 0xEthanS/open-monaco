// @/scripts/modal-trial/inspect-site.ts
//
// Run one shell script in a site's sandbox (opening it if it is stopped) and
// print what it says. For looking at a site's installed packages while
// working out the "one change behind" problem (see runtime-watch.ts).
//
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/inspect-site.ts new-test-repo 'ls'

import { openDevEnvironment } from "@/services/dev-environment";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	const script = process.argv[3] ?? "pwd";
	let sandbox = await modalSandboxes.running(repo);
	if (!sandbox) {
		await openDevEnvironment(repo);
		sandbox = await modalSandboxes.running(repo);
	}
	if (!sandbox) { console.log("could not open the sandbox"); return; }
	const run = await sandbox.runCommand({ cmd: "bash", args: ["-c", script], cwd: "/vercel/sandbox/app" });
	console.log(((await run.stdout()) + (await run.stderr())).trim());
}
main().then(() => process.exit(0), (e) => { console.log("failed:", String(e).slice(0, 400)); process.exit(0); });
