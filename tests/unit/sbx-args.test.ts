// @/tests/unit/sbx-args.test.ts
//
// The Docker Sandboxes command lines (services/harness/providers/
// docker-sandboxes/sbx.ts), the check that tells Docker's sbx from Vercel's
// (identify.ts) and the allow-list (network.ts). All pure: nothing here runs
// `sbx`. The exact arrays are checked so a flag that changes shows up here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, identifySbx, isUsableSbx, SBX_MIN_VERSION } from "../../services/harness/providers/docker-sandboxes/identify";
import { ANTHROPIC_SECRET_SERVICE, compilerUrlFromSandbox, sandboxAllowedHosts } from "../../services/harness/providers/docker-sandboxes/network";
import {
	assertHost,
	createArgs,
	execArgs,
	findSandbox,
	listArgs,
	parseListJson,
	policyAllowHostArgs,
	policyInitDenyAllArgs,
	publishPortArgs,
	removeArgs,
	sandboxNameFor,
	secretSetArgs,
	stopArgs,
} from "../../services/harness/providers/docker-sandboxes/sbx";






test("each builder's exact arguments", () => {
	assert.deepEqual(createArgs({ name: "dev-site", workspace: "/work/site" }), ["--no-input", "create", "--name", "dev-site", "--no-progress", "claude", "/work/site"]);
	assert.deepEqual(createArgs({ name: "dev-site", workspace: "/work/site", publish: [{ host: 4100, sandbox: 3000 }] }), [
		"--no-input", "create", "--name", "dev-site", "--no-progress", "--publish", "4100:3000", "claude", "/work/site",
	]);
	assert.deepEqual(execArgs({ name: "dev-site", command: "ls" }), ["--no-input", "exec", "--no-progress", "dev-site", "--", "ls"]);
	assert.deepEqual(execArgs({ name: "dev-site", command: "node", args: ["a.js", "--flag"], cwd: "/work/site", env: { A: "1", B_2: "x y" } }), [
		"--no-input", "exec", "--no-progress", "--workdir", "/work/site", "--env", "A=1", "--env", "B_2=x y", "dev-site", "--", "node", "a.js", "--flag",
	]);
	assert.deepEqual(stopArgs("dev-site"), ["--no-input", "stop", "dev-site"]);
	assert.deepEqual(removeArgs("dev-site"), ["--no-input", "rm", "--force", "dev-site"]);
	assert.deepEqual(listArgs(), ["--no-input", "ls", "--json"]);
	assert.deepEqual(publishPortArgs("dev-site", 4100, 3000), ["--no-input", "port", "publish", "dev-site", "4100:3000"]);
	assert.deepEqual(policyInitDenyAllArgs(), ["--no-input", "policy", "init", "deny-all"]);
	assert.deepEqual(policyAllowHostArgs("dev-site", "api.anthropic.com"), ["--no-input", "policy", "allow", "network", "--sandbox", "dev-site", "api.anthropic.com"]);
	assert.deepEqual(policyAllowHostArgs("dev-site", "localhost:4000"), ["--no-input", "policy", "allow", "network", "--sandbox", "dev-site", "localhost:4000"]);
	assert.deepEqual(secretSetArgs(ANTHROPIC_SECRET_SERVICE), ["--no-input", "secret", "set", "anthropic", "--force"]);
	assert.deepEqual(secretSetArgs("anthropic", { sandbox: "dev-site" }), ["--no-input", "secret", "set", "anthropic", "--force", "--sandbox", "dev-site"]);
});


test("awkward values stay single arguments in exec", () => {
	const nasty = ["a b", "--rm", "'q'", "\"dq\"", "x; rm -rf /", "$(whoami)", "`id`"];
	const args = execArgs({ name: "dev-site", command: "echo", args: nasty, env: { V: "a b; c 'd' --e" } });
	const sep = args.indexOf("--");
	assert.deepEqual(args.slice(sep + 1), ["echo", ...nasty]);
	assert.ok(args.includes("V=a b; c 'd' --e"));
});


test("bad names, hosts, paths and env keys are refused", () => {
	for (const name of ["-rf", "--help", "Dev", "a", "dev site", "dev;x", "dev-", "-dev", "dev.site", "default", "x".repeat(64), ""]) {
		assert.throws(() => stopArgs(name), Error, name);
	}
	for (const host of ["-x.com", "--sandbox", "*.example.com", "**", "a.com,b.com", "http://a.com", "a.com/path", "a b.com", "a.com;x", "'a.com'", "a.com:0", "a.com:70000", ""]) {
		assert.throws(() => assertHost(host), Error, host);
	}
	assert.doesNotThrow(() => assertHost("API.anthropic.com"));
	for (const workspace of ["relative/path", "./x", "-x", "/has space", "/a:ro", "/a\tb", ""]) {
		assert.throws(() => createArgs({ name: "dev-site", workspace }), Error, workspace);
	}
	assert.throws(() => execArgs({ name: "dev-site", command: "ls", cwd: "work" }));
	assert.throws(() => execArgs({ name: "dev-site", command: "" }));
	for (const key of ["A=B", "-e", "1A", "A B", ""]) {
		assert.throws(() => execArgs({ name: "dev-site", command: "ls", env: { [key]: "v" } }), Error, key);
	}
	assert.throws(() => publishPortArgs("dev-site", 0, 3000));
	assert.throws(() => publishPortArgs("dev-site", 4000, 1.5));
	assert.throws(() => secretSetArgs("-t"));
});


