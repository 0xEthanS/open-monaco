// @/scripts/modal-trial/trial.mjs
//
// A one-off trial of Modal Sandboxes, to answer what the dev environment
// (services/dev-environment) needs before it could move off Vercel Sandbox.
// Not part of the app: nothing here is imported by Harness-UI, and it has
// its own packages (scripts/modal-trial/package.json).
//
// Each test answers one question and stands alone: a failure is recorded and
// the next test still runs. Everything it creates on Modal is named
// "harness-trial…" and is removed at the end.
//
//   cd scripts/modal-trial
//   pnpm install --ignore-workspace
//   node --env-file=../../.env.local trial.mjs            every test
//   node --env-file=../../.env.local trial.mjs tunnel      only tests whose name has "tunnel"
//
// It needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET (in .env.local, or the
// file `modal token new` writes). Results are printed and saved to
// results.json beside this file.

import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ExperimentalOutboundPolicy, ModalClient } from "modal";






const APP_NAME = "harness-trial";
const VOLUME_NAME = "harness-trial-volume";
const SECRET_NAME = "harness-trial-token";
// What the dev environment asks Vercel for today: 2 vCPUs (4 GB).
const SIZE = { cpu: 2, memoryMiB: 4096 };
// Long enough for any one test; every sandbox is terminated at the end anyway.
const LIFETIME_MS = 10 * 60 * 1000;
// Somewhere that answers with the headers it was sent. Only made-up values go there.
const ECHO_HOST = "httpbin.org";
const ECHO_URL = `https://${ECHO_HOST}/headers`;


const only = process.argv[2] ?? "";
const here = path.dirname(fileURLToPath(import.meta.url));
const results = [];
const sandboxes = [];
const images = [];


const modal = new ModalClient();
let app;
let image;






// ============================================
// Helpers
// ============================================
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));


async function timed(work) {
	const started = Date.now();
	const value = await work();
	return { value, ms: Date.now() - started };
}


function reason(error) {
	return `${error?.name ?? "Error"}: ${String(error?.message ?? error).slice(0, 400)}`;
}


// Give up on something that hangs, so one test cannot hold the rest.
function within(ms, label, promise) {
	let timer;
	const limit = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${label} took longer than ${Math.round(ms / 1000)}s`)), ms);
	});
	return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}


async function create(params = {}, { experimental = false } = {}) {
	const make = experimental ? modal.sandboxes.experimentalCreate.bind(modal.sandboxes) : modal.sandboxes.create.bind(modal.sandboxes);
	const { noTimeLimit, ...rest } = params;
	// A persistent sandbox manages its own time limit and refuses one.
	const sandbox = await make(app, image, { ...(noTimeLimit ? {} : { timeoutMs: LIFETIME_MS }), ...SIZE, ...rest });
	sandboxes.push(sandbox);
	return sandbox;
}


// Run a shell script to the end: its exit code and what it printed.
async function sh(sandbox, script, params = {}) {
	const process_ = await sandbox.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe", ...params });
	const [out, err, code] = await Promise.all([process_.stdout.readText(), process_.stderr.readText(), process_.wait()]);
	return { code, out: out.trim(), err: err.trim() };
}


async function end(sandbox) {
	try {
		await within(60_000, "terminate", sandbox.terminate());
	} catch {
		// Already gone.
	}
}


async function test(name, question, work) {
	if (only && !name.includes(only)) {
		return;
	}
	console.log(`\n▶ ${name}: ${question}`);
	const started = Date.now();
	const notes = {};
	try {
		const answer = await work(notes);
		results.push({ name, question, ok: true, answer, ...notes, seconds: Math.round((Date.now() - started) / 100) / 10 });
		console.log(`  ✔ ${answer}`);
	} catch (error) {
		results.push({ name, question, ok: false, answer: reason(error), ...notes, seconds: Math.round((Date.now() - started) / 100) / 10 });
		console.log(`  ✘ ${reason(error)}`);
	}
	for (const [key, value] of Object.entries(notes)) {
		console.log(`    ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
	}
}






