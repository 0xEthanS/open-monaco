// @/tests/unit/run-steps.test.ts
//
// A run's slowest step (services/dev-environment/run-steps.ts): picked out of
// opencode's list of a session's messages, among the ones the run added. The
// first case is the run this was written for: 130 seconds on a command that
// then ran in a hundredth of one.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readRunStep, SLOW_STEP_SECONDS, slowestStep } from "@/services/dev-environment/run-steps";






const tool = (name: string, start: number, end: number, input: object = {}) => ({ type: "tool", tool: name, state: { status: "completed", input, time: { start, end } } });
const message = (id: string, parts: object[]) => ({ info: { id, role: "assistant" }, parts });


describe("a run's slowest step", () => {


	it("is the longest tool call, with what it was asked and what the run's calls took together", () => {
		const messages = [
			message("m1", [{ type: "step-start" }, tool("grep", 2000, 2600, { pattern: "Proudly Serving", path: "/vercel/sandbox/app" })]),
			message("m2", [tool("read", 10000, 10100, { filePath: "/vercel/sandbox/app/app/page.tsx", limit: 80 }), tool("bash", 10500, 140100, { command: "cat components/ui/button.tsx | head -60;\n  grep -rn \"buttonVariants\" app components" })]),
			message("m3", [tool("bash", 149200, 154200, { command: "npx tsc --noEmit 2>&1 | head" }), { type: "text", text: "done" }]),
		];
		assert.deepEqual(slowestStep(messages, new Set()), {
			tool: "bash",
			seconds: 129.6,
			what: "cat components/ui/button.tsx | head -60; grep -rn \"buttonVariants\" app components",
			steps: 4,
			toolSeconds: 135.3,
		});
	});


	it("leaves out the messages the session had before the run", () => {
		const messages = [
			message("old", [tool("bash", 0, 90000, { command: "an earlier run's slow step" })]),
			message("new", [tool("edit", 100000, 100400, { filePath: "app/page.tsx" })]),
		];
		assert.deepEqual(slowestStep(messages, new Set(["old"])), { tool: "edit", seconds: 0.4, what: "app/page.tsx", steps: 1, toolSeconds: 0.4 });
		// The run's costs are kept as a map of the same ids; that works too.
		assert.equal(slowestStep(messages, new Map([["old", 0.01]]))?.tool, "edit");
	});


	it("is nothing for a run that called no tool", () => {
		assert.equal(slowestStep([message("m1", [{ type: "text", text: "I can't do that." }])], new Set()), null);
		assert.equal(slowestStep([], new Set()), null);
	});


	it("is nothing for what is not a list of messages, and skips what is not a timed tool call", () => {
		assert.equal(slowestStep(null, new Set()), null);
		assert.equal(slowestStep({ error: "not found" }, new Set()), null);
		const messages = [
			{ parts: [tool("bash", 0, 50000)] },
			message("m1", [{ type: "tool", tool: "bash", state: { status: "running", time: { start: 5 } } }, { type: "tool", tool: "bash", state: { time: { start: 9000, end: 100 } } }, tool("read", 100, 300)]),
		];
		assert.deepEqual(slowestStep(messages, new Set()), { tool: "read", seconds: 0.2, what: "", steps: 1, toolSeconds: 0.2 });
	});


	it("keeps what a step was asked short", () => {
		const step = slowestStep([message("m1", [tool("bash", 0, 1000, { command: "x".repeat(2000) })])], new Set());
		assert.equal(step?.what.length, 300);
	});


});


describe("a slowest step read back from the run record", () => {


	it("comes back as it was saved", () => {
		const saved = { tool: "bash", seconds: 129.6, what: "grep -rn x app", steps: 12, toolSeconds: 137.2 };
		assert.deepEqual(readRunStep(saved), saved);
	});


	it("is nothing for a run without one, or a value that is not one", () => {
		assert.equal(readRunStep(null), null);
		assert.equal(readRunStep(undefined), null);
		assert.equal(readRunStep("bash 12s"), null);
		assert.equal(readRunStep({ tool: "bash" }), null);
		assert.equal(readRunStep({ tool: 5, seconds: 2 }), null);
	});


	it("counts as slow from thirty seconds", () => {
		assert.equal(SLOW_STEP_SECONDS, 30);
	});


});