test("sandboxNameFor makes a safe, stable name", () => {
	assert.equal(sandboxNameFor("My_Site"), "dev-my-site");
	assert.equal(sandboxNameFor("my-site"), sandboxNameFor("my-site"));
	assert.equal(sandboxNameFor("--evil;rm -rf"), "dev-evil-rm-rf");
	assert.equal(sandboxNameFor("site.com__"), "dev-site-com");
	assert.equal(sandboxNameFor("x".repeat(100)).length, 60);
	assert.equal(sandboxNameFor(`${"a".repeat(55)}__b`), `dev-${"a".repeat(55)}`);
	assert.match(sandboxNameFor("Ünïcode Name!"), /^[a-z0-9-]+$/);
	assert.throws(() => sandboxNameFor("___"));
	assert.throws(() => sandboxNameFor(""));
});


test("parseListJson reads the 0.48 array and refuses the old shape", () => {
	const list = parseListJson(JSON.stringify([
		{ name: "dev-a", created_at: "2026-12-01T00:00:00Z", last_used_at: "2026-12-02T00:00:00Z", detached: true, status: "running" },
		{ name: "dev-b" },
	]));
	assert.equal(list.length, 2);
	assert.deepEqual({ ...list[0], raw: undefined }, { name: "dev-a", createdAt: "2026-12-01T00:00:00Z", lastUsedAt: "2026-12-02T00:00:00Z", detached: true, raw: undefined });
	assert.equal(list[0].raw.status, "running");
	assert.equal(findSandbox(list, "dev-b")?.name, "dev-b");
	assert.equal(findSandbox(list, "dev-c"), undefined);
	assert.deepEqual(parseListJson("[]"), []);
	assert.throws(() => parseListJson(JSON.stringify({ sandboxes: [] })));
	assert.throws(() => parseListJson(JSON.stringify([{ id: 1 }])));
	assert.throws(() => parseListJson("not json"));
});




const VERCEL_HELP = `sandbox 2.5.8

▲ sandbox [options] <command>

Commands:
  create   Create a sandbox
  exec     Execute a command in a sandbox
`;

// A made-up sample in the shape of Docker's reference (the real text is not
// documented; see identify.ts).
const DOCKER_HELP = `Docker Sandboxes

Usage:
  sbx [command]

Available Commands:
  create      Create a sandbox for an agent
  exec        Execute a command inside a sandbox
  policy      Manage sandbox policies
  secret      Manage stored secrets
  version     Show Docker Sandboxes version information
`;

const DOCKER_VERSION = "Docker Sandboxes\nClient version: v0.49.1\n";


test("identifySbx tells Docker's sbx from Vercel's", () => {
	assert.deepEqual(identifySbx(VERCEL_HELP), { kind: "vercel", version: "2.5.8" });
	assert.deepEqual(identifySbx(DOCKER_HELP), { kind: "docker", version: undefined });
	assert.deepEqual(identifySbx(DOCKER_VERSION), { kind: "docker", version: "0.49.1" });
	assert.deepEqual(identifySbx(`${DOCKER_HELP}\n${DOCKER_VERSION}`), { kind: "docker", version: "0.49.1" });
	assert.deepEqual(identifySbx("command not found"), { kind: "unknown" });
	assert.deepEqual(identifySbx(""), { kind: "unknown" });

	assert.equal(isUsableSbx(identifySbx(DOCKER_VERSION)), true);
	assert.equal(isUsableSbx(identifySbx("Docker Sandboxes version 0.47.9")), false);
	assert.equal(isUsableSbx(identifySbx(DOCKER_HELP)), false);
	assert.equal(isUsableSbx(identifySbx(VERCEL_HELP)), false);
	assert.equal(SBX_MIN_VERSION, "0.48.0");
	assert.equal(compareVersions("v0.48.0", "0.48.0"), 0);
	assert.equal(compareVersions("0.100.0", "0.48.0"), 1);
});




test("the allow-list is the Anthropic API and the compiler on the host, nothing else", () => {
	assert.equal(ANTHROPIC_SECRET_SERVICE, "anthropic");
	assert.deepEqual(sandboxAllowedHosts(4000), ["api.anthropic.com", "localhost:4000"]);
	assert.equal(compilerUrlFromSandbox(4000), "http://host.docker.internal:4000");
	for (const host of sandboxAllowedHosts(4000)) {
		assert.doesNotThrow(() => policyAllowHostArgs("dev-site", host));
	}
	assert.throws(() => sandboxAllowedHosts(0));
	assert.throws(() => sandboxAllowedHosts(65536));
});
