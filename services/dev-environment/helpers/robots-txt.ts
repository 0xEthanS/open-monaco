// @/services/dev-environment/helpers/robots-txt.ts
//
// Injected helper: read and change a site's robots.txt, from the
// "robots.txt" dialog (the editor's SEO dialog and the dashboard's SEO
// page). No coding agent is involved.
//
// This script is NOT installed in the sandbox. runHelper() (index.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs info
//   node helper.mjs set  payload.json    { text, confirmBlockAll? }
//                                        { restore: true }
//
// It prints one JSON object on stdout:
//   { ok: true, text, sitemapLine, edited, blocksAll, removedSitemapLines? }
//   { ok: false, reason, error }   reason: "special" | "unchanged" |
//                                          "invalid" | "blocks-all"
//
// Where a site's robots.txt lives: a migrated site has no robots.txt file.
// Its rules are one string, "robotsTxt", in the site's own description of
// itself (content/site.json, next to the route table harness.config.json
// names in "seo": { "routesFile" }, or the file "blog": { "siteFile" }
// names). The site's own route (app/robots.txt/route.ts) prints that text,
// drops any "Sitemap:" line in it and adds its own, pointing at the sitemap
// the site builds. So this only ever changes that one string, and it takes
// "Sitemap:" lines out: that line is the site's, not the owner's.
//
// What the owner changed is recorded in the same file, for the migrator
// (citrus-graft: services/migration/cli/detect.ts rewrites site.json from the
// live site, and must not undo this):
//   "robotsTxtEdited": true      the text is the owner's
//   "robotsTxtSource": "..."     what the site had before the first edit.
//                                The migrator still reads the old sitemap
//                                addresses from it, and "restore" puts it back.
//
// What may be saved: plain text, every line blank, a "#" comment or
// "Field: value". Fields are not limited to the ones this knows: crawlers
// ignore what they do not understand, and real files carry newer ones.
// A text that tells every crawler to stay out of the whole site
// ("User-agent: *" with "Disallow: /") is only saved with confirmBlockAll:
// it is the one mistake here that takes a site out of search.
//
// It uses only Node's built-in modules. Like the other in-sandbox scripts
// this is a String.raw template, so it can't contain backticks or a dollar
// sign followed by a brace (tests/unit/sandbox-scripts.test.ts parses it).




// What the server and the dialog accept, checked there first.
export const ROBOTS_TXT_MOST = 20000;


