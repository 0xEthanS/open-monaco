// @/services/dev-environment/types.ts




export type SyncResult = {
	status: "up-to-date" | "updated" | "conflict" | "diverged" | "error";
	files?: string[];
	message?: string;
};


// The site's sandbox could not be started from the files it was left with.
//   "checkpoint": it was started from an earlier copy, recorded at `savedAt`;
//                 changes made after that are missing.
//   "lost":       it was started from the published site; everything that
//                 was unpublished is gone.
export type DevEnvironmentStartNote = {
	kind: "checkpoint" | "lost";
	savedAt: string | null;
};


export type DevEnvironmentInfo = {
	sandboxName: string;
	previewUrl: string;
	changedFiles: string[];
	sync: SyncResult;
	// Only when the site did not come back as it was left.
	startNote?: DevEnvironmentStartNote;
};


export type DevEnvironmentChanges = {
	files: string[];
	diff: string;
};


export type PublishResult = {
	published: boolean;
	sha?: string;
	files?: string[];
	message: string;
};


// status:
//   done      -> the agent finished; its edits are in the working copy.
//   busy      -> another run holds the working copy; nothing was done.
//   timeout   -> the run went over AGENT_RUN_BUDGET_MS and was stopped.
//   cancelled -> the user stopped it (Stop & restore).
//   reverted  -> the agent finished, but its change broke the site (the run
//                guard: type-check, lint or a page got worse), so the run
//                was undone. `reasons` says what broke.
// After timeout, cancelled and reverted the working copy is back to how it
// was before the run.
export type AgentRunResult = {
	status: "done" | "busy" | "timeout" | "cancelled" | "reverted";
	reasons?: string[];
	summary: string;
	// Every file with unpublished changes after the run, from this run or
	// earlier ones.
	changedFiles: string[];
	// Whether this run itself changed any file. False when the agent
	// declined or had nothing to do; unset when it could not be told.
	changed?: boolean;
	// Changes the agent made under a protected path, which were put back.
	revertedFiles?: string[];
	// What the image rules did or found after the run, in plain words (an
	// image file removed, a storage address rewritten, an image that would
	// not show). Empty when there was nothing to say.
	cost?: number;
	tokens?: number;
};


// One of the site's menus, as content/menus.json keeps it: the page tree
// nests pages the way the main one does.
export type SiteMenuItem = {
	label: string;
	// A site path ("/services/"), an anchor or an outside address; null for
	// an item that only opens a submenu.
	href: string | null;
	children: SiteMenuItem[];
};



// An item's place in the site's menu: its position, index by index from the
// top of the menu at `location`, and its label (checked before writing).
export type MenuPlace = {
	location: string;
	trail: number[];
	label: string;
};



// Loading an earlier published version into the editor (loadSiteVersion).
// `files` is how many files now differ from the live site: 0 means the
// version loaded is the same as what is live.
export type LoadVersionResult = {
	loaded: true;
	files: number;
	// "12 Nov 2026", the version's date; "" when it could not be read.
	day: string;
};



// The site's sitemap, read-only (the "Sitemap" dialog):
//   pages    -> every address in it, in the sitemap's own order
//   address  -> where the sitemap is on the live site
// Why it could not be read:
//   none     -> the site has no sitemap at /sitemap.xml
//   invalid  -> the site could not be reached
export type SitemapPage = { loc: string; path: string; lastModified: string };



// A helper either did its job or says why not. `field` names the form field
// at fault when there is one.
export type BlogResult<T> =
	| ({ ok: true } & T)
	| { ok: false; error: string; field?: string | null; busy?: boolean };



// Whether something holds a site's working copy right now, and what:
// an agent change, a publish, a discard, a blog write or a stop.
export type RunStatus = {
	busy: boolean;
	activity?: "change" | "publish" | "discard" | "history" | "edit" | "blog" | "stop";
	// How long it has been going.
	seconds?: number;
};



// The undo / redo timeline of a site's working copy, as the chat page sees it.
export type HistoryView = {
	canUndo: boolean;
	canRedo: boolean;
	// What an undo or redo would act on, in the user's words.
	undoLabel?: string;
	redoLabel?: string;
	// Chat tool calls whose change is currently undone.
	undoneRefs: string[];
	steps: {
		id: string;
		label: string;
		kind: "start" | "change" | "blog" | "discard" | "other";
		at: number;
		// The step the preview is showing.
		current: boolean;
		// The step that matches the live site.
		published: boolean;
	}[];
};



// A direct text edit (an image's alt text from the SEO card): done, or why
// not. Nothing is changed unless ok.
//   not-found -> the current text is not written in the site's editable files
//                (it comes from a CMS, or is built from pieces)
//   ambiguous -> it is written in more than one place
//   special   -> the new text cannot be written safely where the text lives
//   unchanged -> the text is already that
//   busy      -> something else holds the working copy
//   invalid   -> the request itself is not usable
// For not-found, ambiguous and special the chat page offers the agent.
export type TextEditResult =
	| { ok: true; file: string; line: number }
	| { ok: false; reason: "not-found" | "ambiguous" | "special" | "unchanged" | "busy" | "invalid"; error: string };
