// @/scripts/routing-eval/run.ts
//
// Does the orchestrator make the right call for each kind of message: run
// the harness, answer without it, ask a question, or point to a button?
//
//   node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/routing-eval/run.ts [runs] [group filter]
//
// It calls the orchestrator the way /api/chat does (same model, same system
// prompt, same tool description) with a stand-in harness: no sandbox, no
// agent, nothing is changed anywhere. Only the model's first step is looked
// at, which is where it decides. Each case runs `runs` times (default 5).
//
// It uses ANTHROPIC_API_KEY, the same key the app uses. Each call sends the
// whole system prompt and costs about 1.5 cents, so a full run (76 cases x 5)
// is about $6. Check the key has credit to spare before running it.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateText, stepCountIs, tool, type ModelMessage } from "ai";
import { z } from "zod";

import { systemPrompt } from "../../ai/prompts";
import { getLanguageModel } from "../../ai/providers";
import { CASES, type Case, type Expect } from "./cases";






// What production sends (see the "Selected Chat Model" log line).
const CHAT_MODEL = process.env.ROUTING_EVAL_MODEL || "claude-sonnet-4-6";
const RUNS = Number(process.argv[2]) || 5;
const FILTER = process.argv[3]?.toLowerCase();
const CONCURRENCY = 8;


// Point ROUTING_EVAL_DESCRIPTION at a draft to try new wording without
// touching the real tool description.
const description = readFileSync(path.join(process.cwd(), process.env.ROUTING_EVAL_DESCRIPTION || "ai/tools/harness-interface.md"), "utf8");


type Outcome = { called: boolean; text: string };


async function runOnce(testCase: Case): Promise<Outcome> {
	const messages: ModelMessage[] = [...(testCase.history ?? []), { role: "user", content: testCase.message }];
	const result = await generateText({
		model: getLanguageModel(CHAT_MODEL),
		system: systemPrompt({
			selectedChatModel: CHAT_MODEL,
			// No location: the choice being measured does not depend on one, and
			// a local run of the app has none either.
			requestHints: { latitude: undefined, longitude: undefined, city: undefined, country: undefined },
			selectedCodeSnippet: testCase.selection,
		}),
		messages,
		// The decision is made in the first step.
		stopWhen: stepCountIs(1),
		tools: {
			requestSuggestions: tool({
				description: "Request writing suggestions for an existing document artifact. Only use this when the user explicitly asks to improve or get suggestions for a document they have already created. Never use for general questions.",
				inputSchema: z.object({ documentId: z.string() }),
				execute: async () => ({ ok: true }),
			}),
			harnessInterface: tool({
				description,
				inputSchema: z.object({}),
				execute: async () => ({ success: true, summary: "(stand-in)", changedFiles: [] }),
			}),
		},
	});
	const called = result.steps.some((step) => step.toolCalls.some((call) => call.toolName === "harnessInterface"));
	return { called, text: result.text };
}


function matches(expect: Expect, outcome: Outcome) {
	switch (expect) {
		case "harness": return outcome.called;
		case "answer": return !outcome.called;
		case "clarify": return !outcome.called && outcome.text.includes("?");
		case "discard": return !outcome.called && /discard/i.test(outcome.text);
		case "undo": return !outcome.called && /undo/i.test(outcome.text);
		case "cancel": return !outcome.called && /stop button/i.test(outcome.text);
		case "publish": return !outcome.called && /publish/i.test(outcome.text);
		case "either": return true;
	}
}


async function main() {
	const cases = CASES.filter((c) => !FILTER || c.group.toLowerCase().includes(FILTER));
	const jobs = cases.flatMap((testCase) => Array.from({ length: RUNS }, () => testCase));
	const outcomes = new Map<Case, (Outcome | { error: string })[]>();
	let next = 0;
	await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
		while (next < jobs.length) {
			const testCase = jobs[next++];
			let outcome: Outcome | { error: string };
			try {
				outcome = await runOnce(testCase);
			} catch (error) {
				outcome = { error: String((error as Error)?.message ?? error).slice(0, 200) };
			}
			outcomes.set(testCase, [...(outcomes.get(testCase) ?? []), outcome]);
		}
	}));


	const rows = cases.map((testCase) => {
		const results = outcomes.get(testCase) ?? [];
		const ok = results.filter((r): r is Outcome => !("error" in r));
		const passed = ok.filter((r) => matches(testCase.expect, r)).length;
		const miss = ok.find((r) => !matches(testCase.expect, r));
		return {
			group: testCase.group,
			name: testCase.name,
			message: testCase.message,
			expect: testCase.expect,
			passed,
			runs: ok.length,
			errors: results.length - ok.length,
			harnessCalls: ok.filter((r) => r.called).length,
			sampleMiss: miss ? (miss.called ? "(called the harness)" : miss.text.replace(/\s+/g, " ").slice(0, 220)) : null,
		};
	});


	const groups = [...new Set(rows.map((row) => row.group))];
	console.log(`\nmodel ${CHAT_MODEL}, ${RUNS} runs per case, ${cases.length} cases\n`);
	for (const group of groups) {
		const inGroup = rows.filter((row) => row.group === group);
		const judged = inGroup.filter((row) => row.expect !== "either");
		const passed = judged.reduce((sum, row) => sum + row.passed, 0);
		const total = judged.reduce((sum, row) => sum + row.runs, 0);
		console.log(`${group.padEnd(26)} ${total ? `${passed}/${total}` : "not judged"}`);
		for (const row of inGroup) {
			const flag = row.expect === "either" ? " " : row.passed === row.runs ? " " : row.passed === 0 ? "X" : "~";
			console.log(`  ${flag} ${String(row.passed).padStart(2)}/${row.runs} ${row.expect.padEnd(8)} harness ${row.harnessCalls}/${row.runs}  ${row.name}${row.errors ? `  (${row.errors} errors)` : ""}`);
			if (row.sampleMiss && row.expect !== "either") {
				console.log(`        said: ${row.sampleMiss}`);
			}
		}
	}


	const out = path.join(process.cwd(), "scripts/routing-eval/last-run.json");
	writeFileSync(out, JSON.stringify({ model: CHAT_MODEL, runs: RUNS, at: new Date().toISOString(), rows }, null, 2));
	console.log(`\nfull results: ${out}`);
}


main().catch((error) => {
	console.error(error);
	process.exit(1);
});