// ============================================
// Set-up: the app and one image every test uses
// ============================================
async function setUp() {
	app = await modal.apps.fromName(APP_NAME, { createIfMissing: true });
	// Node, git and curl: the least the dev environment needs.
	const base = modal.images
		.fromRegistry("node:24-slim")
		.dockerfileCommands(["RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates procps && rm -rf /var/lib/apt/lists/*"]);
	const built = await timed(() => base.build(app));
	image = built.value;
	console.log(`Image ready in ${built.ms} ms`);
}






// ============================================
// 1. The basics the dev environment does all day
// ============================================
async function basics() {


	await test("basics", "Create a sandbox, run commands, write and read files?", async (notes) => {
		const made = await timed(() => create());
		const sandbox = made.value;
		notes.createMs = made.ms;

		const first = await timed(() => sh(sandbox, "echo hello && node -v && git --version"));
		notes.firstCommandMs = first.ms;
		notes.versions = first.value.out.replace(/\n/g, " | ");

		const second = await timed(() => sh(sandbox, "echo again"));
		notes.nextCommandMs = second.ms;

		const failing = await sh(sandbox, "echo to-stderr >&2; exit 42");
		notes.exitCodeAndStderr = `${failing.code} / ${failing.err}`;

		await sandbox.filesystem.makeDirectory("/work/site", { createParents: true }).catch(() => sh(sandbox, "mkdir -p /work/site"));
		const big = "x".repeat(200_000);
		const wrote = await timed(() => sandbox.filesystem.writeText(big, "/work/site/big.txt"));
		notes.write200KbMs = wrote.ms;
		const read = await sandbox.filesystem.readText("/work/site/big.txt");
		notes.readBackSame = read === big;

		// The helper runner's answer was once cut at 64 KB on Vercel.
		const large = await sh(sandbox, "head -c 300000 /dev/zero | tr '\\0' 'a'");
		notes.stdout300KbArrivedWhole = large.out.length === 300_000;

		const where = await sh(sandbox, "pwd", { workdir: "/work/site" });
		notes.workdirOption = where.out;

		await end(sandbox);
		if (failing.code !== 42 || read !== big) {
			throw new Error("a command's exit code or a file's content did not come back right");
		}
		return `yes: create ${made.ms} ms, first command ${first.ms} ms, later commands ${second.ms} ms`;
	});


}






// ============================================
// 2. The preview: a web server reached from outside
// ============================================
async function preview() {


	await test("tunnel", "Serve a port publicly, keep a background process alive, and carry a websocket (hot reload needs one)?", async (notes) => {
		const sandbox = await create({ encryptedPorts: [3000] });

		// A server that answers HTTP and echoes websocket messages, with no
		// packages: the upgrade is done by hand.
		const server = [
			'const http = require("http"), crypto = require("crypto");',
			'const s = http.createServer((q, r) => r.end("preview ok " + process.pid));',
			's.on("upgrade", (q, sock) => {',
			'  const key = crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");',
			'  sock.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + key + "\\r\\n\\r\\n");',
			'  const text = Buffer.from("hello from the sandbox");',
			'  sock.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));',
			'});',
			's.listen(3000);',
		].join("\n");
		await sandbox.filesystem.writeText(server, "/tmp/server.js");

		// Started and not waited for: what `detached: true` is on Vercel.
		const background = await sandbox.exec(["node", "/tmp/server.js"], { stdout: "ignore", stderr: "ignore" });
		void background;
		await sleep(1500);

		const tunnels = await sandbox.tunnels();
		const url = tunnels[3000].url;
		notes.previewAddress = url.replace(/\/\/[^.]+\./, "//<random>.");

		let body = "";
		for (let attempt = 0; attempt < 10 && !body.startsWith("preview ok"); attempt++) {
			body = await fetch(url).then((response) => response.text()).catch((error) => `(${error.message})`);
			if (!body.startsWith("preview ok")) await sleep(1000);
		}
		notes.httpAnswer = body.slice(0, 60);

		notes.websocket = await within(15_000, "websocket", new Promise((resolve) => {
			const socket = new WebSocket(url.replace(/^https/, "wss"));
			socket.onmessage = (event) => { resolve(`message received: "${String(event.data)}"`); socket.close(); };
			socket.onerror = () => resolve("failed to connect");
		})).catch((error) => reason(error));

		// Does the background process outlive other commands, and can it be found again?
		await sleep(3000);
		const alive = await sh(sandbox, "pgrep -f /tmp/server.js | head -1");
		notes.backgroundProcessStillRunning = alive.out !== "";

		// A second sandbox: is the address predictable, or new every time?
		const other = await create({ encryptedPorts: [3000] });
		const otherUrl = (await other.tunnels())[3000].url;
		notes.secondSandboxAddressDiffers = otherUrl !== url;

		await end(other);
		await end(sandbox);
		if (!body.startsWith("preview ok")) {
			throw new Error(`the server was not reachable from outside: ${body.slice(0, 120)}`);
		}
		return `yes: reachable over HTTPS; websocket ${notes.websocket}`;
	});


}






