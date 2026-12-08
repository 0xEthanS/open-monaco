// @/services/dev-environment/report-sandbox-event.ts
//
// Saving a sandbox event (see sandbox-events.ts for what one is). Called
// from the places in index.ts that log a failure and carry on.
//
// It must never fail or hold up what it is reporting on: the write happens
// after the response has gone out where there is a request to run after,
// in the background where there is not (a script), and any error from it is
// swallowed. That includes a database that does not have the table yet (a
// laptop pointed at production ahead of the deploy that adds it).
import "server-only";

import { createHash } from "node:crypto";
import { after } from "next/server";

import { pruneSandboxEvents, recordSandboxEvent } from "@/lib/db/queries";
import { eventMessage, eventSignature, SANDBOX_EVENT_KEEP_DAYS, type SandboxEventKind } from "@/services/dev-environment/sandbox-events";






// Old events are cleared out by the writes themselves, now and then.
const PRUNE_ONE_IN = 25;


async function save(repoName: string, kind: SandboxEventKind, source: string, message: string) {
	try {
		const fingerprint = createHash("sha256").update(eventSignature({ kind, source, message })).digest("hex");
		await recordSandboxEvent({ repoName, fingerprint, kind, source, message });
		if (Math.floor(Math.random() * PRUNE_ONE_IN) === 0) {
			await pruneSandboxEvents(SANDBOX_EVENT_KEEP_DAYS);
		}
	} catch {
		// Not recorded. The line is still in the server's log.
	}
}


export function reportSandboxEvent(repoName: string, kind: SandboxEventKind, source: string, detail?: unknown) {
	const message = eventMessage(detail);
	try {
		after(() => save(repoName, kind, source, message));
	} catch {
		// No request around this call.
		void save(repoName, kind, source, message);
	}
}
