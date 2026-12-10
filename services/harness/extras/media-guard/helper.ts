// @/services/harness/extras/media-guard/helper.ts
//
// Injected helper: hold a site to the two rules about images that apply once
// its media is kept in the shared bucket and not in its repository.
//
//   1. No image file is ever added to the site's folders (public/ or
//      anywhere else). Git ignores every one on such a site, so a file put
//      there shows in the preview and is never published: a broken image on
//      the live site, with nothing to say why.
//   2. A page refers to an image by the site's own address
//      (/wp-content/uploads/x.jpg), never by the storage's address and never
//      as image data pasted into code.
//
// An upload path can keep both by construction. What the coding agent writes
// is only told to (HARNESS_SCOPE); this is the check that it did, run after
// every agent run and again before every Publish (enforceMediaRules in
// enforce.ts, beside it), next to restoreProtectedPaths. See README.md.
//
// This script is NOT installed in the sandbox. runHelper() (steps/run-helper.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs check payload.json
//     payload: { fix?: boolean, mediaHost?: string }
//     -> { ok: true, mode: "repo" }                      a site that keeps its images in its
//                                                        own folders: nothing is enforced
//     -> { ok: true, mode: "bucket",
//          removed:   [file, ...],                       media files that were in the working copy
//          rewritten: [{ file, count }, ...],            storage addresses turned into site addresses
//          blocked:   [{ file, what }, ...],             must not be published as it stands
//          warnings:  [{ file, what }, ...] }            worth telling the user; not a block
//
// What it looks at, and what it does about it (`fix` true; with `fix` false
// it reports the same things and changes nothing):
//
//   A media file git does not track, anywhere in the site   removed
//     (node_modules, .next and local-media are not looked in)
//   A media file newly added to git's index                  taken out and removed
//   The storage's address for this site, in a changed file   rewritten to the site's address
//   The storage's address for some other folder              blocked
//   Image data pasted into code (data:image/..., long)       blocked
//   An image address the site does not have                  warning
//   An image on another website, in app/ or components/      warning
//
// "In a changed file" means in lines added since the last publish
// (git diff HEAD), and the whole of a file that is new. An address that was
// already somewhere in the published site is not blamed on the change.
//
// The last two only warn because they have honest uses: a blog post may use
// a full address on another site, and a copied block can carry size variants
// the old site never had.
//
// A site is "bucket" when it has media-stored.json beside its route table
// ({ base, prefixes, files }, written by citrus-graft and kept by the Photos
// helper). The media file types are the same list citrus-graft's repo-check
// uses (services/migration/cli/lib/media-types.ts); a sandbox script cannot
// import, so it is written out here.
//
// It uses only Node's built-in modules and git. Like the other in-sandbox
// scripts this is a String.raw template, so it can't contain backticks or a
// dollar sign followed by a brace. After editing, write the string to a .mjs
// file and run node --check on it.