// ============================================
// 3. Keeping a site's files between sessions
// ============================================
// On Vercel a stopped or timed-out sandbox saves itself and comes back by
// name. Four ways to get that on Modal, each timed with the same content: a
// git repository and a few thousand small files (what node_modules is).
const FILL = [
	"mkdir -p $DIR && cd $DIR",
	"git init -q . 2>/dev/null",
	"for i in $(seq 1 3000); do echo \"file $i\" > f$i.txt; done",
	"head -c 150000000 /dev/urandom > big.bin",
	"echo kept > marker.txt",
].join(" && ");


async function persistence() {


	await test("persist-snapshot", "Save the files with a filesystem snapshot, end the sandbox, and start a new one from it?", async (notes) => {
		const sandbox = await create();
		const filled = await timed(() => sh(sandbox, FILL.replaceAll("$DIR", "/work/site")));
		notes.write3000FilesAnd150MbMs = filled.ms;

		const snapshot = await timed(() => sandbox.snapshotFilesystem({ ttlMs: 60 * 60 * 1000 }));
		images.push(snapshot.value);
		notes.snapshotMs = snapshot.ms;
		notes.snapshotIsAnImageId = String(snapshot.value.imageId ?? "").slice(0, 6) + "…";
		await end(sandbox);

		const started = Date.now();
		const next = await modal.sandboxes.create(app, snapshot.value, { timeoutMs: LIFETIME_MS, ...SIZE });
		sandboxes.push(next);
		const back = await sh(next, "cat /work/site/marker.txt && ls /work/site | wc -l");
		notes.restoreAndFirstCommandMs = Date.now() - started;
		notes.filesBack = back.out.replace(/\n/g, " / ");
		await end(next);

		if (!back.out.startsWith("kept")) {
			throw new Error(`the files were not there after the restore: ${back.out || back.err}`);
		}
		return `yes: snapshot ${snapshot.ms} ms, restore and first command ${notes.restoreAndFirstCommandMs} ms`;
	});


	await test("persist-timeout", "When a sandbox reaches its time limit (nobody stopped it), are the files saved? (exit snapshot, experimental)", async (notes) => {
		const sandbox = await create({ timeoutMs: 45_000, experimentalOptions: { enable_exit_snapshot: true } });
		await sh(sandbox, "mkdir -p /work/site && echo kept-through-timeout > /work/site/marker.txt");

		// Not terminated: left to run out, as an abandoned editor tab would.
		const ended = await timed(() => within(180_000, "waiting for the time limit", sandbox.wait()));
		notes.endedAfterMs = ended.ms;
		notes.exitCode = ended.value;

		const snapshot = await timed(() => sandbox.experimentalGetExitSnapshot({ timeoutMs: 120_000 }));
		images.push(snapshot.value);
		notes.exitSnapshotReadyAfterMs = snapshot.ms;

		const next = await modal.sandboxes.create(app, snapshot.value, { timeoutMs: LIFETIME_MS, ...SIZE });
		sandboxes.push(next);
		const back = await sh(next, "cat /work/site/marker.txt");
		await end(next);

		if (back.out !== "kept-through-timeout") {
			throw new Error(`the file was not in the exit snapshot: ${back.out || back.err}`);
		}
		return "yes: a sandbox that timed out left a snapshot holding its files";
	});


	await test("persist-large", "The same at the size of a real site (30,000 small files and 1 GB): stop, save by exit snapshot, start again?", async (notes) => {
		const sandbox = await create({ experimentalOptions: { enable_exit_snapshot: true } });
		const filled = await timed(() => sh(sandbox, [
			"mkdir -p /work/site/node_modules && cd /work/site",
			"for d in $(seq 1 30); do mkdir -p node_modules/p$d; for i in $(seq 1 1000); do echo \"module $d $i\" > node_modules/p$d/f$i.js; done; done",
			"head -c 1000000000 /dev/urandom > big.bin",
			"echo kept-large > marker.txt",
		].join(" && ")));
		notes.fillMs = filled.ms;
		notes.fillResult = filled.value.code === 0 ? "ok" : filled.value.err.slice(0, 200);

		// Stopped on purpose this time (the Stop the app does), not timed out.
		const stopped = await timed(() => sandbox.terminate({ wait: true }));
		notes.terminateMs = stopped.ms;
		const snapshot = await timed(() => sandbox.experimentalGetExitSnapshot({ timeoutMs: 300_000 }));
		images.push(snapshot.value);
		notes.exitSnapshotReadyAfterMs = snapshot.ms;

		const started = Date.now();
		const next = await modal.sandboxes.create(app, snapshot.value, { timeoutMs: LIFETIME_MS, ...SIZE });
		sandboxes.push(next);
		notes.createFromSnapshotMs = Date.now() - started;
		const back = await timed(() => sh(next, "cat /work/site/marker.txt && find /work/site/node_modules -type f | wc -l && du -sh /work/site | cut -f1"));
		notes.firstCommandMs = back.ms;
		notes.filesBack = back.value.out.replace(/\n/g, " / ");
		const total = Date.now() - started;
		await end(next);

		if (!back.value.out.startsWith("kept-large")) {
			throw new Error(`the files were not there: ${back.value.out || back.value.err}`);
		}
		return `yes: stop and save ${stopped.ms + snapshot.ms} ms, start again and first command ${total} ms`;
	});


	await test("persist-pause", "Pause a sandbox and resume it later, as Vercel's stop and wake do? (persistent sandboxes, experimental)", async (notes) => {
		let sandbox;
		let kind = "create";
		try {
			sandbox = await create({ noTimeLimit: true, experimentalPersistent: true, encryptedPorts: [3000] });
		} catch (error) {
			notes.plainCreateRefused = reason(error);
			kind = "experimentalCreate";
			sandbox = await create({ noTimeLimit: true, experimentalPersistent: true, encryptedPorts: [3000] }, { experimental: true });
		}
		notes.madeWith = kind;
		notes.name = "none: Modal refuses a name on a persistent sandbox (\"not supported yet\"), so it has to be found by its id";

		await sh(sandbox, FILL.replaceAll("$DIR", "/work/site"));
		await sandbox.exec(["bash", "-c", "sleep 100000"], { stdout: "ignore", stderr: "ignore" });
		const before = await sandbox.tunnels().then((tunnels) => tunnels[3000]?.url ?? "").catch(() => "");

		const paused = await timed(() => sandbox.experimentalPause());
		notes.pauseMs = paused.ms;
		await sleep(5000);

		// As the app would after a pause: from the saved id, in a new object.
		const again = await modal.sandboxes.fromId(sandbox.sandboxId).catch((error) => { notes.fromIdWhilePaused = reason(error); return sandbox; });
		const resumed = await timed(() => again.experimentalResume());
		notes.resumeMs = resumed.ms;

		const first = await timed(() => sh(sandbox, "cat /work/site/marker.txt; pgrep -f 'sleep 100000' >/dev/null && echo process-alive || echo process-gone"));
		notes.firstCommandAfterResumeMs = first.ms;
		notes.afterResume = first.value.out.replace(/\n/g, " / ");
		const after = await sandbox.tunnels().then((tunnels) => tunnels[3000]?.url ?? "").catch(() => "");
		notes.previewAddressSameAfterResume = before !== "" && before === after;

		await end(sandbox);
		if (!first.value.out.startsWith("kept")) {
			throw new Error(`the files were not there after the resume: ${first.value.out || first.value.err}`);
		}
		return `yes: pause ${paused.ms} ms, resume ${resumed.ms} ms; processes: ${first.value.out.includes("process-alive") ? "kept" : "not kept"}`;
	});


	await test("persist-volume", "Keep the working copy on a Volume instead, and how slow are many small files there?", async (notes) => {
		const volume = await modal.volumes.fromName(VOLUME_NAME, { createIfMissing: true });
		const sandbox = await create({ volumes: { "/data": volume } });

		const onVolume = await timed(() => sh(sandbox, FILL.replaceAll("$DIR", "/data/site")));
		const onDisk = await timed(() => sh(sandbox, FILL.replaceAll("$DIR", "/work/site")));
		notes.write3000FilesAnd150MbOnVolumeMs = onVolume.ms;
		notes.sameOnTheSandboxDiskMs = onDisk.ms;
		notes.volumeWriteResult = onVolume.value.code === 0 ? "ok" : onVolume.value.err.slice(0, 200);

		const status = await timed(() => sh(sandbox, "cd /data/site && git add -A >/dev/null 2>&1; git status --porcelain | wc -l"));
		notes.gitStatusOnVolumeMs = status.ms;
		const synced = await timed(() => sh(sandbox, "sync /data"));
		notes.syncMs = synced.ms;
		await end(sandbox);

		const started = Date.now();
		const next = await create({ volumes: { "/data": volume } });
		const back = await sh(next, "cat /data/site/marker.txt && ls /data/site | wc -l");
		notes.newSandboxAndFirstReadMs = Date.now() - started;
		notes.filesBack = back.out.replace(/\n/g, " / ");
		await end(next);

		if (!back.out.startsWith("kept")) {
			throw new Error(`the files were not on the volume in a new sandbox: ${back.out || back.err}`);
		}
		return `yes: files survive; 3000 small files took ${onVolume.ms} ms on the volume against ${onDisk.ms} ms on the sandbox's own disk`;
	});


}






