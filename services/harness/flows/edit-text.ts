// @/services/harness/flows/edit-text.ts
//
// A direct edit to a site's text (alt text, or the words an element shows),
// with no agent.

import "server-only";

import { EDITABLE_PATHS, PROTECTED_PATHS, SERVER_CODE_PATHS } from "../config";
import { DEV_ENV_STOPPED_MESSAGE } from "../constants";
import { TEXT_EDIT_HELPER } from "../helpers/text-edit";
import { restoreProtectedPaths } from "../steps/git";
import { alignHistory, historySafe, recordHistoryStep } from "../steps/history";
import { runHelper } from "../steps/run-helper";
import { acquireRunLock, releaseRunLock } from "../steps/run-lock";
import { getRunningSandbox } from "../steps/sandbox";
import type { TextEditResult } from "../types";






// ============================================
// Direct text edits (no agent)
// ============================================
// Change an image's alt text ("alt") or the words an element shows ("text")
// from the card that follows a selection in the preview. The injected
// helper (helpers/text-edit.ts) finds where the current text is written and
// replaces it, but only when exactly one place can be meant; otherwise it
// changes nothing and says why, and the chat page offers the agent instead.
//
// No agent runs, so it takes seconds and costs no credits. It holds the run
// lock, becomes a step on the undo timeline and shows up under Changes like
// any other edit. It never wakes a stopped sandbox.
export async function editSiteText(
	{
		repoName,
		kind,
		current,
		next,
		file,
		line,
	}: {
		repoName: string;
		kind: "alt" | "text";
		// The text the page shows now, and the text wanted.
		current: string;
		next: string;
		// Where the selected element comes from (react-grab's answer): a hint.
		file?: string;
		line?: number;
	}
): Promise<TextEditResult> {


	const running = await getRunningSandbox(repoName);
	if (!running) {
		throw new Error(DEV_ENV_STOPPED_MESSAGE);
	}
	const { sandbox } = running;


	if (!(await acquireRunLock(sandbox, "edit"))) {
		return { ok: false, reason: "busy", error: "Something else is changing this site right now. Wait for it to finish, then try again." };
	}


	try {


		await historySafe(() => alignHistory(sandbox));


		const result = await runHelper<{ file: string; line: number }>(sandbox, TEXT_EDIT_HELPER, kind, {
			current,
			next,
			file,
			line,
			editable: EDITABLE_PATHS,
			serverCode: SERVER_CODE_PATHS,
			protected: PROTECTED_PATHS,
		});
		if (!result.ok) {
			const reason = (result as { reason?: string }).reason;
			//console.log("---------- Dev Env Text Edit Declined: ", repoName, reason, result.error);
			return {
				ok: false,
				reason: reason === "not-found" || reason === "ambiguous" || reason === "special" || reason === "unchanged" ? reason : "invalid",
				error: result.error,
			};
		}


		// Backstop: the helper only writes inside the editable part of the
		// site, and this puts back anything that is not.
		await restoreProtectedPaths(sandbox);


		await historySafe(() => recordHistoryStep(sandbox, { label: `${kind === "alt" ? "Alt text" : "Text"}: ${next}`, kind: "change" }));
		console.log("---------- Dev Env Text Edit (kind, file, line): ", repoName, kind, result.file, result.line);


		return { ok: true, file: result.file, line: result.line };


	} finally {


		await releaseRunLock(sandbox);


	}


}