export const ROBOTS_TXT_HELPER = String.raw`
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const root = process.cwd();
let payload = {};
try { payload = JSON.parse(readFileSync(process.argv[3], "utf8")); } catch (error) { payload = {}; }

const MOST = 20000;

// The whole answer is written before the script exits, and nothing after
// this line runs.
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


// ---------- The site's description of itself ----------
const config = readJson("harness.config.json", null);
if (!config || !config.seo || typeof config.seo.routesFile !== "string") {
	fail("special", "This site is not set up for editing its robots.txt here yet.");
}
if (config.version !== 1) fail("special", "This site's harness.config.json is version " + config.version + "; this helper understands version 1.");

const named = config.blog && typeof config.blog.siteFile === "string" ? config.blog.siteFile : path.dirname(config.seo.routesFile) + "/site.json";
if (!/^content\/[\w.-]+(\/[\w.-]+)*\.json$/.test(named) || named.split("/").includes("..")) {
	fail("special", "This site's settings name a file that is not inside its content folder.");
}
const siteFile = named;

let raw = "";
let site = null;
try {
	raw = readFileSync(path.join(root, siteFile), "utf8");
	site = JSON.parse(raw);
} catch (error) {
	fail("special", "This site's settings file could not be read.");
}
if (!site || typeof site !== "object" || Array.isArray(site)) {
	fail("special", "This site's settings file could not be read.");
}


// ---------- The text ----------
function isSitemapLine(line) {
	return /^\s*sitemap\s*:/i.test(line);
}

// The text as the owner sees and edits it: one kind of line ending, no
// "Sitemap:" lines (the site writes its own), no blank lines at the end.
function shown(text) {
	const lines = (typeof text === "string" ? text : "").replace(/\r\n?/g, "\n").split("\n");
	const kept = lines.filter(function (line) { return !isSitemapLine(line); }).map(function (line) { return line.replace(/[ \t]+$/, ""); });
	return { text: kept.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, ""), removed: lines.length - kept.length };
}

// Whether every crawler is told to stay out of the whole site: a group of
// rules for "*" that disallows "/". A group is the "User-agent" lines that
// follow one another and the rules after them.
function blocksEverything(text) {
	let agents = [];
	let inRules = false;
	for (const line of text.split("\n")) {
		const match = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
		if (!match) continue;
		const field = match[1].toLowerCase();
		const value = match[2];
		if (field === "user-agent") {
			if (inRules) { agents = []; inRules = false; }
			agents.push(value.toLowerCase());
			continue;
		}
		inRules = true;
		if (field === "disallow" && agents.includes("*") && (value === "/" || value === "/*")) return true;
	}
	return false;
}

function sitemapLine() {
	return typeof site.origin === "string" && site.origin ? "Sitemap: " + site.origin.replace(/\/+$/, "") + "/sitemap.xml" : "";
}

function answer(extra) {
	const now = shown(site.robotsTxt).text;
	return Object.assign({ ok: true, text: now, sitemapLine: sitemapLine(), edited: site.robotsTxtEdited === true, blocksAll: blocksEverything(now) }, extra || {});
}

function save() {
	// Written the way the file was: same indentation, same last line.
	const indent = /^\{\r?\n( +|\t)"/.exec(raw);
	writeFileSync(path.join(root, siteFile), JSON.stringify(site, null, indent ? indent[1] : 0) + (raw.endsWith("\n") ? "\n" : ""));
}


if (command === "info") {
	finish(answer());
}


if (command === "set") {

	const before = shown(site.robotsTxt).text;


	// ---------- Back to what the site had before the first edit ----------
	if (payload.restore === true) {
		if (site.robotsTxtEdited !== true) fail("unchanged", "This is already the site's original robots.txt.");
		site.robotsTxt = typeof site.robotsTxtSource === "string" ? site.robotsTxtSource : null;
		delete site.robotsTxtSource;
		delete site.robotsTxtEdited;
		save();
		finish(answer());
	}


	if (typeof payload.text !== "string") fail("invalid", "The text of the file is needed.");
	if (payload.text.length > MOST) fail("invalid", "A robots.txt can be at most " + MOST + " characters here.");
	if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(payload.text)) fail("invalid", "The text holds characters that cannot be in a robots.txt.");

	const next = shown(payload.text);
	const lines = next.text.split("\n");
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index].trim();
		if (line === "" || line[0] === "#") continue;
		if (!/^[A-Za-z][A-Za-z0-9-]*\s*:/.test(line)) {
			fail("invalid", "Line " + (index + 1) + " is not a rule or a comment. A rule looks like " + JSON.stringify("Disallow: /private/") + ", and a comment starts with #.");
		}
	}

	if (next.text === before) fail("unchanged", "Nothing was changed.");

	if (blocksEverything(next.text) && payload.confirmBlockAll !== true) {
		fail("blocks-all", "These rules tell every search engine to stay out of your whole site.");
	}

	// The first edit keeps what the site had, word for word.
	if (site.robotsTxtEdited !== true) {
		site.robotsTxtSource = typeof site.robotsTxt === "string" ? site.robotsTxt : null;
	}
	site.robotsTxt = next.text === "" ? null : next.text + "\n";
	site.robotsTxtEdited = true;
	save();

	finish(answer(next.removed > 0 ? { removedSitemapLines: next.removed } : {}));

}


fail("invalid", "Unknown command: " + command);
`;
