// @/services/harness/steps/opencode.ts
//
// Talking to the coding agent's server (opencode serve) in a sandbox:
// sessions, requests, costs, whether it is busy, and stopping it.

import "server-only";

import { AGENT_RUN_BUDGET_MS, HOME_DIR, OPENCODE_MODEL, OPENCODE_PORT, opencodePasswordFor } from "../config";
import { SESSIONS_DIR } from "../constants";
import type { DevSandbox } from "../providers/types";
import { type RunStep, slowestStep } from "../run-steps";
import { noteEvent } from "./sandbox";
import { sh } from "./shell";






// ---- The agent server's state ----
// Small requests with their own timeout: these must never hang a caller.
// true or false when the agent server answered; null when it could not be
// asked (unreachable, timed out, an error status, an answer in another shape).
export async function agentIsBusy(sandbox: DevSandbox): Promise<boolean | null> {
	try {
		const response = await opencodeFetch(sandbox, "/session/status", { signal: AbortSignal.timeout(10_000) });
		if (!response.ok) {
			return null;
		}
		const sessions = (await response.json()) as Record<string, { type?: string }> | null;
		if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) {
			return null;
		}
		return Object.values(sessions).some((session) => Boolean(session?.type) && session.type !== "idle");
	} catch {
		return null;
	}
}


// Reject every pending question and abort every working session. Returns
// the ids of the sessions it aborted.
export async function stopAgent(sandbox: DevSandbox) {
	const aborted: string[] = [];
	const quick = () => AbortSignal.timeout(10_000);
	try {
		const questions = await opencodeFetch(sandbox, "/question", { signal: quick() });
		if (questions.ok) {
			for (const question of (await questions.json()) as { id: string }[]) {
				await opencodeFetch(sandbox, `/question/${question.id}/reject`, { method: "POST", signal: quick() }).catch(() => null);
			}
		}
		const status = await opencodeFetch(sandbox, "/session/status", { signal: quick() });
		if (status.ok) {
			for (const [id, session] of Object.entries((await status.json()) as Record<string, { type?: string }>)) {
				if (session?.type && session.type !== "idle") {
					await opencodeFetch(sandbox, `/session/${id}/abort`, { method: "POST", signal: quick() }).catch(() => null);
					aborted.push(id);
				}
			}
		}
	} catch (error) {
		console.log("---------- Dev Env Stop Agent Error: ", error);
		noteEvent(sandbox, "agent", "Agent could not be stopped", error);
	}
	//console.log("---------- Dev Env Agent Stopped (sessions): ", aborted);
	return aborted;
}


export async function opencodeFetch(sandbox: DevSandbox, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}) {
	const auth = Buffer.from(`opencode:${opencodePasswordFor(sandbox.name)}`).toString("base64");
	const response = await fetch(`${sandbox.domain(OPENCODE_PORT)}${path}`, {
		method: init.method ?? "GET",
		headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
		body: init.body === undefined ? undefined : JSON.stringify(init.body),
		signal: init.signal,
	});
	return response;
}


// opencode answers a server-side failure with only a reference
// ({"message":"Unexpected server error...","ref":"err_..."}); the real error is
// in its log inside the sandbox. Look the reference up there so the failure
// that reaches our logs says what actually went wrong.
export async function opencodeErrorCause(sandbox: DevSandbox, body: string) {
	const ref = /"ref":"(err_[A-Za-z0-9]+)"/.exec(body)?.[1];
	if (!ref) {
		return null;
	}
	const line = await sh(
		sandbox,
		`grep -h "ref=${ref}" ${HOME_DIR}/.local/share/opencode/log/*.log 2>/dev/null | tail -1`
	).catch(() => null);
	const error = /error="((?:[^"\\]|\\.)*)"/.exec(line?.stdout ?? "")?.[1];
	return error ? `${error} (${ref})` : null;
}


// opencode writes one assistant message per model step, each with its own
// cost, so a run's real cost is the sum over the messages it added. Returns
// every assistant message in the session as id -> cost (USD).
export async function listSessionCosts(sandbox: DevSandbox, sessionId: string) {
	const response = await opencodeFetch(sandbox, `/session/${sessionId}/message`);
	if (!response.ok) {
		throw new Error(`opencode message list failed: ${response.status}`);
	}
	const messages = (await response.json()) as { info?: { id?: string; role?: string; cost?: number } }[];
	const costs = new Map<string, number>();
	for (const { info } of messages) {
		if (info?.id && info.role === "assistant") {
			costs.set(info.id, info.cost ?? 0);
		}
	}
	return costs;
}