// ============================================
// 4. Secrets that never enter the sandbox
// ============================================
// On Vercel the firewall adds the GitHub token and the Anthropic key to
// matching requests on the way out. The coding agent runs in the sandbox,
// so a key in its environment is a key it can read.
async function secrets() {


	await test("secret-injection", "Add a secret header to outgoing requests without the secret being in the sandbox? (outbound policy, experimental)", async (notes) => {
		const value = `trial-${Date.now()}`;
		// The policy only takes a named secret, and the SDK has no call that
		// makes one (only the dashboard and the command line do), so this
		// uses the client's low-level request. 3 = create, or overwrite.
		await modal.cpClient.secretGetOrCreate({
			deploymentName: SECRET_NAME,
			environmentName: modal.profile.environment ?? "",
			objectCreationType: 3,
			envDict: { TRIAL_TOKEN: value },
			appId: "",
			requiredKeys: [],
		});
		const secret = await modal.secrets.fromName(SECRET_NAME);
		const policy = new ExperimentalOutboundPolicy().withHeaderReplacement({
			domain: ECHO_HOST,
			secret,
			headers: { Authorization: "Bearer $TRIAL_TOKEN" },
		});
		const sandbox = await create({ experimentalOutboundPolicy: policy });

		const seen = await sh(sandbox, `curl -s -m 20 ${ECHO_URL}`);
		notes.headerArrivedAtTheOtherEnd = seen.out.includes(value);
		const inside = await sh(sandbox, `(env; cat /proc/1/environ 2>/dev/null | tr '\\0' '\\n') | grep -c "${value}" || true`);
		notes.secretVisibleInsideTheSandbox = inside.out !== "0";

		// The sandbox sends its own header: is it replaced, or does it win?
		const own = await sh(sandbox, `curl -s -m 20 -H "Authorization: Bearer from-inside" ${ECHO_URL}`);
		notes.aHeaderSentFromInsideIs = own.out.includes(value) ? "replaced by the secret" : own.out.includes("from-inside") ? "left as sent" : "unclear";

		// Another host must not get it.
		const elsewhere = await sh(sandbox, "curl -s -m 20 https://postman-echo.com/headers");
		notes.sentToAnotherHost = elsewhere.out.includes(value);

		// Can it be changed while running (push allowed only during a Publish)?
		try {
			await sandbox.experimentalUpdateOutboundPolicy(new ExperimentalOutboundPolicy());
			const removed = await sh(sandbox, `curl -s -m 20 ${ECHO_URL}`);
			notes.canBeRemovedWhileRunning = !removed.out.includes(value);
		} catch (error) {
			notes.canBeRemovedWhileRunning = reason(error);
		}
		notes.scope = "by domain only: the type has no path or method rule, unlike the Vercel policy";

		await end(sandbox);
		if (!seen.out.includes(value)) {
			throw new Error(`the header did not arrive: ${(seen.out || seen.err).slice(0, 200)}`);
		}
		if (notes.secretVisibleInsideTheSandbox) {
			throw new Error("the secret's value could be read inside the sandbox");
		}
		return "yes: the header arrived and the value was not readable inside the sandbox";
	});


}






