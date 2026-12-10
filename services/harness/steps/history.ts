// @/services/harness/steps/history.ts
//
// Undo and redo, bound to a sandbox. The timeline itself is ../history.ts.

import "server-only";

import { APP_DIR, TOOLS_DIR } from "../config";
import { SESSIONS_DIR } from "../constants";
import * as timeline from "../history";
import type { HistoryFile, HistoryShell } from "../history";
import type { DevSandbox } from "../providers/types";
import { noteEvent } from "./sandbox";
import { sh } from "./shell";






// ---- History: undo and redo ----
// The timeline itself is in ./history.ts, which knows nothing about the
// sandbox (so it can be tested against a plain git repository). These bind
// it to one: where the working copy is and how to run a command there.
export function historyShell(sandbox: DevSandbox): HistoryShell {
	return {
		appDir: APP_DIR,
		toolsDir: TOOLS_DIR,
		run: (script) => sh(sandbox, script),
		writeFile: (path, content) => sandbox.writeFiles([{ path, content }]),
	};
}


export const readHistory = (sandbox: DevSandbox, options: { snapshot: boolean }) => timeline.readHistory(historyShell(sandbox), options);
export const alignHistory = (sandbox: DevSandbox) => timeline.alignHistory(historyShell(sandbox));
export const recordHistoryStep = (sandbox: DevSandbox, step: Parameters<typeof timeline.recordHistoryStep>[1]) => timeline.recordHistoryStep(historyShell(sandbox), step);
export const resetHistory = (sandbox: DevSandbox) => timeline.resetHistory(historyShell(sandbox));
export const { emptyHistory, historyView } = timeline;


export async function historySafe<T>(work: () => Promise<T>): Promise<T | null> {
	try {
		return await work();
	} catch (error) {
		console.log("---------- Dev Env History Error: ", error);
		noteEvent(null, "harness", "Undo history error", error);
		return null;
	}
}


// What an agent session has to be told before its next run: the undos,
// redos and discards since its last one. Its memory of the files is out of
// date after any of them. A session's first run is told nothing.
export async function historyNote(sandbox: DevSandbox, chatId: string, history: HistoryFile) {
	const file = `${SESSIONS_DIR}/${chatId.replace(/[^a-zA-Z0-9-]/g, "")}.history-seen`;
	const seen = await sh(sandbox, `mkdir -p ${SESSIONS_DIR}; SEEN=$(cat ${file} 2>/dev/null); echo ${history.seq} > ${file}; echo "$SEEN"`);
	if (!/^\d+$/.test(seen.stdout)) {
		return null;
	}
	return timeline.historyNoteText(history, Number(seen.stdout));
}



// A run that stands becomes a step the user can undo (nothing is recorded if
// it changed no file). Returns whether the run changed any file: false only
// when the timeline says so outright (the agent declined, or had nothing to
// do); true when it can't be told.
export async function recordRunStep(sandbox: DevSandbox, history: { label: string; ref?: string } | undefined, chatId: string) {
	const recorded = await historySafe(() => recordHistoryStep(sandbox, {
		label: history?.label || "Change",
		kind: "change",
		ref: history?.ref,
		chatId,
	}));
	// The assistant may have added or removed an image.
	return recorded !== false;
}
