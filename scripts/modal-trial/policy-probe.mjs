// @/scripts/modal-trial/policy-probe.mjs
//
// One question: Modal's SDK refuses a sandbox made with both a list of
// allowed domains and header rules ("experimentalOutboundPolicy cannot be
// used with outboundDomainAllowlist"). Is there a combination that gives
// both: only listed hosts reachable, AND a secret header added outside the
// sandbox? Each way of trying is run and reported.
//
//   cd scripts/modal-trial
//   node --env-file=../../.env.local policy-probe.mjs
//
// Made-up values only. Removes what it creates.

import { ExperimentalOutboundPolicy, ModalClient } from "modal";

const modal = new ModalClient();
const app = await modal.apps.fromName("harness-trial", { createIfMissing: true });
const image = await modal.images.fromRegistry("node:24-slim").dockerfileCommands(["RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*"]).build(app);
const SECRET = "harness-trial-probe";
const VALUE = "made-up-probe-value";
const ECHO = "httpbin.org";

await modal.cpClient.secretGetOrCreate({ deploymentName: SECRET, environmentName: modal.profile.environment ?? "", objectCreationType: 3, envDict: { TOKEN: VALUE }, appId: "", requiredKeys: [] });
const secret = await modal.secrets.fromName(SECRET);
const policy = () => new ExperimentalOutboundPolicy().withHeaderReplacement({ domain: ECHO, secret, headers: { Authorization: "Bearer $TOKEN" } });

async function sh(sandbox, script) {
	const run = await sandbox.exec(["bash", "-c", script], { stdout: "pipe", stderr: "pipe" });
	const [out] = await Promise.all([run.stdout.readText(), run.stderr.readText(), run.wait()]);
	return out.trim();
}

// What a sandbox can do right now: is the header added, is another host reachable.
async function look(sandbox) {
	const echoed = await sh(sandbox, `curl -s -m 12 https://${ECHO}/headers || true`);
	const other = await sh(sandbox, `curl -s -o /dev/null -m 12 -w "%{http_code}" https://example.com/ || true`);
	const header = echoed.includes(VALUE) ? "header added" : echoed.includes("headers") ? "reached, NO header" : "not reached";
	return `${ECHO}: ${header}; example.com: ${other === "200" ? "reachable" : "blocked"}`;
}

const brief = (error) => `${error?.name ?? "Error"}: ${String(error?.message ?? error).slice(0, 220)}`;

async function attempt(name, work) {
	let sandbox;
	const made = [];
	try {
		const lines = await work((params) => modal.sandboxes.create(app, image, { timeoutMs: 5 * 60 * 1000, ...params }).then((one) => { made.push(one); return one; }));
		console.log(`\n${name}\n  ${lines.join("\n  ")}`);
	} catch (error) {
		console.log(`\n${name}\n  refused: ${brief(error)}`);
	} finally {
		await Promise.all(made.map((one) => one.terminate().catch(() => undefined)));
	}
	return sandbox;
}

await attempt("A. header rules at creation, then the domain list added afterwards", async (create) => {
	const sandbox = await create({ experimentalOutboundPolicy: policy() });
	const lines = [`as made:      ${await look(sandbox)}`];
	try {
		await sandbox.updateNetworkPolicy({ outboundDomainAllowlist: [ECHO], outboundCidrAllowlist: [] });
		lines.push(`after list:   ${await look(sandbox)}`);
	} catch (error) {
		lines.push(`adding the list refused: ${brief(error)}`);
	}
	return lines;
});

await attempt("B. header rules and an EMPTY address list at creation, then the domain list", async (create) => {
	const sandbox = await create({ experimentalOutboundPolicy: policy(), outboundCidrAllowlist: [] });
	const lines = [`as made:      ${await look(sandbox)}`];
	try {
		await sandbox.updateNetworkPolicy({ outboundDomainAllowlist: [ECHO], outboundCidrAllowlist: [] });
		lines.push(`after list:   ${await look(sandbox)}`);
	} catch (error) {
		lines.push(`adding the list refused: ${brief(error)}`);
	}
	return lines;
});

await attempt("C. the domain list at creation, then header rules added afterwards", async (create) => {
	const sandbox = await create({ outboundDomainAllowlist: [ECHO], outboundCidrAllowlist: [] });
	const lines = [`as made:      ${await look(sandbox)}`];
	try {
		await sandbox.experimentalUpdateOutboundPolicy(policy());
		lines.push(`after rules:  ${await look(sandbox)}`);
	} catch (error) {
		lines.push(`adding the rules refused: ${brief(error)}`);
	}
	return lines;
});

await attempt("D. header rules only: does a header rule by itself limit where the sandbox can go?", async (create) => {
	const sandbox = await create({ experimentalOutboundPolicy: policy() });
	return [`as made:      ${await look(sandbox)}`];
});

await modal.secrets.delete(SECRET, { allowMissing: true }).catch(() => undefined);
process.exit(0);
