// @/services/harness/history.ts
//
// History: undo and redo for a site's working copy.
//
// The timeline of a site's working copy: an ordered list of steps, each one
// the working copy as it was after a change, plus a pointer to the step the
// preview is showing. Undo restores the step before the pointer, redo the
// one after. A new change made after an undo drops the steps after the
// pointer, as in a word processor.
//
// A step is a git tree object (the same kind the checkpoint and the run
// guard use: everything git can see, built through a temporary index), so
// recording one commits nothing and pushes nothing. Each step's tree is
// pinned by a ref under HISTORY_REFS so git never cleans it up. The list
// itself is a JSON file in the tools folder, outside the working copy.
//
// Every writer holds the run lock (steps/run-lock.ts). Recording must never fail
// the operation it follows: the flows call these through historySafe
// (steps/history.ts).
//
// Nothing here knows about the sandbox: everything goes through a
// HistoryShell, so tests/unit/history.test.ts runs the same code against a
// git repository in a temporary folder.

import type { HistoryView } from "./types";






// Where the working copy and the tools folder are, and how to reach them.
export type HistoryShell = {
	appDir: string;
	toolsDir: string;
	// Runs a bash script. stdout as the sandbox returns it.
	run: (script: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
	writeFile: (path: string, content: string) => Promise<void>;
};


export type HistoryStep = {
	id: string;
	tree: string;
	// What the user sees: "Undo: <label>".
	label: string;
	kind: "start" | "change" | "blog" | "discard" | "other";
	// The chat tool call that made the change, so the chat can mark it undone.
	ref?: string;
	chatId?: string;
	at: number;
};


export type HistoryFile = {
	version: 1;
	steps: HistoryStep[];
	// Index of the step the working copy is at; -1 when there are no steps.
	pointer: number;
	// Refs of changes that were undone and then dropped by a newer change:
	// they can no longer be redone, and the chat keeps showing them as undone.
	dropped: string[];
	// What happened to the files outside an agent's own run (undo, redo,
	// discard), so the agent can be told on its next run (see historyNoteText).
	seq: number;
	log: { seq: number; text: string }[];
};


export const HISTORY_REFS = "refs/harness/history";
export const HISTORY_MAX_STEPS = 50;
export const HISTORY_MAX_DROPPED = 200;
export const HISTORY_MAX_LOG = 20;
export const HISTORY_LABEL_CHARS = 80;


export function historyFilePath(shell: HistoryShell) {
	return `${shell.toolsDir}/history.json`;
}






// ============================================
// The list itself (no files, no git)
// ============================================
export function emptyHistory(): HistoryFile {
	return { version: 1, steps: [], pointer: -1, dropped: [], seq: 0, log: [] };
}


export function parseHistory(text: string): HistoryFile {
	try {
		const parsed = JSON.parse(text) as HistoryFile;
		if (parsed?.version !== 1 || !Array.isArray(parsed.steps)) {
			return emptyHistory();
		}
		const steps = parsed.steps.filter((step) => /^[0-9a-f]{40,64}$/.test(step?.tree ?? "") && /^[a-z0-9]+$/.test(step?.id ?? ""));
		const pointer = Number.isInteger(parsed.pointer) ? Math.min(Math.max(parsed.pointer, -1), steps.length - 1) : steps.length - 1;
		return {
			version: 1,
			steps,
			pointer: steps.length > 0 ? Math.max(pointer, 0) : -1,
			dropped: Array.isArray(parsed.dropped) ? parsed.dropped.filter((ref) => typeof ref === "string") : [],
			seq: Number(parsed.seq) || 0,
			log: Array.isArray(parsed.log) ? parsed.log : [],
		};
	} catch {
		return emptyHistory();
	}
}


export function historyLabel(text: string) {
	const clean = text.replace(/\s+/g, " ").trim();
	return clean.length > HISTORY_LABEL_CHARS ? `${clean.slice(0, HISTORY_LABEL_CHARS - 1).trimEnd()}…` : clean;
}


// The steps after the pointer can no longer be redone.
export function dropRedoSteps(history: HistoryFile) {
	for (const step of history.steps.slice(history.pointer + 1)) {
		if (step.ref) {
			history.dropped.push(step.ref);
		}
	}
	history.steps = history.steps.slice(0, history.pointer + 1);
}


export function pushHistoryStep(history: HistoryFile, step: Omit<HistoryStep, "id" | "at">) {
	dropRedoSteps(history);
	history.steps.push({ ...step, label: historyLabel(step.label), id: crypto.randomUUID().replace(/-/g, "").slice(0, 16), at: Date.now() });
	history.pointer = history.steps.length - 1;
}


// Keeps the lists within their limits. Oldest steps fall off the front.
export function trimHistory(history: HistoryFile) {
	const extra = history.steps.length - HISTORY_MAX_STEPS;
	if (extra > 0) {
		history.steps = history.steps.slice(extra);
		history.pointer = Math.max(history.pointer - extra, 0);
	}
	history.dropped = history.dropped.slice(-HISTORY_MAX_DROPPED);
	history.log = history.log.slice(-HISTORY_MAX_LOG);
}


export function historyView(history: HistoryFile, headTree: string | null): HistoryView {
	const current = history.steps[history.pointer];
	const next = history.steps[history.pointer + 1];
	return {
		canUndo: history.pointer > 0,
		canRedo: Boolean(next),
		undoLabel: history.pointer > 0 ? current?.label : undefined,
		redoLabel: next?.label,
		undoneRefs: [
			...history.dropped,
			...history.steps.slice(history.pointer + 1).flatMap((step) => (step.ref ? [step.ref] : [])),
		],
		steps: history.steps.map((step, index) => ({
			id: step.id,
			label: step.label,
			kind: step.kind,
			at: step.at,
			current: index === history.pointer,
			published: step.tree === headTree,
		})),
	};
}


// What an agent session has to be told before its next run: the undos,
// redos and discards since the last one it saw (`seen`, a history.seq).
// null when there is nothing to tell.
export function historyNoteText(history: HistoryFile, seen: number) {
	const events = history.log.filter((entry) => entry.seq > seen);
	if (events.length === 0) {
		return null;
	}
	return [
		"<history>",
		"Since your last change in this conversation, the site's files were changed without you:",
		...events.map((entry) => `- ${entry.text}`),
		"The files are now as those steps left them. Do not assume your earlier edits are still there: read a file again before you edit it.",
		"</history>",
	].join("\n");
}






// ============================================
// Reading and writing (files and git)
// ============================================
// The timeline, the working copy as a tree (only with `snapshot`: it costs a
// `git add` into a temporary index) and what HEAD has.
//
// The temporary index is a copy of git's own made with `cp -p`, which keeps
// the index file's timestamp. Git trusts a file whose size and timestamp
// match what the index recorded, and catches an edit made in the same
// second it last looked only by comparing with the index file's own
// timestamp. A plain `cp` stamps the copy "now", so a same-size edit made in
// that second was missed once the copy landed a second later: no step, as
// if nothing had changed (tests/unit/history.test.ts, "same-size edit").
export async function readHistory(shell: HistoryShell, { snapshot }: { snapshot: boolean }) {
	const file = historyFilePath(shell);
	const index = `${file}.index`;
	const result = await shell.run([
		`cd ${shell.appDir}`,
		snapshot
			? `cp -p .git/index ${index} 2>/dev/null; GIT_INDEX_FILE=${index} git add -A >/dev/null 2>&1 && echo "TREE $(GIT_INDEX_FILE=${index} git write-tree)"; rm -f ${index} ${index}.lock`
			: "true",
		`echo "HEAD $(git rev-parse 'HEAD^{tree}' 2>/dev/null)"`,
		`echo FILE`,
		`cat ${file} 2>/dev/null`,
	].join("\n"));

	const [before, ...rest] = result.stdout.trimEnd().split("\nFILE");
	const tree = /^TREE ([0-9a-f]{40,64})$/m.exec(before)?.[1] ?? null;
	const headTree = /^HEAD ([0-9a-f]{40,64})$/m.exec(before)?.[1] ?? null;
	if (snapshot && !tree) {
		throw new Error(`Could not read the working copy: ${result.stderr || result.stdout}`.slice(0, 1000));
	}
	return { history: parseHistory(rest.join("\nFILE").trim() || "{}"), tree, headTree };
}


// Saves the timeline and makes the pinned refs match it: one ref per step,
// and none for steps that are gone.
export async function writeHistory(shell: HistoryShell, history: HistoryFile) {

	trimHistory(history);

	await shell.writeFile(historyFilePath(shell), JSON.stringify(history));

	// `basename`, not the shell's "$" + "{REF##*/}": written as two strings
	// joined with +, the production build folded them into one template
	// string, where "$" + "{" starts an expression, and the build failed.
	const keep = history.steps.map((step) => step.id).join(" ");
	const pinned = await shell.run([
		`cd ${shell.appDir}`,
		...history.steps.map((step) => `git update-ref ${HISTORY_REFS}/${step.id} ${step.tree}`),
		`git for-each-ref --format='%(refname)' ${HISTORY_REFS} | while read REF; do case " ${keep} " in *" $(basename "$REF") "*) ;; *) git update-ref -d "$REF" ;; esac; done`,
	].join("\n"));
	if (pinned.exitCode !== 0) {
		console.log("---------- Dev Env History Pin Error: ", pinned.stderr || pinned.stdout);
	}

}


// Makes the timeline's current step match the working copy, before
// something is about to change it. An empty timeline gets its starting
// point. Files that changed outside the timeline (a publish that put
// protected files back, an automatic fix) become a step of their own, so
// an undo never throws them away unseen.
export async function alignHistory(shell: HistoryShell) {
	const { history, tree, headTree } = await readHistory(shell, { snapshot: true });
	const current = history.steps[history.pointer];
	if (!current) {
		pushHistoryStep(history, { tree: tree as string, label: "Start", kind: "start" });
		await writeHistory(shell, history);
	} else if (current.tree !== tree) {
		pushHistoryStep(history, { tree: tree as string, label: "Other changes", kind: "other" });
		await writeHistory(shell, history);
	}
	return { history, headTree };
}


// Records what just happened as a step, if it changed any file. Call
// alignHistory before the operation and this after it. Answers whether a
// step was recorded: false means the operation left every file as it was.
export async function recordHistoryStep(shell: HistoryShell, step: Omit<HistoryStep, "id" | "at" | "tree">): Promise<boolean> {
	const { history, tree } = await readHistory(shell, { snapshot: true });
	if (history.steps[history.pointer]?.tree === tree) {
		return false;
	}
	pushHistoryStep(history, { ...step, tree: tree as string });
	if (step.kind === "discard") {
		history.seq += 1;
		history.log.push({ seq: history.seq, text: "The user discarded all unpublished changes." });
	}
	await writeHistory(shell, history);
	//console.log("---------- Dev Env History Step: ", step.kind, step.label);
	return true;
}


// main moved under the working copy from outside the app. The recorded
// steps are whole-site snapshots from before that, so restoring one would
// quietly take main's update out again. The timeline starts over.
export async function resetHistory(shell: HistoryShell) {
	const { history } = await readHistory(shell, { snapshot: false });
	if (history.steps.length === 0) {
		return;
	}
	dropRedoSteps(history);
	history.steps = [];
	history.pointer = -1;
	await writeHistory(shell, history);
	console.log("---------- Dev Env History Reset (main changed) ----------");
}


// One step back or forward. `restore` puts the working copy back to a
// recorded tree and returns the files it touched, or null if it could not
// (flows/history.ts passes the run guard's "undo"). The caller holds the run lock.
// `moved` is the step that was undone or redone; null when there was
// nowhere to go.
export async function stepTimeline(
	shell: HistoryShell,
	direction: "undo" | "redo",
	restore: (tree: string) => Promise<string[] | null>
) {


	// First, so files changed outside the timeline are kept as a step.
	const { history, headTree } = await alignHistory(shell);


	const from = history.steps[history.pointer];
	const target = history.steps[history.pointer + (direction === "undo" ? -1 : 1)];
	if (!from || !target) {
		return { history, headTree, moved: null, restored: [] as string[] };
	}


	const restored = await restore(target.tree);
	if (!restored) {
		throw new Error(`Could not ${direction} that change. Nothing was changed.`);
	}
	// The restore leaves the index alone. A file the undone change added
	// may still be listed there (getChanges marks new files intent-to-add),
	// and Changes would go on showing it.
	await shell.run(`cd ${shell.appDir} && git reset -q`);


	const moved = direction === "undo" ? from : target;
	history.pointer += direction === "undo" ? -1 : 1;
	history.seq += 1;
	history.log.push({
		seq: history.seq,
		text: moved.kind === "discard"
			? (direction === "undo" ? "The user undid a discard, so the unpublished changes it removed are back." : "The user discarded all unpublished changes.")
			: `The user ${direction === "undo" ? "undid" : "redid"} this change: "${moved.label}".`,
	});
	await writeHistory(shell, history);


	return { history, headTree, moved, restored };


}
