// @/scripts/modal-trial/idle-diagnosis.mjs
//
// A tool for one question: what keeps a sandbox from being stopped by its
// idle limit? It runs the dev environment's image several ways side by side
// (the variants are the list at the bottom; change it to ask something else)
// and reports which ones Modal stopped.
//
// What it found (2026-11-26), in the order it was ruled out:
//   - not the supervisor, nor any of the three servers, alone or together
//   - not a page visit, a hot-reload socket, an edit, a preview restart, the
//     opencode tunnel, exit snapshots, or the length of the limit (45s, 75s)
//   - not watching it with sandbox.wait()
//   - it was a response whose body was never read: the first image trial
//     fetched the 75 KB bridge script and only looked at the status. That
//     one connection, left open through the tunnel, held the sandbox for as
//     long as the script lived (the "unread-big" variant below).
//
//   node --env-file=../../.env.local idle-diagnosis.mjs
//   TRIAL_IDLE_MS=75000 TRIAL_WAIT_MS=260000 node --env-file=../../.env.local idle-diagnosis.mjs

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ModalClient } from "modal";

const here = path.dirname(fileURLToPath(import.meta.url));
const IDLE_MS = Number(process.env.TRIAL_IDLE_MS) || 45_000;
const WAIT_MS = Number(process.env.TRIAL_WAIT_MS) || 200_000;
const PASSWORD = "trial-password";

const source = JSON.parse(execFileSync("node", ["--import", "tsx", "-e", `
	const pick = (x, key) => (key in x ? x : x.default);
	Promise.all([import("@/services/harness/providers/modal/image"), import("@/services/harness/config"), import("@/services/harness/sandbox-scripts/proxy-script"), import("@/services/harness/sandbox-scripts/bridge-script")]).then(([image, config, proxy, bridge]) => {
		image = pick(image, "modalImageCommands"); config = pick(config, "APP_DIR"); proxy = pick(proxy, "PROXY_SCRIPT"); bridge = pick(bridge, "BRIDGE_SCRIPT");
		process.stdout.write(JSON.stringify({ base: image.MODAL_IMAGE_BASE, commands: image.modalImageCommands(), main: image.MODAL_MAIN_COMMAND, queueDir: image.MODAL_QUEUE_DIR,
			appDir: config.APP_DIR, toolsDir: config.TOOLS_DIR, opencodeBin: config.OPENCODE_BIN, previewPort: config.PREVIEW_PORT, nextPort: config.NEXT_PORT, opencodePort: config.OPENCODE_PORT,
			proxyScript: proxy.PROXY_SCRIPT, bridgeScript: bridge.BRIDGE_SCRIPT }));
	});
`], { cwd: path.resolve(here, "../.."), encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }));

const modal = new ModalClient();
const app = await modal.apps.fromName("harness-trial", { createIfMissing: true });
const image = await modal.images.fromRegistry(source.base).dockerfileCommands(source.commands).build(app);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sh(sandbox, script) {
	const run = await sandbox.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe" });
	const [out, , code] = await Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]);
	return { code, out: out.trim() };
}
let n = 0;
const start = (sandbox, command) => sandbox.filesystem.writeText(JSON.stringify(command), `${source.queueDir}/${Date.now()}-${++n}.json`);
const servers = {
	next: { cmd: "npm", args: ["run", "dev"], cwd: source.appDir, env: { PORT: String(source.nextPort) } },
	proxy: { cmd: "node", args: ["proxy.mjs"], cwd: source.toolsDir, env: {} },
	opencode: { cmd: source.opencodeBin, args: ["serve", "--hostname", "0.0.0.0", "--port", String(source.opencodePort)], cwd: source.appDir, env: { OPENCODE_SERVER_PASSWORD: PASSWORD } },
};

