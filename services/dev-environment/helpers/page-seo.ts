// @/services/dev-environment/helpers/page-seo.ts
//
// Injected helper: read and change one page's title tag and meta
// description, from the "SEO" dialog in the editor's action bar. No coding
// agent is involved.
//
// This script is NOT installed in the sandbox. runHelper() (index.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs info payload.json    { path }
//   node helper.mjs set  payload.json    { path, title, description, hidden? }
//   node helper.mjs list                 every page, for the site-wide SEO page
//   node helper.mjs pages                the site's own pages, for the page tree
//   node helper.mjs add  payload.json    { title, parent, menu }: a new, empty page
//   node helper.mjs remove payload.json  { path }: take a page out again
//   node helper.mjs move payload.json    { from, path, to }: move a page in the menu
//   node helper.mjs starters             pages still showing their starter text
//
// It prints one JSON object on stdout:
//   { ok: true, path, kind, title, description, hidden }    info
//   { ok: true, path, kind, title, description, also }      set; `also` names
//                                                           the copies it kept in step
//   { ok: true, pages: [{ path, kind, type, title, description, edited }] }   list
//   { ok: true, pages: [{ path, title, file }], menus: [{ location, items }] } pages
//   { ok: true, path, title, file, inMenu }                                     add
//   { ok: true, path, file, menus }                                             remove
//   { ok: true, path, label, inMenu }                                           move
//   { ok: true, pages: [{ path, title }] }                                      starters
//   { ok: false, reason, error }   reason: "not-found" | "special" |
//                                          "unchanged" | "invalid"
//
// Where a page's title and description live: a migrated site keeps them in
// its content folder, not in its page files. The only thing the site keeps
// for this helper is its own settings: harness.config.json names the route
// table ("seo": { "routesFile": "content/routes.json" }, written by the
// migrator). The table maps each address to a content file, and that file's
// "seo" object holds "title" and "description". The site's own code builds
// the tags from them. So this only ever changes two strings in one JSON
// file. A site with no "seo" section has no support for this; a page that
// is not in the route table, or has no "seo" object, is reported and left
// for the coding agent.
//
// What the owner changed is recorded in the same file, as
// "seoEdited": ["title", "description"]. The migrator reads that list: it
// carries the owner's wording over if the site is extracted again, and its
// parity check expects it (citrus-graft: services/migration/cli/lib/owner-seo.ts).
//
// "Hidden" is whether search engines are asked not to list the page: the
// page's "robots" value (or its "xRobotsTag") says "noindex". The site
// prints that value as the page's robots tag and leaves such a page out of
// its sitemap (app/sitemap.ts), so hiding a page here is how an owner takes
// it out of the sitemap. Hiding writes "noindex, follow"; showing it again
// writes the site's usual value ("blog": { "seo": { "robots" } } in
// harness.config.json, else "index, follow"). The home page cannot be
// hidden. A change is recorded as "robots" in "seoEdited".
//
// The social tags (og:title, twitter:title, og:description,
// twitter:description) and the page's own structured data (a WebPage node's
// name and description) usually repeat the title and description word for
// word. Where one of them matched the old value exactly it is changed too,
// so they do not drift apart. One that was written differently on purpose
// is left as it is.
//
// The address comes from the preview, which runs the site's own scripts, so
// it is only ever used to look a page up in the route table. The file that
// is written is the one the table names, and it must be inside the content
// folder.
//
// It uses only Node's built-in modules. Like the other in-sandbox scripts
// this is a String.raw template, so it can't contain backticks or a dollar
// sign followed by a brace (tests/unit/sandbox-scripts.test.ts parses it).




// The starter hero's placeholder line, word for word as the helper below
// writes it into a new page. Publish looks for it (the "starters" command)
// and refuses while a page still has it, so placeholder text cannot reach
// the live site. The script cannot take it by interpolation (it is a
// String.raw template with no dollar-brace), so it is written out there
// too; tests/unit/page-seo.test.ts checks the two stay the same.
export const STARTER_HERO_LEAD = "Introduce this page in a sentence or two: what visitors will find here and why it matters to them.";


