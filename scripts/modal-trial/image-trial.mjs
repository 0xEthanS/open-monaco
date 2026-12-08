// @/scripts/modal-trial/image-trial.mjs
//
// Step 2 of the move to Modal, tried for real: build the dev environment's
// image (services/dev-environment/providers/modal/image.ts) and run what a
// site's sandbox runs in it: a Next.js site under `next dev`, the harness's
// own proxy and bridge, and `opencode serve`, all started through the
// supervisor. Then leave it alone until Modal stops it, and bring it back
// from what it saved.
//
// The image definition and the proxy and bridge scripts are read from the
// app's own source, so this tries the real thing and not a copy.
//
//   cd scripts/modal-trial
//   node --env-file=../../.env.local image-trial.mjs
//
// Not part of the app. It creates one Modal app ("harness-trial"), removes
// its sandboxes and snapshots at the end, and saves what it found to
// image-results.json.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ModalClient } from "modal";






const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const APP_NAME = "harness-trial";
const IDLE_MS = Number(process.env.TRIAL_IDLE_MS) || 60_000;
const SIZE = { cpu: 2, memoryMiB: 4096 };
const PASSWORD = "trial-password";


// The app's own definitions, read through its TypeScript (tsx knows the "@/" paths).
const source = JSON.parse(execFileSync("node", ["--import", "tsx", "-e", `
	const pick = (x, key) => (key in x ? x : x.default);
	Promise.all([
		import("@/services/dev-environment/providers/modal/image"),
		import("@/services/dev-environment/config"),
		import("@/services/dev-environment/proxy-script"),
		import("@/services/dev-environment/bridge-script"),
	]).then(([image, config, proxy, bridge]) => {
		image = pick(image, "modalImageCommands"); config = pick(config, "APP_DIR"); proxy = pick(proxy, "PROXY_SCRIPT"); bridge = pick(bridge, "BRIDGE_SCRIPT");
		process.stdout.write(JSON.stringify({
			base: image.MODAL_IMAGE_BASE, commands: image.modalImageCommands(), version: image.modalImageVersion(),
			main: image.MODAL_MAIN_COMMAND, queueDir: image.MODAL_QUEUE_DIR, logDir: image.MODAL_LOG_DIR,
			appDir: config.APP_DIR, toolsDir: config.TOOLS_DIR, homeDir: config.HOME_DIR,
			opencodeBin: config.OPENCODE_BIN, opencodeVersion: config.OPENCODE_VERSION,
			previewPort: config.PREVIEW_PORT, nextPort: config.NEXT_PORT, opencodePort: config.OPENCODE_PORT,
			proxyScript: proxy.PROXY_SCRIPT, bridgeScript: bridge.BRIDGE_SCRIPT,
		}));
	});
`], { cwd: repoRoot, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }));


const modal = new ModalClient();
const results = {};
const sandboxes = [];
const images = [];






// ============================================
// Helpers
// ============================================
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function timed(work) {
	const started = Date.now();
	const value = await work();
	return { value, ms: Date.now() - started };
}