// ============================================
// 5. Limiting where the sandbox can connect
// ============================================
async function network() {


	await test("network-allowlist", "Allow only named domains, and change the list while the sandbox runs?", async (notes) => {
		const sandbox = await create({ outboundDomainAllowlist: [ECHO_HOST], outboundCidrAllowlist: [] });
		const code = (url) => `curl -s -o /dev/null -m 10 -w "%{http_code}" ${url} || true`;

		notes.allowedHost = (await sh(sandbox, code(ECHO_URL))).out;
		notes.otherHostBefore = (await sh(sandbox, code("https://example.com/"))).out;
		notes.plainHttpToAllowedHost = (await sh(sandbox, code(`http://${ECHO_HOST}/headers`))).out;

		try {
			const updated = await timed(() => sandbox.updateNetworkPolicy({ outboundDomainAllowlist: [ECHO_HOST, "example.com"], outboundCidrAllowlist: [] }));
			notes.updateMs = updated.ms;
			notes.otherHostAfterAllowing = (await sh(sandbox, code("https://example.com/"))).out;
		} catch (error) {
			notes.updateWhileRunning = reason(error);
		}

		await end(sandbox);
		if (notes.allowedHost !== "200" || notes.otherHostBefore === "200") {
			throw new Error(`the list was not enforced as expected (allowed ${notes.allowedHost}, other ${notes.otherHostBefore})`);
		}
		return `yes: allowed host ${notes.allowedHost}, other host ${notes.otherHostBefore} before and ${notes.otherHostAfterAllowing ?? "?"} after it was added`;
	});


}






