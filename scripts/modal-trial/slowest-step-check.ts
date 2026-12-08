// Does slowestStep (services/dev-environment/run-steps.ts) read opencode's real message
// list? Asks the test site's agent for one read-only step with a 3-second command in it.
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/slowest-step-check.ts new-test-repo
import { openDevEnvironment } from "@/services/dev-environment";
import { OPENCODE_MODEL, OPENCODE_PORT, opencodePasswordFor } from "@/services/dev-environment/config";
import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";
import { slowestStep } from "@/services/dev-environment/run-steps";

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	await openDevEnvironment(repo);
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) throw new Error("not running");
	const auth = Buffer.from(`opencode:${opencodePasswordFor(sandbox.name)}`).toString("base64");
	const api = (path: string, body?: unknown) => fetch(`${sandbox.domain(OPENCODE_PORT)}${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const session = (await (await api("/session", { title: "slowest step check" })).json()) as { id: string };
	await (await api(`/session/${session.id}/message`, {
		model: OPENCODE_MODEL,
		parts: [{ type: "text", text: "Do not change any file. Call the read tool on app/page.tsx with limit 20. Then call the bash tool with exactly: sleep 3; echo waited\nThen reply with the single word: done" }],
	})).text();
	const list = await (await api(`/session/${session.id}/message`)).json();
	console.log("messages:", Array.isArray(list) ? list.length : "not a list");
	console.log("slowest step:", JSON.stringify(slowestStep(list, new Set())));
	for (const m of list as { parts?: { type?: string; tool?: string; state?: { status?: string; input?: unknown; time?: unknown } }[] }[]) {
		for (const p of m.parts ?? []) {
			if (p.type === "tool") console.log("  tool", p.tool, p.state?.status, JSON.stringify(p.state?.time), JSON.stringify(p.state?.input).slice(0, 80));
		}
	}
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).slice(0, 500)); process.exit(1); });