function within(ms, label, promise) {
	let timer;
	const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} took longer than ${Math.round(ms / 1000)}s`)), ms); });
	return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function sh(sandbox, script, params = {}) {
	const process_ = await sandbox.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe", ...params });
	const [out, err, code] = await Promise.all([process_.stdout.readText(), process_.stderr.readText(), process_.wait()]);
	return { code, out: out.trim(), err: err.trim() };
}

function say(key, value) {
	results[key] = value;
	console.log(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

// What the provider's startCommand will do: a request file for the supervisor.
let requests = 0;
async function start(sandbox, command) {
	requests += 1;
	const file = `${source.queueDir}/${Date.now()}-${requests}.json`;
	await sandbox.filesystem.writeText(JSON.stringify({ cmd: command.cmd, args: command.args ?? [], cwd: command.cwd, env: command.env ?? {} }), file);
}

async function startServers(sandbox) {
	await start(sandbox, { cmd: "npm", args: ["run", "dev"], cwd: source.appDir, env: { PORT: String(source.nextPort), NEXT_TELEMETRY_DISABLED: "1" } });
	await start(sandbox, { cmd: "node", args: ["proxy.mjs"], cwd: source.toolsDir });
	await start(sandbox, { cmd: source.opencodeBin, args: ["serve", "--hostname", "0.0.0.0", "--port", String(source.opencodePort)], cwd: source.appDir, env: { OPENCODE_SERVER_PASSWORD: PASSWORD } });
}

// The same wait ensureProcesses does, from inside the sandbox.
async function waitForServers(sandbox) {
	return sh(sandbox, [
		`wait_for() { m=$1; shift; for i in $(seq 1 120); do c=$(curl -s -o /dev/null -m $m -w "%{http_code}" "$@"); [ "$c" != "000" ] && { echo "$c"; return 0; }; sleep 1; done; echo timeout; return 1; }`,
		`echo "proxy=$(wait_for 5 http://localhost:${source.previewPort}/__harness/bridge.js)"`,
		`echo "opencode=$(wait_for 10 -u opencode:${PASSWORD} http://localhost:${source.opencodePort}/global/health)"`,
		`echo "page=$(wait_for 120 http://localhost:${source.previewPort}/)"`,
	].join("\n"));
}

async function create(image) {
	const sandbox = await modal.sandboxes.create(app, image, {
		...SIZE,
		command: source.main,
		encryptedPorts: [source.previewPort, source.opencodePort],
		timeoutMs: 20 * 60 * 1000,
		idleTimeoutMs: IDLE_MS,
		experimentalOptions: { enable_exit_snapshot: true },
	});
	sandboxes.push(sandbox);
	return sandbox;
}






// ============================================
// The trial
// ============================================
let app;

try {


	app = await modal.apps.fromName(APP_NAME, { createIfMissing: true });


	console.log(`\n▶ Build the image (version ${source.version}, ${source.commands.length} lines on ${source.base})`);
	const built = await timed(() => modal.images.fromRegistry(source.base).dockerfileCommands(source.commands).build(app));
	const image = built.value;
	say("imageBuildMs", built.ms);


	console.log("\n▶ Start a sandbox from it, with the supervisor as its main command");
	const made = await timed(() => create(image));
	const sandbox = made.value;
	say("createMs", made.ms);
	const inside = await sh(sandbox, [
		`echo "home=$HOME"`,
		`echo "node=$(node -v) git=$(git --version | cut -d' ' -f3) pnpm=$(corepack pnpm -v 2>/dev/null)"`,
		`echo "opencode=$(${source.opencodeBin} --version)"`,
		`echo "reactGrab=$(test -f ${source.toolsDir}/node_modules/react-grab/dist/index.global.js && echo yes || echo no)"`,
		`echo "supervisor=$(pgrep -f supervisor.mjs >/dev/null && echo running || echo not-running) pid1=$(cat /proc/1/comm)"`,
		`echo "user=$(whoami) cwd=$(pwd)"`,
	].join("\n"));
	say("inTheImage", inside.out.replace(/\n/g, " | "));
	say("opencodeIsThePinnedRelease", inside.out.includes(`opencode=${source.opencodeVersion}`));


	console.log("\n▶ A small Next.js site, as a first open would set one up");
	await sh(sandbox, `mkdir -p ${source.appDir}/app`);
	await sandbox.filesystem.writeText(JSON.stringify({ name: "trial-site", private: true, scripts: { dev: "next dev" }, dependencies: { next: "16.0.10", react: "^19.0.0", "react-dom": "^19.0.0" } }, null, 2), `${source.appDir}/package.json`);
	await sandbox.filesystem.writeText(`export default function RootLayout({ children }: { children: React.ReactNode }) {\n\treturn (<html lang="en"><body>{children}</body></html>);\n}\n`, `${source.appDir}/app/layout.tsx`);
	await sandbox.filesystem.writeText(`export default function Page() {\n\treturn (<main><h1>Trial site</h1><p>first version</p></main>);\n}\n`, `${source.appDir}/app/page.tsx`);
	const install = await timed(() => sh(sandbox, `cd ${source.appDir} && git init -q . && npm install --no-audit --no-fund --silent 2>&1 | tail -3; ls node_modules | wc -l`));
	say("npmInstallMs", install.ms);
	say("packagesInstalled", install.value.out.split("\n").pop());


	console.log("\n▶ The harness's own proxy and bridge, and the three servers through the supervisor");
	await sandbox.filesystem.writeText(source.proxyScript, `${source.toolsDir}/proxy.mjs`);
	await sandbox.filesystem.writeText(source.bridgeScript, `${source.toolsDir}/bridge.js`);
	await sh(sandbox, `mkdir -p ${source.homeDir}/.config/opencode && echo '{"$schema":"https://opencode.ai/config.json","autoupdate":false}' > ${source.homeDir}/.config/opencode/opencode.json`);
	const up = await timed(async () => { await startServers(sandbox); return waitForServers(sandbox); });
	say("serversUpMs", up.ms);
	say("serversAnswer", up.value.out.replace(/\n/g, " "));
	say("supervisorLog", (await sh(sandbox, `cut -c26- ${source.logDir}/supervisor.log | tail -6`)).out.replace(/\n/g, " ; "));


	console.log("\n▶ From outside: the preview, the bridge, hot reload, opencode");
	const tunnels = await sandbox.tunnels();
	const previewUrl = tunnels[source.previewPort].url;
	const opencodeUrl = tunnels[source.opencodePort].url;
	const page = await fetch(previewUrl).then(async (response) => ({ status: response.status, body: await response.text() }));
	say("previewStatus", page.status);
	say("pageHasItsContent", page.body.includes("first version"));
	say("pageHasTheBridge", page.body.includes("__harness"));
	// Every body is read to the end: a response left unread keeps its connection open, and an
	// open connection through a tunnel is what Modal counts as the sandbox being in use.
	say("bridgeScriptStatus", await fetch(`${previewUrl}/__harness/bridge.js`).then((response) => response.text().then(() => response.status)));
	const health = await fetch(`${opencodeUrl}/global/health`, { headers: { authorization: `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}` } }).then((response) => response.text().then(() => response.status)).catch((error) => String(error.message));
	say("opencodeHealthFromOutside", health);
	say("opencodeWithoutPassword", await fetch(`${opencodeUrl}/global/health`).then((response) => response.text().then(() => response.status)).catch((error) => String(error.message)));

	// Hot reload: the socket Next's dev client opens, through the proxy and the tunnel.
	const socket = new WebSocket(`${previewUrl.replace(/^https/, "wss")}/_next/webpack-hmr`);
	const hot = await within(15_000, "hot reload socket", new Promise((resolve) => {
		socket.onopen = () => resolve("opened");
		socket.onerror = () => resolve("failed to open");
	})).catch((error) => error.message);
	say("hotReloadSocket", hot);

	await sandbox.filesystem.writeText(`export default function Page() {\n\treturn (<main><h1>Trial site</h1><p>second version</p></main>);\n}\n`, `${source.appDir}/app/page.tsx`);
	const edited = await timed(async () => {
		for (let attempt = 0; attempt < 30; attempt++) {
			const body = await fetch(previewUrl).then((response) => response.text()).catch(() => "");
			if (body.includes("second version")) return true;
			await sleep(500);
		}
		return false;
	});
	say("anEditShowsAfterMs", edited.value ? edited.ms : "did not show in 15s");
	const closed = new Promise((resolve) => {
		socket.onclose = () => resolve("closed cleanly");
		setTimeout(() => resolve("close not confirmed after 10s"), 10_000);
	});
	socket.close();
	say("hotReloadSocketClose", await closed);


	console.log("\n▶ How much it uses with all three running");
	const usage = await sh(sandbox, [
		`echo "memoryMiB=$(( $(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo 0) / 1048576 ))"`,
		`echo "processesRssMiB=$(ps -eo rss= | awk '{s+=$1} END {print int(s/1024)}')"`,
		`echo "siteDisk=$(du -sh ${source.appDir} | cut -f1)"`,
		`ps -eo rss=,args= --sort=-rss | head -4 | awk '{printf "%dMiB %s %s %s; ", $1/1024, $2, $3, $4}'`,
	].join("\n"));
	say("usage", usage.out.replace(/\n/g, " | "));


	console.log("\n▶ Restart the preview the way the app does (pkill, then start again)");
	const restarted = await timed(async () => {
		await sh(sandbox, `pkill -f "[n]ext dev"; pkill -f "[n]ext-server"; sleep 1; true`);
		await start(sandbox, { cmd: "npm", args: ["run", "dev"], cwd: source.appDir, env: { PORT: String(source.nextPort), NEXT_TELEMETRY_DISABLED: "1" } });
		return sh(sandbox, `for i in $(seq 1 90); do c=$(curl -s -o /dev/null -m 5 -w "%{http_code}" http://localhost:${source.previewPort}/); [ "$c" = "200" ] && { echo up; exit 0; }; sleep 1; done; echo timeout`);
	});
	say("previewRestart", `${restarted.value.out} in ${restarted.ms} ms`);
	say("defunctProcesses", (await sh(sandbox, `ps -eo stat= | grep -c Z || true`)).out);


	say("connectionsAsItIsLeft", (await sh(sandbox, `echo "established=$(awk 'NR>1 && $4=="01"' /proc/net/tcp /proc/net/tcp6 2>/dev/null | wc -l)"; awk 'NR>1 && $4=="01" {print $2" <- "$3}' /proc/net/tcp /proc/net/tcp6 2>/dev/null | head -8 | tr '\\n' ' '`)).out.replace(/\n/g, " | "));


	console.log(`\n▶ Leave it alone: does Modal stop it after ${IDLE_MS / 1000}s with all three servers still running?`);
	const idle = await timed(() => within(240_000, "waiting for the idle limit", sandbox.wait())).then(
		(done) => `ended after ${Math.round(done.ms / 1000)}s (exit ${done.value})`,
		() => "still running after 240s"
	);
	say("leftAlone", idle);


	if (idle.startsWith("ended")) {
		console.log("\n▶ Bring it back from what it saved");
		const snapshot = await timed(() => sandbox.experimentalGetExitSnapshot({ timeoutMs: 300_000 }));
		images.push(snapshot.value);
		say("exitSnapshotReadyAfterMs", snapshot.ms);

		const again = await timed(() => create(snapshot.value));
		say("createFromSnapshotMs", again.ms);
		const kept = await sh(again.value, `grep -c "second version" ${source.appDir}/app/page.tsx; test -d ${source.appDir}/node_modules && echo packages-kept; test -d ${source.appDir}/.next && echo build-cache-kept; pgrep -f "[n]ext dev" >/dev/null && echo next-still-running || echo next-not-running; ls ${source.queueDir} | wc -l`);
		say("afterRestore", kept.out.replace(/\n/g, " | "));
		const back = await timed(async () => { await startServers(again.value); return waitForServers(again.value); });
		say("serversUpAgainMs", back.ms);
		say("serversAnswerAgain", back.value.out.replace(/\n/g, " "));
		const newUrl = (await again.value.tunnels())[source.previewPort].url;
		say("previewAddressChanged", newUrl !== previewUrl);
		say("previewAfterRestore", await fetch(newUrl).then(async (response) => `${response.status}, ${(await response.text()).includes("second version") ? "the edit is there" : "the edit is missing"}`));
	}


} catch (error) {
	say("stoppedOn", `${error?.name ?? "Error"}: ${String(error?.message ?? error).slice(0, 500)}`);
} finally {
	console.log("\nCleaning up…");
	await Promise.all(sandboxes.map((sandbox) => within(60_000, "terminate", sandbox.terminate()).catch(() => undefined)));
	for (const snapshot of images) {
		await modal.images.delete(snapshot.imageId).catch(() => undefined);
	}
	writeFileSync(path.join(here, "image-results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), imageVersion: source.version, size: SIZE, results }, null, "\t")}\n`);
	console.log("Saved to scripts/modal-trial/image-results.json");
}

process.exit(0);
