// @/scripts/modal-trial/runtime-watch.ts
//
// Found on 2026-11-27: in a Modal sandbox the dev server was often one change
// behind (a colour change was in the file, the preview showed the old one).
// This compares the two runtimes Modal offers, gVisor (the default) and a VM:
// a CSS value is changed several ways, and what `next dev` then serves is read
// back. It also checks that saving on exit and coming back still works.
//
// From the repository root:
//
//   node --import tsx --env-file=.env.local scripts/modal-trial/runtime-watch.ts
//
// Not part of the app.

import { ModalClient, type Sandbox } from "modal";
import { MODAL_IMAGE_BASE, MODAL_MAIN_COMMAND, MODAL_QUEUE_DIR, modalImageCommands } from "@/services/dev-environment/providers/modal/image";

const APP = "/vercel/sandbox/app";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function trial(modal: ModalClient, app: any, image: any, runtime: "gvisor" | "vm") {
	let sandbox: Sandbox | null = null;
	const lines: string[] = [];
	try {
		const started = Date.now();
		sandbox = await modal.sandboxes.create(app, image, { command: MODAL_MAIN_COMMAND, cpu: 2, memoryMiB: 4096, timeoutMs: 10 * 60 * 1000, runtime, experimentalOptions: { enable_exit_snapshot: true } } as any);
		const sb = sandbox;
		const sh = async (script: string) => { const run = await sb.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe", workdir: "/vercel/sandbox" }); const [o, e] = await Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]); return (o + e).trim(); };
		lines.push(`created in ${Date.now() - started} ms; kernel ${await sh("uname -r")}`);
		await sh(`mkdir -p ${APP}/app`);
		await sb.filesystem.writeText(JSON.stringify({ name: "t", private: true, scripts: { dev: "next dev" }, dependencies: { next: "16.2.10", react: "^19.0.0", "react-dom": "^19.0.0" } }), `${APP}/package.json`);
		await sb.filesystem.writeText(`import "./globals.css";\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return (<html lang="en"><body>{children}</body></html>); }\n`, `${APP}/app/layout.tsx`);
		await sb.filesystem.writeText(`export default function Page() { return (<main><a className="btn">Book</a></main>); }\n`, `${APP}/app/page.tsx`);
		await sb.filesystem.writeText(`.btn { background-color: #16a34a; }\n`, `${APP}/app/globals.css`);
		await sh(`cd ${APP} && npm install --no-audit --no-fund --silent 2>&1 | tail -2`);
		await sb.filesystem.writeText(JSON.stringify({ cmd: "npm", args: ["run", "dev"], cwd: APP, env: { PORT: "3001", NEXT_TELEMETRY_DISABLED: "1" } }), `${MODAL_QUEUE_DIR}/1.json`);
		await sh(`for i in $(seq 1 60); do c=$(curl -s -o /dev/null -m 20 -w "%{http_code}" http://localhost:3001/); [ "$c" = "200" ] && break; sleep 1; done`);
		const served = `for u in $(curl -s http://localhost:3001/ | grep -oE '/_next/static/[^"]+[.]css[^"]*' | sort -u); do curl -s "http://localhost:3001$u"; done | tr -d '\\n' | grep -oE '[.]btn *[{][^}]*[}]' | head -1 | grep -oE '#[0-9a-fA-F]{6}'`;
		lines.push(`start: served ${await sh(served)}`);
		const ways: [string, string][] = [
			["sed -i", `sed -i 's/#[0-9a-fA-F]\\{6\\}/WANT/' ${APP}/app/globals.css`],
			["node writeFileSync", `node -e 'const fs=require("fs");const f="${APP}/app/globals.css";fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace(/#[0-9a-fA-F]{6}/,"WANT"))'`],
			["temp file + mv", `sed 's/#[0-9a-fA-F]\\{6\\}/WANT/' ${APP}/app/globals.css > ${APP}/app/.g.tmp && mv ${APP}/app/.g.tmp ${APP}/app/globals.css`],
			["cat into it", `sed 's/#[0-9a-fA-F]\\{6\\}/WANT/' ${APP}/app/globals.css > /tmp/g.css && cat /tmp/g.css > ${APP}/app/globals.css`],
		];
		let ok = 0, total = 0;
		for (let round = 0; round < 2; round++) {
			for (const [index, [name, command]] of (round ? [...ways].reverse() : ways).entries()) {
				const want = `#${round + 1}${index + 1}a7c9`;
				await sh(command.split("WANT").join(want));
				let got = "", seconds = 0;
				for (; seconds < 8; seconds += 2) { await wait(2000); got = (await sh(served)).toLowerCase(); if (got === want) break; }
				total++; if (got === want) ok++;
				lines.push(`  ${name.padEnd(20)} ${got === want ? `ok (about ${seconds + 2}s)` : `STALE after 8s (served ${got || "nothing"})`}`);
			}
		}
		lines.push(`RESULT: ${ok} of ${total} changes showed`);
		// Does saving on exit and coming back still work under this runtime?
		await sh(`echo kept > ${APP}/marker.txt`);
		await sb.terminate({ wait: true } as any);
		const snapshot = await sb.experimentalGetExitSnapshot({ timeoutMs: 120_000 });
		const again = await modal.sandboxes.create(app, snapshot, { command: MODAL_MAIN_COMMAND, timeoutMs: 5 * 60 * 1000, runtime } as any);
		const back = await again.exec(["bash", "-c", `cat ${APP}/marker.txt`], { stdout: "pipe" });
		lines.push(`exit snapshot and restore: ${(await back.stdout.readText()).trim() === "kept" ? "works" : "FAILED"}`);
		await back.wait();
		await again.terminate().catch(() => undefined);
		await modal.images.delete(snapshot.imageId).catch(() => undefined);
		sandbox = null;
	} catch (error) {
		lines.push(`FAILED: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
	} finally {
		await sandbox?.terminate().catch(() => undefined);
	}
	return `\n== runtime: ${runtime}\n${lines.join("\n")}`;
}

async function main() {
	const modal = new ModalClient();
	const app = await modal.apps.fromName("harness-trial", { createIfMissing: true });
	const image = await modal.images.fromRegistry(MODAL_IMAGE_BASE).dockerfileCommands(modalImageCommands()).build(app);
	const results = await Promise.all([trial(modal, app, image, "gvisor"), trial(modal, app, image, "vm")]);
	console.log(results.join("\n"));
}
main().then(() => process.exit(0), (e) => { console.log("failed:", String(e).slice(0, 400)); process.exit(0); });
