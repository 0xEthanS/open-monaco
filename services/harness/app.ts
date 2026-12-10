// @/services/harness/app.ts
//
// The ONLY file in the dev environment that reaches into the app around it.
// Everything else in this folder imports from inside the folder, npm
// packages and node: built-ins, so the folder can be copied into another
// app. When you do, this is the file to edit:
//
//   store    where the harness keeps its records. It never reads them back
//            to make a decision, except the recorded copy (getSiteCheckpoint).
//            Point each function at your own database. The types below say
//            what each one is given and must return.
//   defer    runs a task after the response has gone out (Next's after()).
//
// Every caller treats a store call as optional: a failure is logged and the
// action goes on. So a store whose functions do nothing still works, minus
// the run history, the sandbox event log, and the recorded copy (a sandbox
// that ends without saving its files then starts again from the last
// publish).
import "server-only";

import { after } from "next/server";
import {
	abandonOpenAgentRuns,
	clearSiteCheckpoint,
	createAgentRun,
	finishAgentRun,
	getSiteCheckpoint,
	pruneSandboxEvents,
	recordSandboxEvent,
	saveSiteCheckpoint,
} from "@/lib/db/queries";
import type { RunStep } from "./run-steps";






////////////////////////////////// The store's shape
////////////////////////////////////////////////////////////////////


// One agent run: opened when it starts, closed with how it ended.
export type AgentRunOutcome = "running" | "busy" | "done" | "timeout" | "cancelled" | "failed" | "reverted" | "abandoned";


// The recorded copy of a site's unpublished work (see "The recorded copy"
// in steps/recorded-copy.ts): the image id of the last filesystem snapshot, or null after
// a Rebuild, when the next start from nothing is expected (expectFresh).
export type SiteCheckpointRow = {
	repoName: string;
	imageId: string | null;
	expectFresh: boolean;
	savedAt: Date;
};


export type HarnessStore = {


	// ---- Agent runs: a history of what the agent did, for whoever runs the app ----

	// Opens a run record and returns its id. "busy" attempts never ran, so
	// they are written already closed.
	createAgentRun(run: {
		repoName: string;
		chatId: string;
		userId?: string;
		outcome: "running" | "busy";
		detail?: string;
	}): Promise<string | null>;

	// Closes a run record with how it ended.
	finishAgentRun(run: {
		id: string;
		outcome: "done" | "timeout" | "cancelled" | "failed" | "reverted";
		detail?: string;
		costUsd?: number;
		changedFiles?: string[];
		slowestStep?: RunStep | null;
	}): Promise<void>;

	// Closes every run of a site still marked "running".
	abandonOpenAgentRuns(runs: {
		repoName: string;
		outcome: "abandoned" | "cancelled";
		detail: string;
	}): Promise<void>;


	// ---- The recorded copy: one row per site ----

	getSiteCheckpoint(repoName: string): Promise<SiteCheckpointRow | null>;

	// Replaces the site's row (expectFresh goes back to false).
	saveSiteCheckpoint(copy: { repoName: string; imageId: string }): Promise<void>;

	// After a Rebuild: imageId null, expectFresh true.
	clearSiteCheckpoint(repoName: string): Promise<void>;


	// ---- Sandbox events: what went wrong in or around a sandbox (sandbox-events.ts) ----

	// The same fingerprint on the same site is one record: bump its count.
	recordSandboxEvent(event: {
		repoName: string;
		fingerprint: string;
		kind: string;
		source: string;
		message: string;
	}): Promise<void>;

	// Remove events not seen for this many days.
	pruneSandboxEvents(days: number): Promise<void>;


};






////////////////////////////////// This app's store: the Drizzle queries in lib/db
////////////////////////////////////////////////////////////////////


export const store: HarnessStore = {
	createAgentRun,
	finishAgentRun,
	abandonOpenAgentRuns,
	getSiteCheckpoint,
	saveSiteCheckpoint,
	clearSiteCheckpoint,
	recordSandboxEvent,
	pruneSandboxEvents,
};






////////////////////////////////// Running work after the response
////////////////////////////////////////////////////////////////////


// Runs the task once the response has been sent, so no caller waits for it.
// Throws where there is no request around the call (a script, a timer): the
// callers catch that and decide whether to run it now or not at all.
export function defer(task: () => unknown) {
	after(task);
}
