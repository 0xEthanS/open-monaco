// @/scripts/modal-trial/real-site-watch.ts
//
// The "one change behind" problem on a real site, under the runtime named by
// MODAL_SANDBOX_RUNTIME: stop the site's sandbox, open it again through the
// dev environment's own code (so under that runtime, from its saved files),
// then change a value in its stylesheet eight times, four ways, and read
// back what `next dev` serves each time. The stylesheet is put back.
//
//   MODAL_SANDBOX_RUNTIME=vm node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/real-site-watch.ts new-test-repo

import { openDevEnvironment, stopDevEnvironment } from "@/services/dev-environment";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	console.log("runtime asked for:", process.env.MODAL_SANDBOX_RUNTIME ?? "(Modal's default)");
	if (process.env.KEEP_RUNNING !== "1") {
		await stopDevEnvironment(repo);
		for (let i = 0; i < 40 && (await modalSandboxes.running(repo)); i++) await wait(2000);
	}
	const started = Date.now();
	await openDevEnvironment(repo);
	console.log("opened in", Math.round((Date.now() - started) / 100) / 10, "s");
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) { console.log("not running after the open"); return; }
	const sh = async (script: string) => { const run = await sandbox.runCommand({ cmd: "bash", args: ["-c", script], cwd: "/vercel/sandbox/app" }); return ((await run.stdout()) + (await run.stderr())).trim(); };
	console.log("kernel:", await sh("uname -r"));
	// The rule to change: one in the site's stylesheet that holds a six-digit
	// colour, named by a word in its selector (the third argument).
	const name = process.argv[3] ?? "btn-header-book";
	const rule = name;
	if ((await sh(`grep -c '${name}' app/globals.css || true`)) === "0") { console.log("no rule named", name, "in app/globals.css"); return; }
	const served = `for u in $(curl -s http://localhost:3001/ | grep -oE '/_next/static/[^"]+[.]css[^"]*' | sort -u); do curl -s "http://localhost:3001$u"; done | tr -d '\\n' | grep -oE '${name} *[{][^}]*[}]' | head -1 | grep -oE '#[0-9a-fA-F]{6}' | head -1`;
	console.log("testing with the rule", rule, "| served now:", await sh(served));
	await sh(`cp app/globals.css /tmp/globals.keep`);
	const edit = (want: string) => `'/${name}/,/}/ s/#[0-9a-fA-F]\\{6\\}/${want}/'`;
	const ways: [string, (want: string) => string][] = [
		["sed -i", (want) => `sed -i ${edit(want)} app/globals.css`],
		["node writeFileSync", (want) => `sed ${edit(want)} app/globals.css > /tmp/n.css && node -e 'const fs=require("fs");fs.writeFileSync("app/globals.css",fs.readFileSync("/tmp/n.css"))'`],
		["temp file + mv", (want) => `sed ${edit(want)} app/globals.css > app/.g.tmp && mv app/.g.tmp app/globals.css`],
		["cat into it", (want) => `sed ${edit(want)} app/globals.css > /tmp/c.css && cat /tmp/c.css > app/globals.css`],
	];
	let ok = 0, total = 0;
	try {
		for (let round = 0; round < 2; round++) {
			for (const [index, [label, command]] of (round ? [...ways].reverse() : ways).entries()) {
				const want = `#${round + 1}${index + 1}a7c9`;
				await sh(command(want));
				let got = "", seconds = 0;
				for (; seconds < 10; seconds += 2) { await wait(2000); got = (await sh(served)).toLowerCase(); if (got === want) break; }
				total++; if (got === want) ok++;
				console.log(`  ${label.padEnd(20)} ${got === want ? `ok (about ${seconds + 2}s)` : `STALE after 10s (served ${got || "nothing"})`}`);
			}
		}
	} finally {
		await sh(`cat /tmp/globals.keep > app/globals.css`);
		await wait(5000);
		console.log(`RESULT: ${ok} of ${total} changes showed | stylesheet put back: ${await sh("git status --short | tr '\\n' ' '")}`);
	}
}
main().then(() => process.exit(0), (e) => { console.log("failed:", String(e).slice(0, 400)); process.exit(0); });
