// Run a read-only command in a site's sandbox ONLY if it is already running.
// Never opens, restores or stops one (unlike inspect-site.ts, which opens it).
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/peek-running.ts <site> '<command>'
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

async function main() {
	const [repo, command] = process.argv.slice(2);
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) {
		console.log("NOT RUNNING:", repo);
		return;
	}
	const result = await sandbox.runCommand({ cmd: "bash", args: ["-c", command] });
	console.log(await result.stdout());
	const err = await result.stderr();
	if (err.trim()) console.log("STDERR:", err.slice(0, 500));
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).slice(0, 400)); process.exit(1); });