export const PAGE_SEO_HELPER = String.raw`
import { mkdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const root = process.cwd();
let payload = {};
try { payload = JSON.parse(readFileSync(process.argv[3], "utf8")); } catch (error) { payload = {}; }

const TITLE_MOST = 300;
const DESCRIPTION_MOST = 1000;

// The whole answer is written before the script exits. A list of every page
// is far more than a pipe holds at once, and exiting straight after an
// ordinary write cut it short; this waits for the reader each time the pipe
// is full.
function finish(value) {
	const data = Buffer.from(JSON.stringify(value));
	let written = 0;
	while (written < data.length) {
		try {
			written += writeSync(1, data, written);
		} catch (error) {
			if (!error || error.code !== "EAGAIN") throw error;
		}
	}
	process.exit(0);
}
function fail(reason, error) {
	finish({ ok: false, reason: reason, error: error });
}
function readJson(file, fallback) {
	try {
		return JSON.parse(readFileSync(path.join(root, file), "utf8"));
	} catch (error) {
		return fallback;
	}
}
function inside(file, folder) {
	const full = path.resolve(root, file);
	const base = path.resolve(root, folder) + path.sep;
	return full.startsWith(base);
}


// ---------- The site's route table ----------
const config = readJson("harness.config.json", null);
if (!config || !config.seo || typeof config.seo.routesFile !== "string") {
	fail("special", "This site is not set up for editing titles and descriptions here yet.");
}
if (config.version !== 1) fail("special", "This site's harness.config.json is version " + config.version + "; this helper understands version 1.");
const routesFile = config.seo.routesFile;
if (!/^content\/[\w.-]+(\/[\w.-]+)*\.json$/.test(routesFile) || routesFile.split("/").includes("..")) {
	fail("special", "This site's settings name a route table that is not inside its content folder.");
}
const contentDir = path.dirname(routesFile);
const routes = readJson(routesFile, null);
if (!routes || typeof routes !== "object") {
	fail("special", "This site does not keep its pages' titles and descriptions in its content folder.");
}


// A route's content file, or null when the table names one that is not a
// .json file inside the content folder.
// Whether search engines are asked not to list a page.
function isHidden(seo) {
	const robots = (typeof seo.robots === "string" ? seo.robots : "") + " " + (typeof seo.xRobotsTag === "string" ? seo.xRobotsTag : "");
	return /\bnoindex\b/i.test(robots);
}


function contentFile(route) {
	// File names come from page slugs, which can hold almost anything (an
	// encoded emoji, for one). What matters is that it stays in the folder.
	const name = route && route.file;
	if (typeof name !== "string" || !name.endsWith(".json") || name.startsWith("/") || name.includes("\\") || name.includes("\0") || name.split("/").includes("..")) return null;
	const file = contentDir + "/" + route.file;
	return inside(file, contentDir) ? file : null;
}


// ---------- Every page ----------
// What the site-wide SEO page lists. A page whose file cannot be read, or
// that keeps no "seo" object, is left out: it could not be edited here.
// citrus-graft keeps a copy of this rule (its harness-check command): change
// both together.
if (command === "list") {
	const pages = [];
	for (const address of Object.keys(routes)) {
		const route = routes[address];
		const file = contentFile(route);
		if (!file) continue;
		const entry = readJson(file, null);
		if (!entry || typeof entry !== "object" || !entry.seo || typeof entry.seo !== "object") continue;
		pages.push({
			path: address,
			kind: route.kind || "entry",
			type: typeof route.type === "string" ? route.type : "",
			title: typeof entry.seo.title === "string" ? entry.seo.title : "",
			description: typeof entry.seo.description === "string" ? entry.seo.description : "",
			hidden: isHidden(entry.seo),
			edited: Array.isArray(entry.seoEdited) && entry.seoEdited.length > 0,
		});
	}
	finish({ ok: true, pages: pages });
}


// ---------- The site's own pages ----------
// What the page tree on the site's dashboard shows: the routes the table
// marks as an entry of type "page" (WordPress's pages), and the home page
// whatever it is. Posts, archives (categories, tags, authors, dates) and
// other content types are left out. The title is the page's own, with the
// HTML entities WordPress writes in titles turned back into characters.
// Sorted by address, so a page comes before the pages under it.
//
// The site's menus come with them (content/menus.json, next to the route
// table, written by the migrator as [{ location, items: [{ label, href,
// children }] }]). Pages on a migrated site rarely nest by address or by a
// WordPress parent, so the menu is where the site's structure is: the page
// tree nests pages the way the main menu does. Only labels, addresses and
// nesting are passed on, cut to a sane size.
const MENU_MOST_ITEMS = 500;
const MENU_MOST_DEPTH = 4;
function plainMenus(value) {
	if (!Array.isArray(value)) return [];
	let count = 0;
	function items(list, depth) {
		if (!Array.isArray(list) || depth > MENU_MOST_DEPTH) return [];
		const out = [];
		for (const item of list) {
			if (count >= MENU_MOST_ITEMS) break;
			count += 1;
			// Kept, as an empty item, so every item keeps its position: a new
			// page's place in the menu is given by position ("add" below).
			if (!item || typeof item !== "object") { out.push({ label: "", href: null, children: [] }); continue; }
			out.push({
				label: plainTitle(item.label).slice(0, 200),
				href: typeof item.href === "string" ? item.href.slice(0, 500) : null,
				children: items(item.children, depth + 1),
			});
		}
		return out;
	}
	const menus = [];
	for (const menu of value.slice(0, 20)) {
		if (!menu || typeof menu !== "object") continue;
		menus.push({ location: typeof menu.location === "string" ? menu.location.slice(0, 200) : "", items: items(menu.items, 1) });
	}
	return menus;
}
function plainTitle(value) {
	if (typeof value !== "string") return "";
	const named = { amp: "&", lt: "<", gt: ">", quot: String.fromCharCode(34), apos: "'", nbsp: " ", ndash: String.fromCharCode(0x2013), mdash: String.fromCharCode(0x2014), hellip: String.fromCharCode(0x2026), rsquo: String.fromCharCode(0x2019), lsquo: String.fromCharCode(0x2018), rdquo: String.fromCharCode(0x201d), ldquo: String.fromCharCode(0x201c) };
	return value
		.replace(/<[^>]*>/g, "")
		.replace(/&#x([0-9a-f]+);/gi, function (all, hex) { const code = parseInt(hex, 16); return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all; })
		.replace(/&#(\d+);/g, function (all, dec) { const code = Number(dec); return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all; })
		.replace(/&([a-z]+);/gi, function (all, name) { return Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : all; })
		.replace(/\s+/g, " ")
		.trim();
}
if (command === "pages") {
	const pages = [];
	for (const address of Object.keys(routes)) {
		const route = routes[address];
		if (!route || typeof route !== "object") continue;
		const home = address === "/" || address === "";
		if (!home && (route.kind !== "entry" || route.type !== "page")) continue;
		const file = contentFile(route);
		const entry = file ? readJson(file, null) : null;
		let title = plainTitle(entry && entry.title) || plainTitle(route.heading);
		if (home && !title) title = "Home";
		// The page's content file, so the caller can tell from git whether it
		// is new or changed since the last publish.
		pages.push({ path: home ? "/" : address, title: title, file: file });
	}
	pages.sort(function (a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });
	finish({ ok: true, pages: pages, menus: plainMenus(readJson(contentDir + "/menus.json", [])) });
}


// ---------- A new page ----------
// From the page tree's "New page". payload:
//   title   what the owner typed: the page's title, its heading, its menu label
//   parent  the address of the page it goes under, or null for the top level.
//           Its address goes under the parent's: /services/ + "Kitchens" ->
//           /services/kitchens/ (the site's own trailing slash rule).
//   menu    null, or where it goes in the site's menu (content/menus.json):
//           { location, trail, label, mode }. trail is the item's position,
//           index by index from the top of that menu; label is that item's
//           label, checked so a menu that changed since the tree was loaded
//           is not written in the wrong place. mode "inside" adds it as the
//           last item under that one (the site's dropdown), "after" right
//           after it.
//
// It writes three files, all in the content folder: the page's own file
// (its body is the starter hero above, for the owner to fill in from the
// editor), the menu, and the route table last, since
// the site treats a new route table as the signal that content changed. The
// site-wide tags (site name, locale, share image, robots) are copied from
// the home page, so a new page shares them.
const NEW_TITLE_MOST = 120;


// ---------- The starter hero a new page opens with ----------
// So a new page is not a bare heading over an empty space: a centred hero
// with the page's title as its heading, a line of placeholder text to
// replace, and (when the site has a contact page) a button to it. Each
// site has its own stylesheet and page bodies are plain HTML, so the hero
// brings a small stylesheet of its own, scoped to its "hx-hero" classes. It
// takes the site's fonts and text colours, and its button the site's
// --primary colour when there is one. The title is in the hero, so the
// route prints no heading of its own above it.
//
// The title takes the site's heading font and colour. Every site names
// those differently (one site: --acme-heading-font and --acme-heading), so
// siteHeadingLook() reads the names out of the site's own stylesheets: the
// first custom property with both "heading" and "font" in its name, and
// the first with "heading" and no "font". The stock --font-heading every
// site's Tailwind theme declares is only used when the site has no font of
// its own, since it is the body font there. A site with neither keeps the
// font and colour the page gives the hero.
function escapeHtml(value) {
	return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
const HERO_STYLE = [
	".hx-hero{box-sizing:border-box;width:calc(100% - 32px);max-width:1080px;margin:32px auto;padding:clamp(56px,9vw,120px) clamp(20px,5vw,64px);text-align:center;border-radius:20px;background:linear-gradient(180deg,rgba(127,127,127,.09),rgba(127,127,127,.02));}",
	".hx-hero__inner{max-width:680px;margin:0 auto;}",
	".hx-hero__eyebrow{margin:0 0 14px;font-size:13px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;opacity:.6;}",
	".hx-hero__title{margin:0;font-size:clamp(34px,5vw,56px);line-height:1.08;letter-spacing:-.02em;text-wrap:balance;}",
	".hx-hero__lead{margin:20px auto 0;max-width:560px;font-size:clamp(16px,1.6vw,19px);line-height:1.6;opacity:.75;text-wrap:pretty;}",
	".hx-hero__actions{margin-top:32px;}",
	".hx-hero__button{display:inline-block;padding:13px 26px;border-radius:999px;background:var(--primary,#111);color:var(--primary-foreground,#fff)!important;font-weight:600;font-size:15px;line-height:1.2;text-decoration:none!important;transition:opacity .15s ease,transform .15s ease;}",
	".hx-hero__button:hover{opacity:.88;}",
	".hx-hero__button:active{transform:scale(.98);}",
].join("");
// The placeholder line. STARTER_HERO_LEAD (above this script) is the same
// text, for Publish to look for.
const STARTER_LEAD = "Introduce this page in a sentence or two: what visitors will find here and why it matters to them.";
const LOOK_FILES = ["components/site/site.css", "app/globals.css", "src/app/globals.css", "styles/globals.css"];
const LOOK_MOST_BYTES = 600 * 1024;
function siteHeadingLook() {
	const names = [];
	for (const file of LOOK_FILES) {
		const css = readRaw(file);
		if (!css || css.length > LOOK_MOST_BYTES) continue;
		const declared = css.match(/--[a-z0-9-]+(?=\s*:)/gi) || [];
		for (const name of declared) {
			if (names.indexOf(name) === -1) names.push(name);
		}
	}
	const fonts = names.filter(function (name) { return /heading/i.test(name) && /font/i.test(name); });
	const own = fonts.filter(function (name) { return name !== "--font-heading"; });
	const colours = names.filter(function (name) { return /heading/i.test(name) && !/font/i.test(name); });
	return { font: own[0] || fonts[0] || null, colour: colours[0] || null };
}
function starterHero(title, siteName, contactPath, look) {
	// Names only ever made of letters, digits and dashes (the match above),
	// so they are safe to write into the stylesheet.
	let titleLook = "";
	if (look && look.font) titleLook += "font-family:var(" + look.font + ",inherit);";
	if (look && look.colour) titleLook += "color:var(" + look.colour + ",inherit);";
	const parts = [
		"<style>" + HERO_STYLE + (titleLook ? ".hx-hero__title{" + titleLook + "}" : "") + "</style>",
		'<section class="hx-hero">',
		'<div class="hx-hero__inner">',
	];
	if (siteName) parts.push('<p class="hx-hero__eyebrow">' + escapeHtml(siteName) + "</p>");
	parts.push('<h1 class="hx-hero__title">' + escapeHtml(title) + "</h1>");
	parts.push('<p class="hx-hero__lead">' + STARTER_LEAD + "</p>");
	if (contactPath) {
		parts.push('<div class="hx-hero__actions"><a class="hx-hero__button" href="' + escapeHtml(contactPath) + '">Get in touch</a></div>');
	}
	parts.push("</div>", "</section>");
	return parts.join("");
}
// The site's contact page, for the hero's button: a page whose address
// mentions "contact" (/contact/, /contact-us/), the shortest first.
function contactPage() {
	return Object.keys(routes)
		.filter(function (key) { const route = routes[key]; return route && route.kind === "entry" && route.type === "page" && /contact/i.test(key); })
		.sort(function (a, b) { return a.length - b.length; })[0] || null;
}
function writeLike(file, value, raw) {
	const indent = /^[\[{]\r?\n( +|\t)/.exec(raw || "");
	writeFileSync(path.join(root, file), JSON.stringify(value, null, indent ? indent[1] : 2) + (raw && !raw.endsWith("\n") ? "" : "\n"));
}
function readRaw(file) {
	try { return readFileSync(path.join(root, file), "utf8"); } catch (error) { return null; }
}
function slugOf(title) {
	return title
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80)
		.replace(/-+$/g, "");
}
// ---------- Pages still showing their starter text ----------
// For Publish: a new page whose placeholder line has not been replaced
// would put that line on the live site.
if (command === "starters") {
	const pages = [];
	for (const address of Object.keys(routes)) {
		const route = routes[address];
		if (!route || route.kind !== "entry" || route.type !== "page") continue;
		const file = contentFile(route);
		const entry = file ? readJson(file, null) : null;
		if (entry && typeof entry.html === "string" && entry.html.indexOf(STARTER_LEAD) !== -1) {
			pages.push({ path: address, title: plainTitle(entry.title) || address });
		}
	}
	finish({ ok: true, pages: pages });
}


if (command === "add") {
	const title = plainTitle(payload.title);
	if (!title) fail("invalid", "A page needs a name.");
	if (title.length > NEW_TITLE_MOST) fail("invalid", "A page name must be at most " + NEW_TITLE_MOST + " characters.");
	const slug = slugOf(title);
	if (!slug) fail("invalid", "Use some letters or numbers in the name: it becomes the page's address.");

	const site = readJson(contentDir + "/site.json", {}) || {};
	const trailing = site.trailingSlash !== false;

	// The page it goes under: one of the site's pages, or the top level.
	let parentPath = null;
	let parentEntry = null;
	if (payload.parent !== null && payload.parent !== undefined) {
		parentPath = lookUp(payload.parent);
		const parentRoute = parentPath ? routes[parentPath] : null;
		if (!parentRoute || (parentPath !== "/" && (parentRoute.kind !== "entry" || parentRoute.type !== "page"))) {
			fail("not-found", "The page to put it under is not one of the site's pages any more. Reload and try again.");
		}
		const parentFile = contentFile(parentRoute);
		parentEntry = parentFile ? readJson(parentFile, null) : null;
	}
	const base = !parentPath || parentPath === "/" ? "" : parentPath.replace(/\/+$/, "");
	const address = base + "/" + slug + (trailing ? "/" : "");
	const bare = address.replace(/\/$/, "");

	// The address must be free: not a page, a post, an archive, or an old address that redirects.
	if (lookUp(address)) fail("unchanged", "There is already a page at " + address + ". Choose a different name.");
	const redirectsFile = config.blog && typeof config.blog.redirectsFile === "string" ? config.blog.redirectsFile : contentDir + "/redirects.json";
	const redirects = readJson(redirectsFile, []);
	if (Array.isArray(redirects) && redirects.some(function (rule) { return rule && (rule.source === address || rule.source === bare); })) {
		fail("unchanged", address + " is an old address that redirects somewhere else. Choose a different name.");
	}

	// Where the menu entry goes, checked before anything is written.
	const menusFile = contentDir + "/menus.json";
	const menusRaw = payload.menu ? readRaw(menusFile) : null;
	let menus = null;
	let menuList = null;
	let menuIndex = -1;
	if (payload.menu) {
		const wanted = payload.menu;
		try { menus = JSON.parse(menusRaw); } catch (error) { menus = null; }
		const menu = Array.isArray(menus) ? menus.find(function (entry) { return entry && entry.location === wanted.location; }) : null;
		const trail = Array.isArray(wanted.trail) ? wanted.trail : [];
		let list = menu && Array.isArray(menu.items) ? menu.items : null;
		let item = null;
		for (let i = 0; list && i < trail.length; i += 1) {
			const index = trail[i];
			if (!Number.isInteger(index) || index < 0 || index >= list.length) { list = null; break; }
			item = list[index];
			if (i < trail.length - 1) list = item && Array.isArray(item.children) ? item.children : null;
		}
		if (!list || !item || plainTitle(item.label) !== plainTitle(wanted.label) || (wanted.mode !== "inside" && wanted.mode !== "after")) {
			fail("special", "The site's menu has changed since the list was loaded. Reload and try again.");
		}
		if (wanted.mode === "inside") {
			if (!Array.isArray(item.children)) item.children = [];
			menuList = item.children;
			menuIndex = item.children.length;
		} else {
			menuList = list;
			menuIndex = trail[trail.length - 1] + 1;
		}
	}

	// The page's own file, next to the other pages.
	const home = routes["/"] && contentFile(routes["/"]) ? readJson(contentFile(routes["/"]), null) : null;
	const sample = home && home.type === "page" ? home : null;
	const folder = (function () {
		const any = Object.keys(routes).map(function (key) { return routes[key]; }).find(function (route) { return route && route.kind === "entry" && route.type === "page" && typeof route.file === "string" && route.file.indexOf("/") !== -1; });
		return any ? any.file.slice(0, any.file.lastIndexOf("/")) : "pages";
	})();
	const stem = address.split("/").filter(Boolean).join("-");
	let fileName = folder + "/" + stem + ".json";
	for (let n = 2; readRaw(contentDir + "/" + fileName) !== null; n += 1) fileName = folder + "/" + stem + "-" + n + ".json";
	const file = contentDir + "/" + fileName;
	if (!inside(file, contentDir)) fail("special", "The new page's file would be outside the content folder.");

	// An id no other entry has: WordPress numbers pages and posts together.
	let id = 0;
	for (const key of Object.keys(routes)) {
		const route = routes[key];
		if (!route || route.kind !== "entry") continue;
		const entryFile = contentFile(route);
		const entry = entryFile ? readJson(entryFile, null) : null;
		if (entry && Number(entry.id) > id) id = Number(entry.id);
	}

	const canonical = (typeof site.origin === "string" ? site.origin : "") + address;
	const pattern = config.blog && config.blog.seo && typeof config.blog.seo.titlePattern === "string" ? config.blog.seo.titlePattern : (site.name ? "{title} | {siteName}" : "{title}");
	const seoTitle = pattern.replace("{title}", title).replace("{siteName}", site.name || "").trim();
	const og = {};
	const twitter = {};
	const sampleSeo = sample && sample.seo ? sample.seo : {};
	Object.keys(sampleSeo.og || {}).forEach(function (key) {
		if (key === "og:site_name" || key === "og:locale" || key.indexOf("og:image") === 0) og[key] = sampleSeo.og[key];
	});
	Object.keys(sampleSeo.twitter || {}).forEach(function (key) {
		if (key === "twitter:card" || key === "twitter:site" || key === "twitter:creator") twitter[key] = sampleSeo.twitter[key];
	});
	og["og:url"] = canonical;
	og["og:type"] = "website";
	og["og:title"] = seoTitle;
	if (site.name && !og["og:site_name"]) og["og:site_name"] = site.name;
	twitter["twitter:title"] = seoTitle;
	const now = new Date().toISOString().slice(0, 19);
	const entry = {
		id: id + 1,
		type: "page",
		slug: slug,
		path: address,
		status: "publish",
		title: title,
		excerptHtml: "",
		html: starterHero(title, site.name || "", contactPage(), siteHeadingLook()),
		date: now,
		dateGmt: now,
		modified: now,
		modifiedGmt: now,
		author: null,
		parent: parentEntry && Number(parentEntry.id) ? Number(parentEntry.id) : 0,
		menuOrder: 0,
		template: "",
		builder: null,
		featuredImage: null,
		terms: {},
		media: [],
		seo: {
			title: seoTitle,
			description: null,
			canonical: canonical,
			robots: typeof sampleSeo.robots === "string" ? sampleSeo.robots : null,
			xRobotsTag: null,
			og: og,
			twitter: twitter,
			jsonLdTypes: [],
			h1: [title],
			lang: site.lang || sampleSeo.lang || null,
			hreflang: [],
			prev: null,
			next: null,
		},
		jsonLd: [],
	};

	// ---------- Write: the page, the menu, the route table last ----------
	// The pages folder may not be there yet (a site with no page of its own
	// so far); it is inside the content folder, checked above.
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeLike(file, entry, null);
	if (menuList) {
		menuList.splice(menuIndex, 0, { label: title, href: address, children: [] });
		writeLike(menusFile, menus, menusRaw);
	}
	// No heading of its own: the starter hero holds the page's title.
	routes[address] = { kind: "entry", file: fileName, type: "page", heading: null };
	writeLike(routesFile, routes, readRaw(routesFile));

	finish({ ok: true, path: address, title: title, file: file, inMenu: !!menuList });
}


// ---------- Moving a page in the menu ----------
// From dragging a row in the page tree. Only the menu changes (order, and
// which dropdown a page sits in); no address, page file or route does, so
// no link anywhere breaks. payload:
//   from  where the item is now, as { location, trail, label } (see "add"
//         for trail and label), or null for a page not in the menu yet
//   path  the page's address (used when from is null, to make its item)
//   to    where it goes, as { location, trail, label, mode } with mode
//         "inside" (last under that item), "before" or "after" it, or null
//         to take it out of the menu
// Both places are found before anything changes, by position and checked
// by label, so a menu that changed since the tree was loaded is not
// written in the wrong place. An item cannot go inside itself or anything
// under it. One with items under it is not taken out of the menu: those
// would go with it, and they may be ones the page tree does not show (a
// link to part of a page, an outside link), so the refusal names them.
//
// A page's label in the menu is often shorter than its title ("Blog" for
// "The Remodeling Blog"), and it only lives on the menu item. So it is not
// lost when the page leaves the menu, it is kept on the page's own content
// file as "menuLabel" (unless another menu still carries it), and a page
// put back into the menu takes, in order: its label in another menu, its
// "menuLabel", its title.
function menuItemAt(menus, place) {
	if (!place || typeof place !== "object" || !Array.isArray(menus)) return null;
	const menu = menus.find(function (entry) { return entry && entry.location === place.location; });
	const trail = Array.isArray(place.trail) ? place.trail : [];
	let list = menu && Array.isArray(menu.items) ? menu.items : null;
	let item = null;
	for (let i = 0; list && i < trail.length; i += 1) {
		const index = trail[i];
		if (!Number.isInteger(index) || index < 0 || index >= list.length) return null;
		item = list[index];
		if (i < trail.length - 1) list = item && Array.isArray(item.children) ? item.children : null;
	}
	if (!list || !item || typeof item !== "object" || plainTitle(item.label) !== plainTitle(place.label)) return null;
	return { list: list, item: item };
}
// A menu link as the address of one of the site's pages, however it is
// written, or null (an anchor, an outside link, not a page).
function menuAddress(href) {
	if (typeof href !== "string" || href.charAt(0) !== "/" || href.indexOf("#") !== -1) return null;
	return lookUp(href);
}
// The label some menu gives a page, skipping one item (the one moving).
function labelElsewhere(menus, address, except) {
	let found = "";
	function walk(list) {
		if (!Array.isArray(list) || found) return;
		for (const item of list) {
			if (!item || typeof item !== "object") continue;
			if (item !== except && menuAddress(item.href) === address && plainTitle(item.label)) { found = plainTitle(item.label); return; }
			walk(item.children);
			if (found) return;
		}
	}
	menus.forEach(function (menu) { if (menu && typeof menu === "object") walk(menu.items); });
	return found;
}
function holds(item, other) {
	if (item === other) return true;
	return Array.isArray(item.children) && item.children.some(function (child) { return child && typeof child === "object" && holds(child, other); });
}
if (command === "move") {
	const menusFile = contentDir + "/menus.json";
	const menusRaw = readRaw(menusFile);
	let menus = null;
	try { menus = menusRaw ? JSON.parse(menusRaw) : null; } catch (error) { menus = null; }
	if (!Array.isArray(menus)) fail("special", "This site keeps no menu to move pages in.");
	const stale = "The site's menu has changed since the list was loaded. Reload and try again.";

	// What moves: an item already in the menu, or a new one for a page.
	let source = null;
	let moving = null;
	if (payload.from) {
		source = menuItemAt(menus, payload.from);
		if (!source) fail("special", stale);
		moving = source.item;
	} else {
		const address = lookUp(payload.path);
		const route = address ? routes[address] : null;
		if (!route || route.kind !== "entry" || (address !== "/" && route.type !== "page")) {
			fail("not-found", "That page is not one of the site's pages any more. Reload and try again.");
		}
		const file = contentFile(route);
		const entry = file ? readJson(file, null) : null;
		const label = labelElsewhere(menus, address, null) || plainTitle(entry && entry.menuLabel) || plainTitle(entry && entry.title) || plainTitle(route.heading) || address;
		moving = { label: label, href: address, children: [] };
	}

	// Where it goes.
	let target = null;
	if (payload.to) {
		if (payload.to.mode !== "inside" && payload.to.mode !== "before" && payload.to.mode !== "after") fail("invalid", "Unknown place to move to.");
		target = menuItemAt(menus, payload.to);
		if (!target) fail("special", stale);
		if (source && holds(source.item, target.item)) fail("invalid", "A page cannot go inside itself or a page under it.");
	} else {
		if (!source) fail("unchanged", "That page is not in the menu.");
		const under = Array.isArray(source.item.children) ? source.item.children : [];
		if (under.length) {
			const names = under.slice(0, 4).map(function (child) { return String.fromCharCode(8220) + (plainTitle(child && child.label) || "an unnamed link") + String.fromCharCode(8221); }).join(", ");
			fail("special", "In the site's menu, " + names + (under.length > 4 ? " and " + (under.length - 4) + " more" : "") + (under.length > 1 ? " sit" : " sits") + " under this one. Some menu links (to part of a page, or to another site) are not shown in this list. Move or remove them in the editor first.");
		}
	}

	// Leaving the menu: the label to keep on the page's own file, if it says
	// more than the title does and no other menu still carries it.
	let keep = null;
	if (source && !target) {
		const address = menuAddress(source.item.href);
		const label = plainTitle(source.item.label);
		const file = address && routes[address] ? contentFile(routes[address]) : null;
		const raw = file ? readRaw(file) : null;
		let entry = null;
		try { entry = raw ? JSON.parse(raw) : null; } catch (error) { entry = null; }
		if (entry && typeof entry === "object" && label && label !== plainTitle(entry.title) && entry.menuLabel !== label && !labelElsewhere(menus, address, source.item)) {
			entry.menuLabel = label;
			keep = { file: file, entry: entry, raw: raw };
		}
	}

	// ---------- Write ----------
	if (keep) writeLike(keep.file, keep.entry, keep.raw);
	if (source) source.list.splice(source.list.indexOf(source.item), 1);
	if (target) {
		if (payload.to.mode === "inside") {
			if (!Array.isArray(target.item.children)) target.item.children = [];
			target.item.children.push(moving);
		} else {
			const at = target.list.indexOf(target.item);
			target.list.splice(payload.to.mode === "before" ? at : at + 1, 0, moving);
		}
	}
	writeLike(menusFile, menus, menusRaw);
	// The site's dev server re-reads its content when the route table's
	// timestamp moves (lib/content.ts), so the preview's menu follows.
	try {
		const now = new Date();
		utimesSync(path.join(root, routesFile), now, now);
	} catch (error) {}

	finish({ ok: true, path: moving.href, label: plainTitle(moving.label), inMenu: !!target });
}


// ---------- Taking a page out ----------
// From the page tree, for a page added by mistake: the caller only allows
// it for a page that is new since the last publish (listSitePages /
// removeSitePage check git), so nothing the live site has is lost. It
// undoes what "add" wrote: the page's own file, its route, and every item
// in any menu that links to it. A page with other pages under it, by
// address or in a menu, is refused: those would be left pointing nowhere.
if (command === "remove") {
	const address = lookUp(payload.path);
	const route = address ? routes[address] : null;
	if (!route || address === "/" || route.kind !== "entry" || route.type !== "page") {
		fail("not-found", "That page is not one of the site's pages any more. Reload and try again.");
	}
	const file = contentFile(route);
	if (!file) fail("special", "This page's content file could not be worked out, or is outside the site's content folder.");

	const bare = address.replace(/\/+$/, "");
	const under = Object.keys(routes).filter(function (key) { return key !== address && key.indexOf(bare + "/") === 0; });
	if (under.length) fail("special", "Other pages sit under this one (" + under[0] + (under.length > 1 ? " and " + (under.length - 1) + " more" : "") + "). Delete those first.");

	// Every menu item that links to it; refused if one has items under it.
	const menusFile = contentDir + "/menus.json";
	const menusRaw = readRaw(menusFile);
	let menus = null;
	try { menus = menusRaw ? JSON.parse(menusRaw) : null; } catch (error) { menus = null; }
	const key = function (href) {
		if (typeof href !== "string" || href.charAt(0) !== "/" || href.indexOf("#") !== -1) return null;
		let value = href.split("?")[0];
		try { value = decodeURI(value); } catch (error) {}
		value = value.replace(/\/+$/, "");
		return value === "" ? "/" : value;
	};
	let removed = 0;
	function prune(list) {
		if (!Array.isArray(list)) return list;
		return list.filter(function (item) {
			if (item && typeof item === "object" && key(item.href) === key(address)) {
				if (Array.isArray(item.children) && item.children.length) {
					fail("special", "In the site's menu, other items sit under this page. Move or delete those first.");
				}
				removed += 1;
				return false;
			}
			if (item && typeof item === "object" && Array.isArray(item.children)) item.children = prune(item.children);
			return true;
		});
	}
	if (Array.isArray(menus)) {
		menus.forEach(function (menu) { if (menu && typeof menu === "object") menu.items = prune(menu.items); });
	}

	// ---------- Write: the page's file, the menu, the route table last ----------
	try { unlinkSync(path.join(root, file)); } catch (error) {}
	if (removed) writeLike(menusFile, menus, menusRaw);
	delete routes[address];
	writeLike(routesFile, routes, readRaw(routesFile));

	finish({ ok: true, path: address, file: file, menus: removed });
}


// ---------- The page ----------
// The address as the browser shows it. The table's own spelling may differ
// in its last slash or in how it writes characters outside ASCII.
function lookUp(given) {
	if (typeof given !== "string" || given.length === 0 || given.length > 500 || given[0] !== "/") return null;
	let address = given.split("#")[0].split("?")[0];
	const tries = [address];
	tries.push(address.endsWith("/") ? address.slice(0, -1) : address + "/");
	try {
		const decoded = decodeURI(address);
		tries.push(decoded);
		tries.push(decoded.endsWith("/") ? decoded.slice(0, -1) : decoded + "/");
	} catch (error) {}
	for (const candidate of tries) {
		if (candidate && Object.prototype.hasOwnProperty.call(routes, candidate)) return candidate;
	}
	return null;
}

const pagePath = lookUp(payload.path);
if (!pagePath) {
	fail("not-found", "This page is not one of the site's content pages, so its title and description cannot be edited here.");
}
const route = routes[pagePath];
const file = contentFile(route);
if (!file) fail("special", "This page's content file could not be worked out, or is outside the site's content folder.");

let raw = "";
let page = null;
try {
	raw = readFileSync(path.join(root, file), "utf8");
	page = JSON.parse(raw);
} catch (error) {
	fail("special", "This page's content file could not be read.");
}
if (!page || typeof page !== "object" || !page.seo || typeof page.seo !== "object") {
	fail("special", "This page has no title and description stored for it yet.");
}
const seo = page.seo;
const oldTitle = typeof seo.title === "string" ? seo.title : "";
const oldDescription = typeof seo.description === "string" ? seo.description : "";
const oldHidden = isHidden(seo);


if (command === "info") {
	finish({ ok: true, path: pagePath, kind: route.kind || "entry", title: oldTitle, description: oldDescription, hidden: oldHidden });
}


if (command === "set") {

	// One line of plain text each: line breaks and runs of spaces become one space.
	function tidy(value) {
		return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : null;
	}
	const title = tidy(payload.title);
	const description = tidy(payload.description);
	if (title === null || description === null) fail("invalid", "The title and the description are both needed.");
	if (title.length === 0) fail("invalid", "A page needs a title.");
	if (title.length > TITLE_MOST) fail("invalid", "The title must be at most " + TITLE_MOST + " characters.");
	if (description.length > DESCRIPTION_MOST) fail("invalid", "The description must be at most " + DESCRIPTION_MOST + " characters.");

	// Left out, the page stays as it is: listed or hidden.
	if (payload.hidden !== undefined && typeof payload.hidden !== "boolean") fail("invalid", "Whether the page is hidden from search engines must be yes or no.");
	const hidden = typeof payload.hidden === "boolean" ? payload.hidden : oldHidden;
	if (hidden && !oldHidden && pagePath === "/") fail("invalid", "The home page cannot be hidden from search engines.");

	if (title === oldTitle && description === oldDescription && hidden === oldHidden) fail("unchanged", "Nothing was changed.");

	const also = [];

	// A copy is kept in step only when it said exactly what the old value said.
	function follow(holder, key, before, after, label) {
		if (!holder || typeof holder !== "object" || before === "" || holder[key] !== before) return;
		if (after === "") delete holder[key];
		else holder[key] = after;
		if (!also.includes(label)) also.push(label);
	}

	seo.title = title;
	seo.description = description === "" ? null : description;

	if (hidden !== oldHidden) {
		if (hidden) {
			seo.robots = "noindex, follow";
		} else {
			const usual = config.blog && config.blog.seo && typeof config.blog.seo.robots === "string" && !/\bnoindex\b/i.test(config.blog.seo.robots) ? config.blog.seo.robots.trim() : "";
			seo.robots = usual || "index, follow";
			if (typeof seo.xRobotsTag === "string" && /\bnoindex\b/i.test(seo.xRobotsTag)) seo.xRobotsTag = null;
		}
	}

	// Which of them the owner has changed, for the migrator to respect.
	const edited = Array.isArray(page.seoEdited) ? page.seoEdited.filter((field) => field === "title" || field === "description" || field === "robots") : [];
	if (title !== oldTitle && !edited.includes("title")) edited.push("title");
	if (description !== oldDescription && !edited.includes("description")) edited.push("description");
	if (hidden !== oldHidden && !edited.includes("robots")) edited.push("robots");
	page.seoEdited = edited;

	if (title !== oldTitle) {
		follow(seo.og, "og:title", oldTitle, title, "og:title");
		follow(seo.twitter, "twitter:title", oldTitle, title, "twitter:title");
	}
	if (description !== oldDescription) {
		follow(seo.og, "og:description", oldDescription, description, "og:description");
		follow(seo.twitter, "twitter:description", oldDescription, description, "twitter:description");
	}

	// The page's own structured data: a WebPage node, on its own or in a graph.
	const blocks = Array.isArray(page.jsonLd) ? page.jsonLd : [];
	for (const block of blocks) {
		if (!block || typeof block !== "object") continue;
		const nodes = Array.isArray(block["@graph"]) ? block["@graph"] : [block];
		for (const node of nodes) {
			if (!node || typeof node !== "object") continue;
			const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
			if (!types.some((type) => typeof type === "string" && /Page$/.test(type))) continue;
			if (title !== oldTitle) follow(node, "name", oldTitle, title, "structured data");
			if (description !== oldDescription && description !== "") follow(node, "description", oldDescription, description, "structured data");
		}
	}

	// Written the way the file was: same indentation, same last line.
	const indent = /^\{\r?\n( +|\t)"/.exec(raw);
	const text = JSON.stringify(page, null, indent ? indent[1] : 0) + (raw.endsWith("\n") ? "\n" : "");
	writeFileSync(path.join(root, file), text);

	// The site's dev server re-reads its content when the route table's
	// timestamp moves (lib/content.ts), so the preview shows the change.
	try {
		const now = new Date();
		utimesSync(path.join(root, routesFile), now, now);
	} catch (error) {}

	finish({ ok: true, path: pagePath, kind: route.kind || "entry", title: title, description: description, hidden: hidden, also: also });
}


fail("invalid", "Unknown command: " + command);
`;
