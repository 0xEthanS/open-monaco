// @/tests/unit/dev-sandbox-provider-name.test.ts
//
// DEV_ENV_PROVIDER picks the sandbox service (devSandboxProviderName in
// services/harness/config.ts). Unset must stay Modal, so a deployment that
// never set it runs as before, and a value that is neither name must throw
// rather than quietly pick one.
//
// It imports config.ts, not providers/index.ts: that one imports
// "server-only", which throws outside Next's server build.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { devSandboxProviderName } from "../../services/harness/config";






const before = process.env.DEV_ENV_PROVIDER;

afterEach(() => {
	if (before === undefined) {
		delete process.env.DEV_ENV_PROVIDER;
	} else {
		process.env.DEV_ENV_PROVIDER = before;
	}
});




test("unset or empty is modal", () => {
	delete process.env.DEV_ENV_PROVIDER;
	assert.equal(devSandboxProviderName(), "modal");
	process.env.DEV_ENV_PROVIDER = "";
	assert.equal(devSandboxProviderName(), "modal");
});


test("modal is modal", () => {
	process.env.DEV_ENV_PROVIDER = "modal";
	assert.equal(devSandboxProviderName(), "modal");
});


test("docker-sandboxes is docker-sandboxes", () => {
	process.env.DEV_ENV_PROVIDER = "docker-sandboxes";
	assert.equal(devSandboxProviderName(), "docker-sandboxes");
});


test("docker is docker (plain containers)", () => {
	process.env.DEV_ENV_PROVIDER = "docker";
	assert.equal(devSandboxProviderName(), "docker");
});


test("anything else throws, naming the three accepted values", () => {
	process.env.DEV_ENV_PROVIDER = "vercel";
	assert.throws(() => devSandboxProviderName(), /"modal".*"docker-sandboxes".*"docker"/);
	process.env.DEV_ENV_PROVIDER = "Docker";
	assert.throws(() => devSandboxProviderName(), /DEV_ENV_PROVIDER/);
});