// ============================================
// 6. Finding a site's sandbox again, and when one ends by itself
// ============================================
async function lifecycle() {


	await test("lookup", "Find a sandbox by name while it runs, and after it has ended?", async (notes) => {
		const name = `harness-trial-site-${Date.now()}`;
		const sandbox = await create({ name, tags: { app: "harness-trial", repo: "example" } });

		const found = await timed(() => modal.sandboxes.fromName(APP_NAME, name));
		notes.foundWhileRunningMs = found.ms;
		notes.sameSandbox = found.value.sandboxId === sandbox.sandboxId;

		try {
			await create({ name });
			notes.secondWithSameName = "allowed (unexpected)";
		} catch (error) {
			notes.secondWithSameName = `refused: ${error?.name}`;
		}

		await end(sandbox);
		await sleep(2000);
		try {
			await modal.sandboxes.fromName(APP_NAME, name);
			notes.afterItEnded = "still found";
		} catch (error) {
			notes.afterItEnded = `not found: ${error?.name}`;
		}
		try {
			const old = await modal.sandboxes.fromName(APP_NAME, name, { includeTerminated: true });
			notes.withIncludeTerminated = `found ${old.sandboxId === sandbox.sandboxId ? "the ended one" : "another"}`;
		} catch (error) {
			notes.withIncludeTerminated = reason(error);
		}
		notes.extendATimeLimit = typeof sandbox.extendTimeout === "function" ? "there is a method" : "no method on the sandbox for it";
		return `found by name in ${found.ms} ms; after it ended: ${notes.afterItEnded}`;
	});


	await test("idle", "Does the idle limit end a sandbox that is doing nothing, and one with a server running?", async (notes) => {
		const idleMs = 30_000;
		const quiet = await create({ idleTimeoutMs: idleMs });
		const serving = await create({ idleTimeoutMs: idleMs, encryptedPorts: [3000] });
		await serving.exec(["node", "-e", 'require("http").createServer((q, r) => r.end("ok")).listen(3000)'], { stdout: "ignore", stderr: "ignore" });

		const waitFor = (sandbox) => timed(() => within(150_000, "waiting for the idle limit", sandbox.wait())).then(
			(done) => `ended after ${Math.round(done.ms / 1000)}s`,
			() => "still running after 150s"
		);
		const [quietEnd, servingEnd] = await Promise.all([waitFor(quiet), waitFor(serving)]);
		notes.nothingRunning = quietEnd;
		notes.withABackgroundServer = servingEnd;
		notes.idleLimitWas = `${idleMs / 1000}s`;

		await end(quiet);
		await end(serving);
		return `nothing running: ${quietEnd}; background server: ${servingEnd}`;
	});




	// A command started with exec counts as activity for ever (the test
	// above). The other way to run the servers is as the sandbox's own
	// command. Then: does the idle limit end it when nobody is connected,
	// and does an open connection (an editor tab's hot-reload socket) keep it?
	await test("idle-main", "With the server as the sandbox's main command: does it end when nobody is connected, and stay while a connection is open?", async (notes) => {
		const idleMs = 30_000;
		const server = [
			'const http = require("http"), crypto = require("crypto");',
			'const s = http.createServer((q, r) => r.end("ok"));',
			's.on("upgrade", (q, sock) => {',
			'  const key = crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");',
			'  sock.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + key + "\\r\\n\\r\\n");',
			// Anything the client sends is its goodbye: drop the connection, as a closed tab does.
			'  sock.on("data", () => sock.destroy());',
			'});',
			's.listen(3000);',
		].join(" ");
		const options = { idleTimeoutMs: idleMs, encryptedPorts: [3000], command: ["node", "-e", server], experimentalOptions: { enable_exit_snapshot: true } };
		const alone = await create(options);
		const watched = await create(options);

		// One of them has a websocket held open from here, as an editor tab would.
		const url = (await watched.tunnels())[3000].url;
		await sleep(1500);
		const socket = new WebSocket(url.replace(/^https/, "wss"));
		const opened = await within(15_000, "websocket", new Promise((resolve) => {
			socket.onopen = () => resolve(true);
			socket.onerror = () => resolve(false);
		})).catch(() => false);
		notes.connectionOpened = opened;

		const waitFor = (sandbox, ms) => timed(() => within(ms, "waiting", sandbox.wait())).then(
			(done) => `ended after ${Math.round(done.ms / 1000)}s`,
			() => `still running after ${ms / 1000}s`
		);
		const [aloneEnd, watchedEnd] = await Promise.all([waitFor(alone, 120_000), waitFor(watched, 120_000)]);
		notes.nobodyConnected = aloneEnd;
		notes.withAConnectionOpen = watchedEnd;

		// Close the "tab": does it now end by itself?
		socket.close();
		notes.afterTheConnectionClosed = await waitFor(watched, 120_000);

		// And did ending by the idle limit save the files?
		try {
			const snapshot = await alone.experimentalGetExitSnapshot({ timeoutMs: 60_000 });
			images.push(snapshot);
			notes.idleEndLeftASnapshot = true;
		} catch (error) {
			notes.idleEndLeftASnapshot = reason(error);
		}

		await end(alone);
		await end(watched);
		return `nobody connected: ${aloneEnd}; connection open: ${watchedEnd}; after it closed: ${notes.afterTheConnectionClosed}`;
	});


}






// ============================================
// Run, clean up, save
// ============================================
try {
	await setUp();
	await basics();
	await preview();
	await persistence();
	await secrets();
	await network();
	await lifecycle();
} catch (error) {
	console.log(`\nStopped before the tests finished: ${reason(error)}`);
	results.push({ name: "set-up", ok: false, answer: reason(error) });
} finally {
	console.log("\nCleaning up…");
	await Promise.all(sandboxes.map((sandbox) => end(sandbox)));
	for (const snapshot of images) {
		await modal.images.delete(snapshot.imageId).catch(() => undefined);
	}
	await modal.volumes.delete(VOLUME_NAME).catch(() => undefined);
	await modal.secrets.delete(SECRET_NAME, { allowMissing: true }).catch(() => undefined);
	writeFileSync(path.join(here, "results.json"), `${JSON.stringify({ ranAt: new Date().toISOString(), sdk: "modal@0.11.2", size: SIZE, results }, null, "\t")}\n`);
	console.log(`Saved ${results.length} results to scripts/modal-trial/results.json`);
	console.log(results.map((result) => `${result.ok ? "✔" : "✘"} ${result.name}`).join("   "));
}

process.exit(0);
