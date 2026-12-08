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
	mediaNotes?: string[];
	cost?: number;
	tokens?: number;
};


// One problem React Doctor found. `fingerprint` is React Doctor's own stable
// id for the finding, so the same problem can be followed from scan to scan.
export type DoctorFinding = {
	fingerprint: string;
	// "<plugin>/<rule>", e.g. "react-doctor/use-lazy-motion".
	rule: string;
	severity: string;
	category: string;
	title: string;
	message: string;
	help: string;
	filePath: string;
	line: number | null;
};


export type DoctorScanResult = {
	version: string;
	// The commit the working copy was on (unpublished edits are scanned too).
	sourceRevision: string | null;
	// false when React Doctor skipped part of the scan; `skipped` says why.
	complete: boolean;
	skipped: string | null;
	scannedFileCount: number;
	analyzedFileCount: number;
	errorCount: number;
	warningCount: number;
	findings: DoctorFinding[];
};


// The outcome of asking the agent to fix one React Doctor finding.
//   fixed    -> the edit passed every check and is left in the working copy
//               as an unpublished change, to be reviewed and published.
//   rejected -> a check failed (see `reasons`) and the edit was undone.
//   busy     -> another agent run holds the working copy; nothing was done.
export type DoctorFixResult = {
	status: "fixed" | "rejected" | "busy";
	finding: DoctorFinding;
	reasons: string[];
	changedFiles: string[];
	// What the agent said it did.
	summary: string;
	cost?: number;
	// The scan after the edit (only when fixed), ready to be saved.
	scanAfter?: DoctorScanResult;
};


// What a site's blog offers the post form: where posts can be filed and who
// can be credited. Read from the site by the injected blog helper.
export type BlogInfo = {
	siteName: string | null;
	origin: string;
	urlPattern: string;
	categories: { slug: string; name: string }[];
	tags: { slug: string; name: string }[];
	authors: { slug: string; name: string }[];
	defaultAuthor: string;
	postCount: number;
	recent: { title: string; path: string; date: string }[];
};


export type BlogPostInput = {
	title: string;
	slug?: string;
	html: string;
	excerpt?: string;
	categories: string[];
	tags: string[];
	author?: string;
	date?: string;
	featuredImage?: { src: string; alt: string; width?: number; height?: number } | null;
	seoTitle?: string;
	seoDescription?: string;
};


// One page's title tag and meta description, as the editor's "SEO" dialog
// shows them. Read from the site by the injected page-seo helper.
export type PageSeoInfo = {
	// The page's address as the site's route table spells it.
	path: string;
	// "entry" (a page or post) or "listing" (an archive page).
	kind: string;
	title: string;
	description: string;
	// Whether search engines are asked not to list the page ("noindex"). A
	// hidden page is also left out of the site's sitemap.
	hidden: boolean;
	// After a save: the copies that were kept in step (og:title, ...).
	also?: string[];
};


