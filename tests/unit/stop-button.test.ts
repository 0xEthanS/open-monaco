// @/tests/unit/stop-button.test.ts
//
// When the stop button has a change to stop (harnessIsPending in
// components/chat/multimodal-input.tsx). It decides whether Stop calls
// /api/devenv/stop and waits, or only stops the reply.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { harnessIsPending } from "@/components/chat/multimodal-input";






type Messages = Parameters<typeof harnessIsPending>[0];

const user = { id: "u", role: "user", parts: [{ type: "text", text: "make it bigger" }] };
const assistant = (...parts: unknown[]) => ({ id: "a", role: "assistant", parts });
const harness = (state: string) => ({ type: "tool-harnessInterface", toolCallId: "toolu_1", state });
const pending = (...messages: unknown[]) => harnessIsPending(messages as Messages);






describe("is a change running for this reply?", () => {


	it("is not when there are no messages or the last one is the user's", () => {
		assert.equal(pending(), false);
		assert.equal(pending(user), false);
		assert.equal(pending(assistant(harness("input-available")), user), false);
	});


	it("is not while the reply is only text", () => {
		assert.equal(pending(user, assistant({ type: "text", text: "Sure" })), false);
	});


	it("is from the moment the tool is called until it answers", () => {
		assert.equal(pending(user, assistant(harness("input-streaming"))), true);
		assert.equal(pending(user, assistant(harness("input-available"))), true);
	});


	it("is not once the tool has answered or failed", () => {
		assert.equal(pending(user, assistant(harness("output-available"))), false);
		assert.equal(pending(user, assistant(harness("output-error"))), false);
	});


	it("ignores other tools and the status badge", () => {
		assert.equal(pending(user, assistant({ type: "tool-requestSuggestions", state: "input-available" })), false);
		assert.equal(pending(user, assistant({ type: "data-harness-interface", data: { status: "loading" } })), false);
	});


});
