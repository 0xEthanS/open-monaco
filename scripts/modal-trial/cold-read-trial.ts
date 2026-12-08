// How long does a freshly restored sandbox take to read large files for the first time?
// (A restored sandbox's files are fetched as they are first touched. If a first read can
// be slow, a program whose own code has not all been read yet can stop until it arrives.)
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/cold-read-trial.ts new-test-repo
import { openDevEnvironment, stopDevEnvironment } from "@/services/dev-environment";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	await stopDevEnvironment(repo);
	for (let i = 0; i < 40 && (await modalSandboxes.running(repo)); i++) await wait(2000);
	await openDevEnvironment(repo);
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) throw new Error("not running");
	const sh = async (script: string) => (await (await sandbox.runCommand({ cmd: "bash", args: ["-c", script] })).stdout()).trim();
	console.log(await sh([
		`B=~/.opencode/bin/opencode`,
		`echo "opencode program: $(du -h $B | cut -f1)"`,
		`t() { s=$(date +%s.%N); cat "$1" > /dev/null; e=$(date +%s.%N); echo "$2: $(echo "$e - $s" | bc 2>/dev/null || node -e "console.log((${'$'}{e}-${'$'}{s}).toFixed(2))") s"; }`,
		`t $B "first read of the whole program"`,
		`t $B "second read"`,
		`s=$(date +%s.%N); find /vercel/sandbox/app/node_modules -type f -size +200k 2>/dev/null | head -300 | xargs cat > /dev/null; e=$(date +%s.%N); node -e "console.log('first read of 300 large package files:', (process.argv[2]-process.argv[1]).toFixed(2), 's')" $s $e`,
		`s=$(date +%s.%N); find /vercel/sandbox/app/node_modules -type f -size +200k 2>/dev/null | head -300 | xargs cat > /dev/null; e=$(date +%s.%N); node -e "console.log('second read of the same:', (process.argv[2]-process.argv[1]).toFixed(2), 's')" $s $e`,
	].join("\n")));
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).slice(0, 500)); process.exit(1); });