// One row of the site-wide SEO page: a page's address, what kind of page it
// is, and its title tag and meta description.
// One of the site's own pages (not a post or an archive), for the page tree
// on the site's dashboard.
export type SitePage = {
	path: string;
	title: string;
	// Since the last publish: a page that did not exist ("added"), or whose
	// content file changed ("modified"). Absent when unchanged. Only the
	// page's own content file counts: a change to a shared component shows
	// in `unpublished` (listSitePages), not on a page.
	change?: "added" | "modified";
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

export type SiteMenu = {
	// Where the migrator found it: "<region>:<menu id>", e.g. "nav:menu-top-nav".
	location: string;
	items: SiteMenuItem[];
};


// Where a new page goes in the site's menu (see the "add" command in
// helpers/page-seo.ts): under the item at `trail` (its position, index by
// index from the top of the menu at `location`), or right after it. `label`
// is that item's label, so a menu that changed meanwhile is not written to.
export type NewPageMenuPlace = {
	location: string;
	trail: number[];
	label: string;
	mode: "inside" | "after";
};


export type AddPageResult =
	| { ok: true; path: string; title: string; inMenu: boolean }
	| { ok: false; reason: "invalid" | "not-found" | "unchanged" | "special" | "busy"; error: string };


// An item's place in the site's menu: its position, index by index from the
// top of the menu at `location`, and its label (checked before writing).
export type MenuPlace = {
	location: string;
	trail: number[];
	label: string;
};


// Dragging a page in the page tree: from its place in the menu (null: not in
// the menu yet) to a place next to or under another item (null: out of the
// menu). Only the menu changes; the page's address does not.
export type MovePageInput = {
	from: MenuPlace | null;
	path: string;
	to: (MenuPlace & { mode: "inside" | "before" | "after" }) | null;
};


export type MovePageResult =
	| { ok: true; path: string; label: string; inMenu: boolean }
	| { ok: false; reason: "invalid" | "not-found" | "unchanged" | "special" | "busy"; error: string };


// Loading an earlier published version into the editor (loadSiteVersion).
// `files` is how many files now differ from the live site: 0 means the
// version loaded is the same as what is live.
export type LoadVersionResult = {
	loaded: true;
	files: number;
	// "12 Nov 2026", the version's date; "" when it could not be read.
	day: string;
};


export type RemovePageResult =
	| { ok: true; path: string }
	| { ok: false; reason: "not-found" | "published" | "special" | "busy" | "invalid"; error: string };


export type SiteSeoPage = {
	path: string;
	// "entry" (a page or post) or "listing" (an archive page).
	kind: string;
	// The site's own name for it: "page", "post", "category", "author", ...
	type: string;
	title: string;
	description: string;
	// Whether search engines are asked not to list it (and so whether it is
	// left out of the sitemap).
	hidden: boolean;
	// Whether the owner has changed any of these since the migration.
	edited: boolean;
};


// A site's robots.txt, as the "robots.txt" dialog shows it. Read from the
// site by the injected robots-txt helper.
export type RobotsTxtInfo = {
	// The rules, without the "Sitemap:" line: the site writes that itself.
	text: string;
	// The line the site adds ("Sitemap: https://example.com/sitemap.xml"), to show under the box.
	sitemapLine: string;
	// Whether the owner has changed it since the migration (so there is an original to restore).
	edited: boolean;
	// Whether the rules tell every crawler to stay out of the whole site.
	blocksAll: boolean;
	// After a save: how many "Sitemap:" lines were taken out of what was typed.
	removedSitemapLines?: number;
};


// Why a robots.txt could not be read or changed:
//   special    -> the site keeps no robots.txt text the Harness can edit
//   unchanged  -> the new text is the old one
//   blocks-all -> the text shuts every crawler out, and that was not confirmed
//   busy       -> something else holds the site right now
//   invalid    -> the text is not a robots.txt, or the request is not usable
export type RobotsTxtResult =
	| ({ ok: true } & RobotsTxtInfo)
	| { ok: false; reason: "special" | "unchanged" | "blocks-all" | "busy" | "invalid"; error: string };


// The site's sitemap, read-only (the "Sitemap" dialog):
//   pages    -> every address in it, in the sitemap's own order
//   address  -> where the sitemap is on the live site
// Why it could not be read:
//   none     -> the site has no sitemap at /sitemap.xml
//   invalid  -> the site could not be reached
export type SitemapPage = { loc: string; path: string; lastModified: string };

export type SitemapResult =
	| { ok: true; address: string; pages: SitemapPage[] }
	| { ok: false; reason: "none" | "invalid"; error: string };


// Why a page's title and description could not be read or changed:
//   not-found -> the address is not one of the site's content pages
//   special   -> the page keeps no title and description in its content
//   unchanged -> the new values are the old ones
//   busy      -> something else holds the site right now
//   invalid   -> the request itself is not usable
export type PageSeoResult =
	| ({ ok: true } & PageSeoInfo)
	| { ok: false; reason: "not-found" | "special" | "unchanged" | "busy" | "invalid"; error: string };


// The Google tags a site loads, as its "Google tag" dialog shows them. Read
// from the site by the injected tracking helper.
export type TrackingInfo = {
	// Google Analytics (G-), Google Ads (AW-), Floodlight (DC-), Google tag (GT-).
	googleTags: string[];
	// Google Tag Manager containers (GTM-).
	tagManagers: string[];
	// Google Search Console verification codes: the content of the
	// google-site-verification meta tag, which the site writes itself.
	siteVerification: string[];
};


// A helper either did its job or says why not. `field` names the form field
// at fault when there is one.
export type BlogResult<T> =
	| ({ ok: true } & T)
	| { ok: false; error: string; field?: string | null; busy?: boolean };


// One photo in a site's library (the media helper's "list"), and a page of
// them, for the "Photos" page on a site's dashboard.
export type SiteMediaItem = {
	id: number;
	// The image's address on the site, and a small version of it for the
	// grid (the same address when the site has no smaller one).
	path: string;
	thumb: string;
	alt: string;
	title: string;
	width: number | null;
	height: number | null;
	bytes: number | null;
	mime: string;
	// The record is there but the file is not in the site's public folder.
	missing: boolean;
	// Added since the last publish (an upload that is not live yet).
	change?: "added";
};


// A photo to add to a site (uploadSiteMedia): the image, already sized down
// in the browser, and a small version of it for the grid.
export type SiteMediaUpload = {
	name: string;
	mime: "image/jpeg" | "image/png" | "image/webp";
	alt: string;
	title?: string;
	width: number;
	height: number;
	content: Uint8Array;
	thumb: { width: number; height: number; content: Uint8Array } | null;
};


// `previewUrl` is the sandbox preview's address (the photo is at previewUrl +
// path while the preview runs). `mediaUrl` is the photo's own lasting address
// in the media bucket, for a site that keeps its media there; null otherwise.
export type SiteMediaUploadResult = BlogResult<{ id: number; path: string; previewUrl?: string | null; mediaUrl?: string | null }>;


// An album: the site owner's own grouping of photos (a photo can be in
// several). `photos` are addresses, in the order they were added.
export type SiteMediaAlbum = {
	id: string;
	name: string;
	photos: string[];
};


// A change to a site's albums (the media helper's "album").
export type SiteMediaAlbumChange =
	| { action: "create"; name: string }
	| { action: "rename"; id: string; name: string }
	| { action: "delete"; id: string }
	| { action: "add" | "remove"; id: string; photos: string[] };


export type SiteMediaAlbumResult = BlogResult<{ albums: SiteMediaAlbum[]; changed: boolean }>;


export type SiteMediaPage = {
	// The live site's address ("https://example.com"), where published
	// images load from; and the sandbox preview's, for a fallback.
	origin: string;
	previewUrl: string | null;
	// Where the site's media is served from when it is kept in the shared
	// media bucket and not in its repository; null for a site that keeps
	// its images in its own public folder. One more place to load from.
	mediaBase: string | null;
	total: number;
	offset: number;
	hasMore: boolean;
	// How many images are in the site's own files, and how many the old
	// media library's record lists in all (before any search).
	counts: { site: number; all: number };
	// The site's albums, with every answer.
	albums: SiteMediaAlbum[];
	items: SiteMediaItem[];
};


// One row of the dashboard's list of blog posts (the helper's "posts").
export type BlogPostListItem = {
	path: string;
	title: string;
	// As the site stores it: local time, no zone ("2026-03-02T09:00:00").
	date: string;
	// Category names, for show.
	categories: string[];
	// Since the last publish: a post that did not exist ("added"), or whose
	// own file changed ("modified"). Absent when unchanged.
	change?: "added" | "modified";
};


// A post the site already has, as the edit form needs it (the blog helper's
// "get"). The address, date and author are shown but never changed.
export type BlogPostDetails = {
	path: string;
	title: string;
	// The body as the site stores it.
	html: string;
	excerptHtml: string;
	categories: string[];
	tags: string[];
	author: string;
	date: string;
	featuredImage: { src: string; alt: string } | null;
	seoTitle: string;
	seoDescription: string;
	// False when the body is outside the standard format (a page-builder
	// post): the form leaves such a body alone.
	standard: boolean;
};


// What an edit sends (the helper's "update"). A field left out is kept as
// it is on the site; `html` in particular is only sent when the body was
// really changed, so other edits never rewrite it.
export type BlogPostUpdate = {
	path: string;
	title: string;
	categories: string[];
	tags: string[];
	html?: string;
	excerpt?: string;
	seoTitle?: string;
	seoDescription?: string;
	featuredImage?: { src: string; alt: string } | null;
};


export type BlogPostUpdateResult = BlogResult<{
	path: string;
	url: string;
	title: string;
	files: string[];
	// True when the form was saved with nothing changed: nothing was written.
	unchanged?: boolean;
}>;


export type BlogPostResult = BlogResult<{
	path: string;
	url: string;
	title: string;
	files: string[];
	changedFiles: string[];
}>;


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
