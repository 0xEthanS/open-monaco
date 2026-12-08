// @/tests/unit/sandbox-events.test.ts
//
// Sandbox events (services/dev-environment/sandbox-events.ts): what a logged
// failure becomes for the admin's dashboard, and how the same event seen
// again is recognised as the same, so it is counted and not listed twice.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { eventMessage, eventSignature, SANDBOX_EVENT_KIND_LABELS, SANDBOX_EVENT_KINDS, siteOfSandboxName } from "@/services/dev-environment/sandbox-events";






describe("what an event says", () => {


	it("is an error's message, not its stack", () => {
		assert.equal(eventMessage(new Error("An error occurred while executing a database query.")), "An error occurred while executing a database query.");
	});


	it("is text as it is, on one line", () => {
		assert.equal(eventMessage("fatal: unable to access\n  'https://github.com/x/y.git'"), "fatal: unable to access 'https://github.com/x/y.git'");
	});


	it("is the values, for anything else", () => {
		assert.equal(eventMessage({ from: "checkpoint", copyRecordedAt: null }), "{\"from\":\"checkpoint\",\"copyRecordedAt\":null}");
		assert.equal(eventMessage(undefined), "");
		assert.equal(eventMessage(null), "");
	});


	it("is kept short", () => {
		assert.equal(eventMessage("x".repeat(5000)).length, 600);
	});


	it("is still something for a value that cannot be written out", () => {
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		assert.equal(typeof eventMessage(loop), "string");
	});


});


describe("recognising the same event again", () => {


	const event = (message: string, source = "Copy not recorded", kind: "copy" | "agent" = "copy") => eventSignature({ kind, source, message });


	it("ignores the ids, numbers and times that differ from one occurrence to the next", () => {
		assert.equal(
			event("ClientError: image im-01M8W4T25BCWJV92952S509RDD not found after 795 ms at 2026-12-02T19:48:19.952Z"),
			event("ClientError: image im-01M8SMF1QFFAAAAAAAAAAAAAAA not found after 1340 ms at 2026-11-30T20:23:19.746Z"),
		);
		assert.equal(
			event("bash took 129.6s: grep -rn x app", "Slow step in a run", "agent"),
			event("bash took 44s: grep -rn x app", "Slow step in a run", "agent"),
		);
		assert.equal(event("run 7f3c2a10-1b2c-4d5e-8f90-123456789abc was abandoned"), event("run 00000000-0000-4000-8000-000000000000 was abandoned"));
	});


	it("tells different events apart", () => {
		assert.notEqual(event("image not found"), event("permission denied"));
		assert.notEqual(event("x", "Copy not recorded"), event("x", "Checkpoint not saved"));
		assert.notEqual(event("x", "Same words", "copy"), event("x", "Same words", "agent"));
	});


	it("does not care about case or spacing", () => {
		assert.equal(event("Image   NOT found"), event("image not found"));
	});


});


describe("which site an event belongs to", () => {


	it("is the sandbox's name without its prefix", () => {
		assert.equal(siteOfSandboxName("dev-morgan-utility-board"), "morgan-utility-board");
		assert.equal(siteOfSandboxName("dev-dev-tools"), "dev-tools");
	});


	it("says so when it is not known", () => {
		assert.equal(siteOfSandboxName(null), "(unknown site)");
		assert.equal(siteOfSandboxName(""), "(unknown site)");
	});


});


describe("the kinds of event", () => {


	it("each have a name for the admin's table", () => {
		for (const kind of SANDBOX_EVENT_KINDS) {
			assert.ok(SANDBOX_EVENT_KIND_LABELS[kind]);
		}
	});


});