// Each chat keeps its own opencode session (like a Claude Code session), so
// follow-up messages carry the agent's context. The mapping lives on the
// sandbox filesystem and survives snapshots.
export async function getOrCreateSession(sandbox: DevSandbox, chatId: string) {


	const file = `${SESSIONS_DIR}/${chatId.replace(/[^a-zA-Z0-9-]/g, "")}`;


	const existing = await sh(sandbox, `cat ${file} 2>/dev/null`);
	if (existing.stdout) {
		const check = await opencodeFetch(sandbox, `/session/${existing.stdout}`);
		if (check.ok) {
			return existing.stdout;
		}
	}


	const created = await opencodeFetch(sandbox, "/session", { method: "POST", body: { title: `chat ${chatId}` } });
	if (!created.ok) {
		throw new Error(`opencode session create failed: ${created.status} ${await created.text()}`);
	}
	const session = (await created.json()) as { id: string };


	await sandbox.writeFiles([{ path: file, content: session.id }]);


	return session.id;


}



// Send one prompt to a session and wait for the agent to finish. The call
// gets a deadline of its own (AGENT_RUN_BUDGET_MS): without one, a run that
// never returns holds this request until the platform kills it, and then no
// cleanup runs. null: the deadline passed.
export async function sendPrompt(sandbox: DevSandbox, sessionId: string, text: string) {
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(), AGENT_RUN_BUDGET_MS);
	let response: Response | null = null;
	try {
		response = await opencodeFetch(sandbox, `/session/${sessionId}/message`, {
			method: "POST",
			body: {
				model: OPENCODE_MODEL,
				parts: [{ type: "text", text }],
			},
			signal: deadline.signal,
		});
	} catch (error) {
		if (!deadline.signal.aborted) {
			throw error;
		}
	} finally {
		clearTimeout(timer);
	}
	return response;
}


// What the agent said when it finished: its text, and the cost and tokens of
// its final message. Throws when opencode answered with an error.
export async function readAgentReply(sandbox: DevSandbox, response: Response) {
	if (!response.ok) {
		const body = await response.text();
		const cause = await opencodeErrorCause(sandbox, body);
		throw new Error(`opencode message failed: ${response.status} ${cause ?? body}`.slice(0, 2000));
	}


	const result = (await response.json()) as {
		parts?: { type: string; text?: string; content?: string }[];
		info?: { cost?: number; tokens?: { total?: number } };
	};


	const summary = (result.parts ?? [])
		.filter((part) => part.type === "text")
		.map((part) => part.text ?? part.content ?? "")
		.join("")
		.trim();


	return { summary, cost: result.info?.cost, tokens: result.info?.tokens?.total };
}


// What a session had cost before a run (null if it can't be read), so that
// once the run has ended, however it ended:
//   cost()     is the run's real cost: every assistant message added since.
//              Falls back to the given cost (the final message's own) if the
//              list can't be read.
//   slowest()  is the run's longest tool call (run-steps.ts), read from the
//              same list. null if it can't be told.
export async function trackRunCost(sandbox: DevSandbox, sessionId: string) {
	const costsBefore = await listSessionCosts(sandbox, sessionId).catch(() => null);
	return {
		cost: async (fallback?: number) => {
			const costsAfter = costsBefore ? await listSessionCosts(sandbox, sessionId).catch(() => null) : null;
			if (!costsBefore || !costsAfter) {
				return fallback;
			}
			let total = 0;
			for (const [id, messageCost] of costsAfter) {
				if (!costsBefore.has(id)) {
					total += messageCost;
				}
			}
			return total;
		},
		slowest: async (): Promise<RunStep | null> => {
			if (!costsBefore) {
				return null;
			}
			const response = await opencodeFetch(sandbox, `/session/${sessionId}/message`);
			return response.ok ? slowestStep(await response.json(), costsBefore) : null;
		},
	};
}
export type RunCostTracker = Awaited<ReturnType<typeof trackRunCost>>;
