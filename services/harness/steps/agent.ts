// @/services/harness/steps/agent.ts
//
// The coding agent, whichever it is: each step here hands over to opencode
// (steps/opencode.ts, the default) or Claude Code (steps/claude-code.ts),
// by HARNESS_AGENT (agentName in config.ts). Flows and steps import the
// agent's steps from here, so they read the same whichever agent runs.
//
// With HARNESS_AGENT unset every call goes straight to opencode's own step,
// with the same arguments and the same answer. The one change: sendPrompt's
// answer is tagged with the agent that gave it, so readAgentReply reads it
// the way that agent wrote it.

import "server-only";

import { agentName } from "../config";
import type { DevSandbox } from "../providers/types";
import type { RunStep } from "../run-steps";
import type { RunProgress, ToolServer } from "../types";
import * as claudeCode from "./claude-code";
import * as opencode from "./opencode";






export type AgentResponse =
	| { agent: "opencode"; response: Response }
	| { agent: "claude-code"; output: claudeCode.ClaudeCodeOutput };


// What a run cost, and its slowest step, read once it has ended
// (trackRunCost in each agent's file says how).
export type RunCostTracker = {
	cost: (fallback?: number) => Promise<number | undefined>;
	slowest: () => Promise<RunStep | null>;
};


export async function agentIsBusy(sandbox: DevSandbox): Promise<boolean | null> {
	return agentName() === "claude-code" ? claudeCode.agentIsBusy(sandbox) : opencode.agentIsBusy(sandbox);
}


export async function stopAgent(sandbox: DevSandbox): Promise<string[]> {
	return agentName() === "claude-code" ? claudeCode.stopAgent(sandbox) : opencode.stopAgent(sandbox);
}


export async function getOrCreateSession(sandbox: DevSandbox, chatId: string): Promise<string> {
	return agentName() === "claude-code" ? claudeCode.getOrCreateSession(sandbox, chatId) : opencode.getOrCreateSession(sandbox, chatId);
}


export async function trackRunCost(sandbox: DevSandbox, sessionId: string): Promise<RunCostTracker> {
	return agentName() === "claude-code" ? claudeCode.trackRunCost(sandbox, sessionId) : opencode.trackRunCost(sandbox, sessionId);
}


// null: the run budget ran out.
// toolServers: the run's extra tool servers. Claude Code only; opencode
// runs without them, and the log says so.
export async function sendPrompt(sandbox: DevSandbox, sessionId: string, text: string, { toolServers = [] }: { toolServers?: ToolServer[] } = {}): Promise<AgentResponse | null> {
	if (agentName() === "claude-code") {
		const output = await claudeCode.sendPrompt(sandbox, sessionId, text, { toolServers });
		return output ? { agent: "claude-code", output } : null;
	}
	if (toolServers.length > 0) {
		console.log("---------- Dev Env Tool Servers: left out of this run, opencode is not given tool servers: ", toolServers.map((server) => server.name).join(", "));
	}
	const response = await opencode.sendPrompt(sandbox, sessionId, text);
	return response ? { agent: "opencode", response } : null;
}


export async function readAgentReply(sandbox: DevSandbox, answer: AgentResponse) {
	return answer.agent === "claude-code"
		? claudeCode.readAgentReply(sandbox, answer.output)
		: opencode.readAgentReply(sandbox, answer.response);
}



// What the running (or last) run has done so far (getRunProgress). Claude
// Code's runs leave their output in a file as they go (readRunProgress in
// claude-code.ts). opencode's progress is not read: it would come from its
// server's message list, which nothing here turns into events yet.
export async function readRunProgress(sandbox: DevSandbox, options: { chatId?: string; after?: number }): Promise<RunProgress> {
	if (agentName() === "claude-code") {
		return claudeCode.readRunProgress(sandbox, options);
	}
	return { available: false, reason: "Progress is not available for this agent (opencode).", running: false, events: [], next: options.after ?? 0 };
}


// Whether readRunProgress can say anything for the agent in use, asked
// before a sandbox is looked up.
export function agentHasProgress() {
	return agentName() === "claude-code";
}