export const MEDIA_GUARD_HELPER = String.raw`
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const payloadFile = process.argv[3];
const root = process.cwd();

function finish(value) {
	const data = Buffer.from(JSON.stringify(value));
	let at = 0;
	while (at < data.length) {
		try {
			at += writeSync(1, data, at, data.length - at);
		} catch (error) {
			if (!error || error.code !== "EAGAIN") throw error;
		}
	}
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
function git(args) {
	return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

if (command !== "check") fail("Unknown command: " + command);

let input = {};
try {
	input = JSON.parse(readFileSync(payloadFile, "utf8")) || {};
} catch (error) {
	input = {};
}
const fix = input.fix === true;


// ---------- Does this site keep its media in the bucket? ----------
const config = readJson("harness.config.json", {}) || {};
const routesFile = (config.seo && config.seo.routesFile) || (config.blog && config.blog.routesFile) || "content/routes.json";
const contentDir = path.posix.dirname(String(routesFile).split(path.sep).join("/"));
const storedFile = contentDir + "/media-stored.json";
const storedData = readJson(storedFile, null);
if (!(storedData && typeof storedData.base === "string" && storedData.base && Array.isArray(storedData.files))) {
	finish({ ok: true, mode: "repo" });
}

const stored = {};
storedData.files.forEach(function (address) {
	if (typeof address === "string") stored[address] = true;
});

// The storage's host, and this site's folder in it.
let baseHost = "";
let baseFolder = "";
try {
	const base = new URL(storedData.base);
	baseHost = base.host.toLowerCase();
	baseFolder = base.pathname.replace(/^\/+|\/+$/g, "");
} catch (error) {
	baseHost = "";
}
const hosts = {};
if (baseHost) hosts[baseHost] = true;
const givenHost = typeof input.mediaHost === "string" ? input.mediaHost.trim().toLowerCase() : "";
if (/^[a-z0-9.-]+(:\d+)?$/.test(givenHost)) hosts[givenHost] = true;

// The site's own address on the web: an image there is the site's own.
const site = readJson((config.blog && config.blog.siteFile) || contentDir + "/site.json", {}) || {};
let ownHost = "";
try {
	ownHost = new URL(String(site.origin || "")).host.toLowerCase();
} catch (error) {
	ownHost = "";
}


// ---------- What counts as a media file ----------
const MEDIA = [
	"jpg", "jpeg", "png", "gif", "webp", "avif", "svg", "ico", "bmp", "tif", "tiff", "heic", "heif", "jfif", "psd", "ai", "eps",
	"mp4", "m4v", "webm", "mov", "avi", "mkv", "ogv", "mp3", "wav", "ogg", "m4a", "flac",
	"woff", "woff2", "ttf", "otf", "eot",
];
const PICTURES = ["jpg", "jpeg", "png", "gif", "webp", "avif", "svg", "ico", "bmp", "tif", "tiff", "heic", "heif", "jfif"];
const mediaFile = new RegExp("\\.(" + MEDIA.join("|") + ")$", "i");

function inside(file) {
	const full = path.resolve(root, file);
	return full.startsWith(root + path.sep);
}
function listed(text) {
	return text.split("\0").filter(Boolean);
}


// ---------- 1. Media files in the working copy ----------
const removed = [];
const blocked = [];
const warnings = [];

// Untracked ones, ignored or not. The three folders are never the site's own
// pages: installed packages, the build, and a working machine's copy of the
// media.
let untracked = [];
try {
	untracked = listed(git(["ls-files", "-z", "--others", "--", ".", ":(exclude)node_modules", ":(exclude).next", ":(exclude)local-media"]));
} catch (error) {
	fail("The site's files could not be listed.");
}
// Ones newly added to git's index (forced past the ignore rules).
let added = [];
try {
	added = listed(git(["diff", "--cached", "-z", "--name-only", "--diff-filter=A", "HEAD"]));
} catch (error) {
	added = [];
}

const strays = untracked.filter(function (file) { return mediaFile.test(file) && inside(file); });
const staged = added.filter(function (file) { return mediaFile.test(file) && inside(file); });

strays.concat(staged).forEach(function (file) {
	if (removed.indexOf(file) !== -1) return;
	if (fix) {
		try {
			if (staged.indexOf(file) !== -1) git(["rm", "-q", "-f", "--cached", "--", file]);
		} catch (error) {
			// Not in the index after all.
		}
		try {
			rmSync(path.join(root, file), { force: true });
		} catch (error) {
			blocked.push({ file: file, what: "an image file that could not be removed from the site's folders" });
			return;
		}
	} else {
		blocked.push({ file: file, what: "an image file in the site's folders; the site's images are kept in its media storage" });
		return;
	}
	removed.push(file);
});


// ---------- 2. What changed files now say ----------
// The record of the site's media is addresses by design.
const recordFiles = {};
recordFiles[storedFile] = true;
recordFiles[contentDir + "/media.json"] = true;
recordFiles[contentDir + "/media-albums.json"] = true;
if (config.media && typeof config.media.file === "string") recordFiles[config.media.file] = true;
if (config.media && typeof config.media.albumsFile === "string") recordFiles[config.media.albumsFile] = true;

function skipped(file) {
	return recordFiles[file] === true || mediaFile.test(file) || /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(file);
}

// file -> the lines added to it since the last publish.
const addedLines = {};
let diff = "";
try {
	diff = git(["diff", "HEAD", "--no-color", "--no-ext-diff", "-U0"]);
} catch (error) {
	fail("The site's changes could not be read.");
}
let current = "";
diff.split("\n").forEach(function (line) {
	if (line.startsWith("+++ ")) {
		const name = line.slice(4).trim();
		current = name === "/dev/null" ? "" : name.replace(/^b\//, "").replace(/^"|"$/g, "");
		return;
	}
	if (line.startsWith("--- ") || line.startsWith("diff --git") || !current) return;
	if (line.startsWith("+")) {
		(addedLines[current] = addedLines[current] || []).push(line.slice(1));
	}
});
// A new file git does not track yet is added lines from top to bottom.
let fresh = [];
try {
	fresh = listed(git(["ls-files", "-z", "--others", "--exclude-standard"]));
} catch (error) {
	fresh = [];
}
fresh.forEach(function (file) {
	if (!inside(file) || addedLines[file]) return;
	try {
		if (statSync(path.join(root, file)).size > 2 * 1024 * 1024) return;
		const text = readFileSync(path.join(root, file), "utf8");
		if (text.indexOf("\u0000") !== -1) return;
		addedLines[file] = text.split("\n");
	} catch (error) {
		// Unreadable: nothing to say about it.
	}
});

function escape(value) {
	return value.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
}

// Was this address already somewhere in the published site?
const published = {};
function inPublished(address) {
	if (published[address] !== undefined) return published[address];
	let found = false;
	try {
		git(["grep", "-q", "-F", "-e", address, "HEAD", "--", ".", ":(exclude)" + storedFile]);
		found = true;
	} catch (error) {
		found = false;
	}
	published[address] = found;
	return found;
}
function siteHas(address) {
	if (stored[address] === true) return true;
	try {
		const plain = decodeURIComponent(address);
		if (stored[plain] === true) return true;
		if (existsSync(path.join(root, "public", plain))) return true;
	} catch (error) {
		// Not an encoded address.
	}
	return inPublished(address);
}

const hostList = Object.keys(hosts);
const storageAddress = hostList.length > 0
	? new RegExp("(?:https?:)?//(?:" + hostList.map(escape).join("|") + ")(/[^\"'()\\s<>]*)?", "gi")
	: null;
const pastedImage = /data:image\/[^"')\s]{1400,}/i;
const siteAddress = new RegExp("(^|[\"'(=\\s,])(/(?!/|_next/)[^\"'()\\s<>,?#]*\\.(?:" + PICTURES.join("|") + "))(?=$|[\"')\\s<>,?#])", "gi");
const outsideAddress = new RegExp("https?://([a-z0-9.-]+)(?::\\d+)?/[^\"'()\\s<>]*\\.(?:" + PICTURES.join("|") + ")(?=$|[\"')\\s<>?#])", "gi");

const rewritten = [];
const seenWarning = {};
function warn(file, what) {
	const key = file + "|" + what;
	if (seenWarning[key] || warnings.length >= 40) return;
	seenWarning[key] = true;
	warnings.push({ file: file, what: what });
}

Object.keys(addedLines).forEach(function (file) {
	if (skipped(file) || !inside(file)) return;
	const lines = addedLines[file];
	const text = lines.join("\n");

	// The storage's own address.
	if (storageAddress) {
		const ours = "/" + baseFolder + "/";
		let count = 0;
		let elsewhere = false;
		let match;
		storageAddress.lastIndex = 0;
		while ((match = storageAddress.exec(text)) !== null) {
			const rest = match[1] || "";
			if (baseFolder && rest.startsWith(ours)) count += 1;
			else elsewhere = true;
		}
		if (count > 0) {
			if (fix) {
				// Every one in the file: "https://storage/this-site/wp-content/x.jpg"
				// becomes "/wp-content/x.jpg", the address the site serves it at.
				const whole = new RegExp("(?:https?:)?//(?:" + hostList.map(escape).join("|") + ")/" + escape(baseFolder) + "/", "gi");
				try {
					const before = readFileSync(path.join(root, file), "utf8");
					const after = before.replace(whole, "/");
					if (after !== before) {
						writeFileSync(path.join(root, file), after);
						rewritten.push({ file: file, count: count });
					}
				} catch (error) {
					blocked.push({ file: file, what: "the media storage's address, written into the file; it could not be changed to the site's own address" });
				}
			} else {
				blocked.push({ file: file, what: "the media storage's address, written into the file; a page uses an image by the site's own address" });
			}
		}
		if (elsewhere) {
			blocked.push({ file: file, what: "an address in the media storage that is not this site's" });
		}
	}

	// An image pasted in as data.
	if (lines.some(function (line) { return pastedImage.test(line); })) {
		blocked.push({ file: file, what: "an image pasted into the file as data; an image has to be one of the site's photos, used by its address" });
	}

	// An address on this site that the site does not have.
	let found;
	siteAddress.lastIndex = 0;
	const asked = {};
	while ((found = siteAddress.exec(text)) !== null) {
		const address = found[2];
		if (asked[address]) continue;
		asked[address] = true;
		if (Object.keys(asked).length > 200) break;
		if (!siteHas(address)) warn(file, "uses " + address + ", which is not one of the site's images, so it would show as a broken picture");
	}

	// An image kept on another website, in a page or a component.
	if (/^(app|components)\//.test(file)) {
		outsideAddress.lastIndex = 0;
		while ((found = outsideAddress.exec(text)) !== null) {
			const host = found[1].toLowerCase();
			if (hosts[host] === true || (ownHost && host === ownHost)) continue;
			warn(file, "uses an image kept on another website (" + host + ")");
		}
	}
});

finish({ ok: true, mode: "bucket", removed: removed, rewritten: rewritten, blocked: blocked, warnings: warnings });
`;
