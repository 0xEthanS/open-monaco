// @/services/renderer/start-note.ts
//
// What the editor tells the owner when a site's sandbox could not be started
// from the files it was left with (DevEnvironmentStartNote, set by
// getDevSandbox in services/dev-environment/index.ts). Words only, so they
// can be tested (tests/unit/modal-lifecycle.test.ts).

import type { DevEnvironmentStartNote } from "@/services/dev-environment/types";




export function startNoteMessage(note: DevEnvironmentStartNote | null | undefined, locale?: string): string | null {


	if (!note) {
		return null;
	}


	if (note.kind === "lost") {
		return "This site's editor could not be brought back as it was left, so it was started again from the published site. Changes that had not been published are gone.";
	}


	if (note.kind === "checkpoint") {
		const saved = note.savedAt ? new Date(note.savedAt) : null;
		const when = saved && !Number.isNaN(saved.getTime())
			? ` from ${saved.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}`
			: "";
		return `This site's editor was brought back from an earlier saved copy${when}. Unpublished changes made after that may be missing.`;
	}


	return null;


}
