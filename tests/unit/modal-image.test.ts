// @/tests/unit/modal-image.test.ts
//
// The image a dev environment sandbox starts from on Modal
// (services/dev-environment/providers/modal/image.ts) and the request its
// supervisor is sent to start a server. Data only: nothing here talks to
// Modal. The supervisor itself is parsed in sandbox-scripts.test.ts, and run
// for real by scripts/modal-trial/image-trial.mjs.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { APP_DIR, HOME_DIR, OPENCODE_BIN, OPENCODE_VERSION, TOOLS_DIR } from "@/services/dev-environment/config";
import {
	MODAL_MAIN_COMMAND,
	MODAL_QUEUE_DIR,
	MODAL_SUPERVISOR_FILE,
	modalImageCommands,
	modalImageVersion,
	modalStartRequest,
} from "@/services/dev-environment/providers/modal/image";
import { SUPERVISOR_SCRIPT } from "@/services/dev-environment/providers/modal/supervisor-script";






describe("the Modal image", () => {


	const lines = modalImageCommands();
	const all = lines.join("\n");


	it("is only Dockerfile instructions", () => {
		for (const line of lines) {
			assert.match(line, /^(RUN|ENV|WORKDIR) /, line.slice(0, 60));
			assert.equal(line.includes("\n"), false, "one instruction per line");
		}
	});


	it("installs the pinned opencode release where the dev environment looks for it", () => {
		assert.ok(all.includes(`--version ${OPENCODE_VERSION}`));
		assert.ok(all.includes(`${OPENCODE_BIN} --version`));
	});


	it("makes the folders the shared code uses, and sets HOME to match", () => {
		assert.ok(all.includes(TOOLS_DIR));
		assert.ok(all.includes(APP_DIR.slice(0, APP_DIR.lastIndexOf("/"))));
		assert.ok(lines.includes(`ENV HOME=${HOME_DIR}`));
		assert.ok(all.includes(MODAL_QUEUE_DIR));
	});


	it("carries the supervisor exactly as written", () => {
		const line = lines.find((entry) => entry.includes(MODAL_SUPERVISOR_FILE) && entry.includes("base64 -d"));
		assert.ok(line);
		const encoded = /^RUN echo (\S+) \| base64 -d/.exec(line)?.[1] ?? "";
		assert.equal(Buffer.from(encoded, "base64").toString("utf8"), SUPERVISOR_SCRIPT.trimStart());
	});


	it("runs the supervisor as the sandbox's main command, under tini", () => {
		assert.deepEqual(MODAL_MAIN_COMMAND.slice(0, 4), ["tini", "--", "sh", "-c"]);
		assert.equal(MODAL_MAIN_COMMAND.length, 5);
		assert.ok(MODAL_MAIN_COMMAND[4].endsWith(`exec node ${MODAL_SUPERVISOR_FILE}`));
	});


	// A sandbox started from saved files has the supervisor it was saved
	// with: the main command puts the current one in its place first.
	it("writes the current supervisor over the one in the sandbox before running it", () => {
		const encoded = /echo (\S+) \| base64 -d > (\S+)\.new && mv \2\.new \2\)/.exec(MODAL_MAIN_COMMAND[4]);
		assert.ok(encoded);
		assert.equal(encoded[2], MODAL_SUPERVISOR_FILE);
		assert.equal(Buffer.from(encoded[1], "base64").toString("utf8"), SUPERVISOR_SCRIPT.trimStart());
	});


	it("has a version that is stable, and short enough for a name", () => {
		assert.equal(modalImageVersion(), modalImageVersion());
		assert.match(modalImageVersion(), /^[0-9a-f]{12}$/);
	});


});






describe("a request to start a server", () => {


	it("is one JSON file in the supervisor's queue", () => {
		const request = modalStartRequest({ cmd: "npm", args: ["run", "dev"], cwd: "/vercel/sandbox/app", env: { PORT: "3001" } }, "abc");
		assert.equal(request.path, `${MODAL_QUEUE_DIR}/abc.json`);
		assert.deepEqual(JSON.parse(String(request.content)), { cmd: "npm", args: ["run", "dev"], cwd: "/vercel/sandbox/app", env: { PORT: "3001" } });
	});


	it("fills in what was left out", () => {
		const request = modalStartRequest({ cmd: "node" }, "abc");
		assert.deepEqual(JSON.parse(String(request.content)), { cmd: "node", args: [], env: {} });
	});


	it("gets a name of its own each time, ending in .json (what the supervisor looks for)", () => {
		const first = modalStartRequest({ cmd: "node" });
		const second = modalStartRequest({ cmd: "node" });
		assert.notEqual(first.path, second.path);
		assert.match(first.path, /^\/opt\/harness\/queue\/[\w-]+\.json$/);
	});


});