async function run(name, which, visit, extra = {}) {
	const sandbox = await modal.sandboxes.create(app, image, { cpu: 2, memoryMiB: 4096, command: source.main, encryptedPorts: [source.previewPort, source.opencodePort], timeoutMs: 15 * 60 * 1000, idleTimeoutMs: IDLE_MS, ...(extra.exitSnapshot ? { experimentalOptions: { enable_exit_snapshot: true } } : {}) });
	try {
		if (which.length > 0) {
			await sh(sandbox, `mkdir -p ${source.appDir}/app`);
			await sandbox.filesystem.writeText(JSON.stringify({ name: "trial-site", private: true, scripts: { dev: "next dev" }, dependencies: { next: "16.0.10", react: "^19.0.0", "react-dom": "^19.0.0" } }), `${source.appDir}/package.json`);
			await sandbox.filesystem.writeText(`export default function RootLayout({ children }: { children: React.ReactNode }) { return (<html lang="en"><body>{children}</body></html>); }\n`, `${source.appDir}/app/layout.tsx`);
			await sandbox.filesystem.writeText(`export default function Page() { return (<main><h1>Trial site</h1></main>); }\n`, `${source.appDir}/app/page.tsx`);
			if (extra.gitInit) await sh(sandbox, `cd ${source.appDir} && git init -q .`);
			if (extra.npmPiped) await sh(sandbox, `cd ${source.appDir} && npm install --no-audit --no-fund --silent 2>&1 | tail -3; ls node_modules | wc -l`);
			else await sh(sandbox, `cd ${source.appDir} && npm install --no-audit --no-fund --silent >/dev/null 2>&1`);
			if (extra.opencodeConfig) await sh(sandbox, `mkdir -p /home/vercel-sandbox/.config/opencode && echo '{"$schema":"https://opencode.ai/config.json","autoupdate":false}' > /home/vercel-sandbox/.config/opencode/opencode.json`);
			await sandbox.filesystem.writeText(source.proxyScript, `${source.toolsDir}/proxy.mjs`);
			await sandbox.filesystem.writeText(source.bridgeScript, `${source.toolsDir}/bridge.js`);
			for (const key of which) await start(sandbox, servers[key]);
			if (extra.waitLoop) await sh(sandbox, [
				`wait_for() { m=$1; shift; for i in $(seq 1 120); do c=$(curl -s -o /dev/null -m $m -w "%{http_code}" "$@"); [ "$c" != "000" ] && { echo "$c"; return 0; }; sleep 1; done; echo timeout; return 1; }`,
				`echo "proxy=$(wait_for 5 http://localhost:${source.previewPort}/__harness/bridge.js)"`,
				`echo "opencode=$(wait_for 10 -u opencode:${PASSWORD} http://localhost:${source.opencodePort}/global/health)"`,
				`echo "page=$(wait_for 120 http://localhost:${source.previewPort}/)"`,
			].join("\n"));
			else await sh(sandbox, `sleep 12; true`);
		}
		let note = "";
		if (visit) {
			const url = (await sandbox.tunnels())[source.previewPort].url;
			const status = await fetch(url, { headers: { connection: "close" } }).then((r) => r.text().then(() => r.status)).catch((e) => e.message);
			const socket = new WebSocket(`${url.replace(/^https/, "wss")}/_next/webpack-hmr`);
			const opened = await new Promise((resolve) => { socket.onopen = () => resolve("opened"); socket.onerror = () => resolve("failed"); setTimeout(() => resolve("no answer"), 10_000); });
			await sleep(3000);
			const closed = new Promise((resolve) => { socket.onclose = () => resolve("closed cleanly"); setTimeout(() => resolve("close not confirmed after 10s"), 10_000); });
			socket.close();
			note = ` (page ${status}, socket ${opened}, then ${await closed})`;
		}
		if (extra.opencodeTunnel) {
			const url = (await sandbox.tunnels())[source.opencodePort].url;
			const health = await fetch(`${url}/global/health`, { headers: { authorization: `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}` } }).then((r) => r.text().then(() => r.status)).catch((e) => e.message);
			note += ` (opencode through its tunnel: ${health})`;
		}
		if (extra.edit) {
			await sandbox.filesystem.writeText(`export default function Page() { return (<main><h1>Trial site, edited</h1></main>); }\n`, `${source.appDir}/app/page.tsx`);
			const url = (await sandbox.tunnels())[source.previewPort].url;
			let seen = false;
			for (let i = 0; i < 20 && !seen; i++) { seen = (await fetch(url).then((r) => r.text()).catch(() => "")).includes("edited"); if (!seen) await sleep(500); }
			note += ` (edit ${seen ? "seen" : "not seen"})`;
		}
		if (extra.restart) {
			await sh(sandbox, `pkill -f "[n]ext dev"; pkill -f "[n]ext-server"; sleep 1; true`);
			await start(sandbox, servers.next);
			const up = await sh(sandbox, `for i in $(seq 1 60); do c=$(curl -s -o /dev/null -m 5 -w "%{http_code}" http://localhost:${source.previewPort}/); [ "$c" = "200" ] && { echo up; exit 0; }; sleep 1; done; echo timeout`);
			note += ` (restart: ${up.out})`;
		}
		if (extra.outsideFetches) {
			const t = await sandbox.tunnels();
			const a1 = await fetch(`${t[source.previewPort].url}/__harness/bridge.js`).then((r) => r.text().then(() => r.status)).catch((e) => e.message);
			const a2 = await fetch(`${t[source.opencodePort].url}/global/health`).then((r) => r.text().then(() => r.status)).catch((e) => e.message);
			note += ` (bridge.js ${a1}, opencode without a password ${a2})`;
		}
		if (extra.unreadBody) {
			// A response whose body is never read: the connection stays open.
			const t = await sandbox.tunnels();
			const r = await fetch(`${t[source.previewPort].url}/__harness/bridge.js`);
			note += ` (the 75 KB bridge script fetched and its body left unread: ${r.status})`;
		}
		if (extra.checks) await sh(sandbox, `echo "node=$(node -v) pnpm=$(corepack pnpm -v 2>/dev/null)"; echo "opencode=$(${source.opencodeBin} --version)"; echo "supervisor=$(pgrep -f supervisor.mjs >/dev/null && echo running)"; cut -c26- /opt/harness/logs/supervisor.log | tail -6`);
		if (extra.usage) await sh(sandbox, `echo "rss=$(ps -eo rss= | awk '{s+=$1} END {print int(s/1024)}')"; echo "disk=$(du -sh ${source.appDir} | cut -f1)"; ps -eo rss=,args= --sort=-rss | head -4 | awk '{printf "%dMiB %s; ", $1/1024, $2}'`);
		if (extra.hmrDuringEdit) {
			const url = (await sandbox.tunnels())[source.previewPort].url;
			const socket = new WebSocket(`${url.replace(/^https/, "wss")}/_next/webpack-hmr`);
			await new Promise((resolve) => { socket.onopen = resolve; socket.onerror = resolve; setTimeout(resolve, 10_000); });
			await sandbox.filesystem.writeText(`export default function Page() { return (<main><h1>Trial site, edited live</h1></main>); }\n`, `${source.appDir}/app/page.tsx`);
			for (let i = 0; i < 20; i++) { if ((await fetch(url).then((r) => r.text()).catch(() => "")).includes("edited live")) break; await sleep(500); }
			const closed = new Promise((resolve) => { socket.onclose = () => resolve("closed"); setTimeout(() => resolve("close not confirmed"), 10_000); });
			socket.close();
			note += ` (socket open across an edit, then ${await closed})`;
		}
		// What is running and listening as it is left.
		const left = await sh(sandbox, `echo "procs=$(ps -eo comm= | sort | uniq -c | tr -s ' ' | tr '\\n' ',')"; echo "tcp-established=$(awk 'NR>1 && $4=="01"' /proc/net/tcp /proc/net/tcp6 2>/dev/null | wc -l)"`);
		const started = Date.now();
		const ended = await Promise.race([sandbox.wait().then((code) => `ended after ${Math.round((Date.now() - started) / 1000)}s (exit ${code})`), sleep(WAIT_MS).then(() => `STILL RUNNING after ${WAIT_MS / 1000}s`)]);
		return `${name.padEnd(11)} ${ended}${note}\n             ${left.out.replace(/\n/g, " | ")}`;
	} catch (error) {
		return `${name.padEnd(11)} failed: ${String(error?.message ?? error).slice(0, 200)}`;
	} finally {
		await sandbox.terminate().catch(() => undefined);
	}
}

console.log(`Idle limit ${IDLE_MS / 1000}s; waiting up to ${WAIT_MS / 1000}s for each.\n`);
const all = ["next", "proxy", "opencode"];
const answers = await Promise.all([
	run("unread-big", all, false, { unreadBody: true }),
]);
console.log(answers.join("\n"));
process.exit(0);
