// Reproducing a stall inside an agent run (found 2026-12-02 on morgan-utility-board:
// a first change took 170 s, 130 s of it one trivial bash command that the agent
// called in the same step as a file read, and that then ran in 0.01 s).
//
// Asks the site's own opencode for a few read-only steps, several times, and
// prints how long each tool call took as opencode recorded it. Nothing is
// edited: the prompts say so, and the working copy is compared before and after.
//
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/agent-stall-trial.ts new-test-repo
//     FRESH=1    stop the sandbox and start it again first (as a first run of the day is)
//     ROUNDS=3   how many times to ask each way (default 3)
import { openDevEnvironment, stopDevEnvironment } from "@/services/dev-environment";
import { OPENCODE_MODEL, OPENCODE_PORT, opencodePasswordFor } from "@/services/dev-environment/config";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const COMMAND = `cat app/layout.tsx | head -60; grep -rn "btn-primary" app --include=*.tsx | grep -v "globals" | head -5`;

const PROMPTS: Record<string, string> = {
	// What the slow run did: a file read and a bash command in one step.
	together: `Do not change any file. In ONE step, make exactly these two tool calls at the same time: (1) the read tool on app/page.tsx with limit 80, and (2) the bash tool with this exact command: ${COMMAND}\nThen reply with the single word: done`,
	// The same two, one after the other.
	apart: `Do not change any file. First call the read tool on app/page.tsx with limit 80 and wait for its result. Then, in a separate step, call the bash tool with this exact command: ${COMMAND}\nThen reply with the single word: done`,
};

// Printed inside the sandbox: each tool call of a session, with how long it took.
const READ_DB = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/tmp/oc-trial/opencode.db", { readOnly: true });
const out = [];
for (const m of db.prepare("select id from message where session_id = ? order by time_created").all(process.argv[2])) {
  const tools = db.prepare("select data from part where message_id = ? order by time_created").all(m.id).map((p) => JSON.parse(p.data)).filter((d) => d.type === "tool");
  if (tools.length) out.push(tools.map((d) => d.tool + " " + (((d.state.time || {}).end - (d.state.time || {}).start) / 1000).toFixed(1) + "s").join(" + "));
}
console.log(out.join(" | "));
`;

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	const rounds = Number(process.env.ROUNDS ?? 3);

	if (process.env.FRESH === "1") {
		await stopDevEnvironment(repo);
		for (let i = 0; i < 40 && (await modalSandboxes.running(repo)); i++) await wait(2000);
	}
	await openDevEnvironment(repo);
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) throw new Error("not running");

	const sh = async (script: string) => (await (await sandbox.runCommand({ cmd: "bash", args: ["-c", script] })).stdout()).trim();
	const auth = Buffer.from(`opencode:${opencodePasswordFor(sandbox.name)}`).toString("base64");
	const api = (path: string, body: unknown) => fetch(`${sandbox.domain(OPENCODE_PORT)}${path}`, {
		method: "POST",
		headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

	const before = await sh("cd /vercel/sandbox/app && git status --short && git diff | md5sum");
	await sh(`mkdir -p /tmp/oc-trial && cat > /tmp/oc-trial/read.js <<'EOF'\n${READ_DB}\nEOF`);
	console.log("opencode", await sh("~/.opencode/bin/opencode --version"), "| sandbox up", await sh("uptime | sed 's/,.*//'"));

	for (let round = 1; round <= rounds; round++) {
		for (const [name, prompt] of Object.entries(PROMPTS)) {
			const created = await api("/session", { title: `stall trial ${name} ${round}` });
			const session = (await created.json()) as { id: string };
			const started = Date.now();
			const response = await api(`/session/${session.id}/message`, { model: OPENCODE_MODEL, parts: [{ type: "text", text: prompt }] });
			await response.text();
			const seconds = ((Date.now() - started) / 1000).toFixed(1);
			const tools = await sh(`cp ~/.local/share/opencode/opencode.db* /tmp/oc-trial/ && node /tmp/oc-trial/read.js ${session.id} 2>/dev/null`);
			console.log(`round ${round} ${name.padEnd(8)} ${seconds.padStart(6)} s total | ${response.status} | ${tools}`);
		}
	}

	const after = await sh("cd /vercel/sandbox/app && git status --short && git diff | md5sum");
	console.log(before === after ? "working copy unchanged" : `WORKING COPY CHANGED:\n${before}\n---\n${after}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).slice(0, 600)); process.exit(1); });
