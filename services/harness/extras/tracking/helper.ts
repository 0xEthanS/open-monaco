// @/services/harness/extras/tracking/helper.ts
//
// Injected helper: read and change the Google tags a site loads (Google
// Analytics, Google Ads, Google Tag Manager) and its Google Search Console
// verification codes, from the "Google" dialog on a site's dashboard page.
//
// This script is NOT installed in the sandbox. runHelper() (steps/run-helper.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs info                 the IDs the site loads now
//   node helper.mjs set  payload.json    replace them
//
//   payload: { googleTags: ["G-XXXXXXXXXX", ...], tagManagers: ["GTM-XXXXXXX", ...],
//              siteVerification: ["AbCdEf...", ...] }
//   A list left out of the payload is kept as the site has it.
//
// It prints one JSON object on stdout:
//   { ok: true, googleTags, tagManagers, siteVerification }
//   { ok: false, error }
//
// The only thing the site keeps is its own settings: harness.config.json
// names the file the IDs live in ("tracking": { "file": "content/tracking.json" }),
// and the site's own service (services/google-tag/index.ts) reads that file. A
// site with no "tracking" section has no support for this and answers
// { ok: false }.
//
// Only IDs are ever written, never a script. An ID has to have the shape of
// a Google one, and the same shapes are checked again by the site before it
// loads anything, so this cannot be used to put other code on a site:
//   googleTags    G-, GT-, AW- or DC- followed by letters and digits
//   tagManagers   GTM- followed by letters and digits
//   siteVerification
//                 the content of Google's <meta name="google-site-verification">
//                 tag: 20 to 100 letters, digits, "-" and "_". The site writes
//                 the tag around it; a whole tag is refused here.
// The file it writes must be a .json file inside content/, whatever the
// site's settings say.
//
// It uses only Node's built-in modules. Like the other in-sandbox scripts
// this is a String.raw template, so it can't contain backticks or a dollar
// sign followed by a brace (tests/unit/sandbox-scripts.test.ts parses it).




export const TRACKING_HELPER = String.raw`
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const payloadFile = process.argv[3];
const root = process.cwd();

const GOOGLE_TAG = /^(G|GT|AW|DC)-[A-Z0-9]{4,20}$/;
const TAG_MANAGER = /^GTM-[A-Z0-9]{4,12}$/;
const VERIFICATION = /^[A-Za-z0-9_-]{20,100}$/;
const MOST = 10;

function finish(value) {
	process.stdout.write(JSON.stringify(value));
	process.exit(0);
}
function fail(error) {
	finish({ ok: false, error: error });
}
function readJson(file, fallback) {
	try {
		return JSON.parse(readFileSync(path.join(root, file), "utf8"));
	} catch (error) {
		return fallback;
	}
}


// ---------- The site's own settings ----------
const config = readJson("harness.config.json", null);
if (!config) fail("This site is not set up for Google tags yet.");
if (config.version !== 1) fail("This site's harness.config.json is version " + config.version + "; this helper understands version 1.");
const tracking = config.tracking;
if (!tracking || typeof tracking.file !== "string") fail("This site is not set up for Google tags yet.");

// A plain path to a .json file inside content/, and nothing else.
const file = tracking.file;
if (!/^content\/[\w.-]+(\/[\w.-]+)*\.json$/.test(file) || file.split("/").includes("..")) {
	fail("This site's settings name a file for its Google tags that is not inside its content folder.");
}


// Keep only what has the shape of an ID; a file edited by hand may hold anything.
function stored(value, shape) {
	if (!Array.isArray(value)) return [];
	const ids = [];
	for (const id of value) {
		if (typeof id === "string" && shape.test(id) && !ids.includes(id) && ids.length < MOST) ids.push(id);
	}
	return ids;
}

// What was asked for: every entry has to be right, or nothing is written.
function wanted(value, shape, what, keepCase) {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) fail("The list of " + what + " is not a list.");
	if (value.length > MOST) fail("A site can have at most " + MOST + " " + what + ".");
	const ids = [];
	for (const entry of value) {
		// IDs are upper case; a verification code is exact as Google gave it.
		const typed = typeof entry === "string" ? entry.trim() : "";
		const id = keepCase ? typed : typed.toUpperCase();
		if (!shape.test(id)) {
			fail(JSON.stringify(String(entry).slice(0, 40)) + " is not one of the " + what + " Google gives out.");
		}
		if (ids.includes(id)) fail(id + " is in the list twice.");
		ids.push(id);
	}
	return ids;
}


if (command === "info") {
	const current = readJson(file, {});
	finish({
		ok: true,
		googleTags: stored(current && current.googleTags, GOOGLE_TAG),
		tagManagers: stored(current && current.tagManagers, TAG_MANAGER),
		siteVerification: stored(current && current.siteVerification, VERIFICATION),
	});
}


if (command === "set") {
	let payload = null;
	try { payload = JSON.parse(readFileSync(payloadFile, "utf8")); } catch (error) { payload = null; }
	if (!payload || typeof payload !== "object") fail("Nothing to save.");

	// A list the request leaves out stays as the site has it: an older page,
	// or a caller that only knows about tags, must not wipe the rest.
	const current = readJson(file, {}) || {};
	const googleTags = payload.googleTags === undefined
		? stored(current.googleTags, GOOGLE_TAG)
		: wanted(payload.googleTags, GOOGLE_TAG, "Google tag IDs (G-, GT-, AW- or DC-)");
	const tagManagers = payload.tagManagers === undefined
		? stored(current.tagManagers, TAG_MANAGER)
		: wanted(payload.tagManagers, TAG_MANAGER, "Google Tag Manager IDs (GTM-)");
	const siteVerification = payload.siteVerification === undefined
		? stored(current.siteVerification, VERIFICATION)
		: wanted(payload.siteVerification, VERIFICATION, "Search Console verification codes", true);

	const next = { googleTags: googleTags, tagManagers: tagManagers, siteVerification: siteVerification };
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), JSON.stringify(next, null, 2) + "\n");
	finish(Object.assign({ ok: true }, next));
}


fail("Unknown command: " + command);
`;
