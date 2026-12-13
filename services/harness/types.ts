// @/services/harness/types.ts

import type { RunLockActivity } from "./run-lock-owner";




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
	// "" when the project has no preview (HARNESS_PROJECT=files).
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


// An extra tool server for one agent run (runAgent's toolServers): an MCP
// server over HTTP that the app serves on itself.
//   name     what the agent knows it by; its tools are mcp__<name>__<tool>.
//            Lower-case letters, digits and "-".
//   path     its path on the app, under TOOL_SERVER_PATH_PREFIX (config.ts).
//            The harness puts it after the address the sandbox reaches the
//            app at (the provider's hostApp).
//   headers  sent with every request to it (its own credential). They go
//            into a file in the sandbox's home, never on a command line or
//            in a log.
export type ToolServer = {
	name: string;
	path: string;
	headers?: Record<string, string>;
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
// version loaded is the same as what is live. For a folder of files
// (HARNESS_PROJECT=files), going back to a saved version: `files` is how
// many files now differ from the last saved version.
export type LoadVersionResult = {
	loaded: true;
	files: number;
	// "12 Nov 2026", the version's date; "" when it could not be read.
	day: string;
};



// A saved version of a project that is a folder of files
// (HARNESS_PROJECT=files; listVersions, project-versions.ts). The first
// four are the site's version list's own (SiteVersion in
// services/ci-cd/lib/site-history.ts), so a caller can treat both alike:
//   sha      -> the commit's full id; what loadSiteVersion and the reads take
//   title    -> the first line of the version's message
//   date     -> ISO date it was saved
//   current  -> the version main is at now (the last one saved)
//   files    -> names of the files this version changed, at most
//               FILES_VERSION_FILES_SHOWN; moreFiles counts the rest
export type ProjectVersion = {
	sha: string;
	title: string;
	date: string;
	current: boolean;
	files: string[];
	moreFiles: number;
};


// A page of them, newest first. `next` is what to pass as `from` for the
// older ones, or null when there are none (the site's list has the same).
export type ProjectVersionsPage = {
	versions: ProjectVersion[];
	next: number | null;
};


// What a saved version holds (readVersionFiles): every file's path, at most
// FILES_VERSION_TREE_MAX of them (truncated says there were more).
export type ProjectVersionFiles = {
	sha: string;
	files: string[];
	truncated: boolean;
};


// One file's text as a saved version has it (readVersionFile).
export type ProjectVersionFile = {
	sha: string;
	path: string;
	text: string;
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
// an agent change, a publish (a folder of files: a save), a discard, an
// undo or redo, loading a version (going back to a saved one), a direct
// edit, a blog write or a stop (run-lock-owner.ts names them).
export type RunStatus = {
	busy: boolean;
	activity?: RunLockActivity;
	// How long it has been going.
	seconds?: number;
};



// What the coding agent has done so far in a run, as plain events a page can
// show while it waits (getRunProgress in flows/progress.ts). Never a tool's
// input body, a file's contents, a thinking block or anything key-shaped.
//   text         the agent's own words (trimmed, cut short)
//   tool         a tool call: Read/Edit/Write -> the file (relative to the
//                project), Bash -> the command, Skill -> the skill's name,
//                anything else -> the tool's name only
//   tool-result  whether that call worked; refused: the permission rules
//                said no (show it as "refused: Bash git push")
//   done         the run's result line: ok false when it ended in an error
// id: the tool call's id, the same on a call and its result, so a page can
// pair them across polls. sub: the call was made by a sub-agent the agent
// started (its own words are left out).
export type RunProgressEvent =
	| { kind: "text"; text: string }
	| { kind: "tool"; tool: string; target?: string; id?: string; sub?: true }
	| { kind: "tool-result"; tool?: string; target?: string; ok: boolean; refused?: true; id?: string; sub?: true }
	| { kind: "done"; ok: boolean };


// One poll's answer. Pass `next` back as `after` on the next poll.
//   available  false: there is nothing to follow (no running sandbox, no run
//              yet, or an agent whose progress can't be read); reason says why
//   running    the agent's process is working on this session right now
//   startedAt  when this session's latest run started (ms), if known
export type RunProgress = {
	available: boolean;
	reason?: string;
	running: boolean;
	sessionId?: string;
	events: RunProgressEvent[];
	next: number;
	startedAt?: number;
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
