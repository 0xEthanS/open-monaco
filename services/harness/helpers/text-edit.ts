// @/services/harness/helpers/text-edit.ts
//
// Injected helper: change one piece of a site's text directly, without the
// coding agent: an image's alt text, or the visible text of an element,
// edited from the card that follows a selection in the preview
// (bridge-script.ts).
//
// This script is NOT installed in the sandbox. runHelper() (steps/run-helper.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs alt  payload.json    an image's alt text
//   node helper.mjs text payload.json    the words an element shows
//
//   payload: {
//     current: the alt text the page shows now,
//     next:    the alt text wanted,
//     file, line: where the selected element comes from (a hint; optional),
//     editable, serverCode, protected: the path rules from config.ts
//   }
//
// It prints one JSON object on stdout:
//   { ok: true, file, line }
//   { ok: false, reason, error }   reason: "not-found" | "ambiguous" |
//                                          "special" | "unchanged" | "invalid"
//
// The rule is "exactly one place, or nothing". The page's alt text may be
// written on the tag, in a list in the same file, or in a content file, and
// the element's source line only says where the tag is. So the helper looks
// for the current text as a string in the site's editable files and changes
// it only when it is sure which one is meant: one match near the element's
// line, or one match in the whole site. Anything else is reported and left
// for the coding agent. Nothing is written unless that check passes.
//
// It only ever replaces the inside of a string, and writes the new text in
// that string's own escaping, so an edit cannot break the file's syntax.
//
// The request comes from the preview, which runs the site's own scripts, so
// it is not trusted to name any string it likes: this must not become a way
// to rewrite a link.
//   alt:  only a string that is an alt text, i.e. one that follows a name
//         with "alt" in it (alt="...", alt: "...", photoAlt: '...',
//         "imageAlt": "..."), or the alt part of a Markdown image.
//   text: only words between tags (<h2>words</h2>) or a string that is not
//         an attribute and not the value of a technical name (href, src,
//         url, id, className, ...). Text that looks like an address or a
//         path is refused outright, as what to find and as what to write.
//
// It uses only Node's built-in modules. Like the other in-sandbox scripts
// this is a String.raw template, so it can't contain backticks or a dollar
// sign followed by a brace (tests/unit/sandbox-scripts.test.ts parses it).




export const TEXT_EDIT_HELPER = String.raw`
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const root = process.cwd();
let payload = {};
try { payload = JSON.parse(readFileSync(process.argv[3], "utf8")); } catch (error) { payload = {}; }

function finish(value) {
	process.stdout.write(JSON.stringify(value));
	process.exit(0);
}
function fail(reason, error, extra) {
	finish(Object.assign({ ok: false, reason: reason, error: error }, extra || {}));
}

if (command !== "alt" && command !== "text") fail("invalid", "Unknown command: " + command);
const visible = command === "text";
const MAX_NEXT = visible ? 1000 : 300;

const current = typeof payload.current === "string" ? payload.current : "";
const next = typeof payload.next === "string" ? payload.next : "";
if (!current.trim()) fail("invalid", "There is no current text to look for.");
if (!next.trim() || /[\r\n]/.test(next) || next.length > MAX_NEXT) fail("invalid", "The new text must be one line of at most " + MAX_NEXT + " characters.");
if (current === next) fail("unchanged", "The text is already that.");

// An address, a path or a single technical-looking token is not "the words
// an element shows" as far as this helper is concerned.
function looksLikeCode(text) {
	const value = text.trim();
	if (/^(https?:|mailto:|tel:|www\.|\/|\.\/|\.\.\/|#)/i.test(value)) return true;
	return !/\s/.test(value) && /[\/\\@=_]|\.[a-z]{2,}$/i.test(value);
}
if (visible && looksLikeCode(current)) fail("not-found", "That text looks like an address or a code value, which is not changed from here.");
if (visible && looksLikeCode(next)) fail("special", "The new text looks like an address or a code value, which is not written from here.");


// ---------- Which files may be read and changed ----------
const EXTENSIONS = [".tsx", ".jsx", ".ts", ".js", ".mdx", ".md", ".json"];
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 6000;
const NEAR_LINES = 40;

const cleanList = function (list) {
	return (Array.isArray(list) ? list : []).filter(function (entry) { return typeof entry === "string" && entry; });
};
const editable = cleanList(payload.editable);
const serverCode = cleanList(payload.serverCode);
const protectedPaths = cleanList(payload.protected);

function isUnder(name, roots) {
	return roots.some(function (base) { return name === base || name.startsWith(base + "/"); });
}
function allowed(file) {
	return isUnder(file, editable) && !isUnder(file, serverCode) && !isUnder(file, protectedPaths)
		&& EXTENSIONS.indexOf(path.extname(file)) !== -1;
}

function listFiles() {
	const files = [];
	const walk = function (dir) {
		if (files.length >= MAX_FILES) return;
		let names = [];
		try { names = readdirSync(path.join(root, dir)); } catch (error) { return; }
		names.sort().forEach(function (name) {
			if (name === "node_modules" || name.startsWith(".")) return;
			const file = dir ? dir + "/" + name : name;
			let stats;
			try { stats = statSync(path.join(root, file)); } catch (error) { return; }
			if (stats.isDirectory()) {
				// Don't walk into a folder nothing under it could be changed in.
				if (isUnder(file, protectedPaths) || isUnder(file, serverCode)) return;
				walk(file);
			} else if (stats.isFile() && stats.size <= MAX_FILE_BYTES && allowed(file)) {
				files.push(file);
			}
		});
	};
	editable.forEach(function (base) { walk(base); });
	return files;
}


// ---------- The ways a string can be written ----------
const BACKTICK = String.fromCharCode(96);

function escapeJs(text, quote) {
	return text.split("\\").join("\\\\").split(quote).join("\\" + quote);
}
function escapeHtml(text) {
	return text.split("&").join("&amp;").split('"').join("&quot;");
}

// Every way the current text may appear in a file, each with how to write
// the new text in its place. null: the new text cannot be written safely
// in that form, so a match of that form is reported instead of changed.
function formsFor(file) {
	const extension = path.extname(file);
	if (extension === ".json") {
		const raw = JSON.stringify(current);
		return [{ raw: raw, write: function () { return JSON.stringify(next); } }];
	}
	const forms = [];
	const markup = extension === ".tsx" || extension === ".jsx" || extension === ".mdx";
	// "text": a JSX attribute when it follows "=" directly (alt="text"),
	// where HTML entities apply and backslashes do not; otherwise a
	// JavaScript string.
	forms.push({
		raw: '"' + escapeJs(current, '"') + '"',
		write: function (before) {
			if (markup && before === "=") return /[\\{}]/.test(next) ? null : '"' + escapeHtml(next) + '"';
			return JSON.stringify(next);
		},
	});
	const entities = '"' + escapeHtml(current) + '"';
	if (markup && entities !== forms[0].raw) {
		forms.push({
			raw: entities,
			write: function (before) {
				if (before !== "=") return null;
				return /[\\{}]/.test(next) ? null : '"' + escapeHtml(next) + '"';
			},
		});
	}
	forms.push({
		raw: "'" + escapeJs(current, "'") + "'",
		write: function (before) {
			if (markup && before === "=") return /[\\{}']/.test(next) ? null : '"' + escapeHtml(next) + '"';
			return JSON.stringify(next);
		},
	});
	// A template string with nothing computed in it.
	if (current.indexOf(BACKTICK) === -1 && current.indexOf("$") === -1) {
		forms.push({ raw: BACKTICK + current + BACKTICK, write: function () { return JSON.stringify(next); } });
	}
	// Markdown image: ![alt](src)
	if (extension === ".md" || extension === ".mdx") {
		forms.push({
			markdown: true,
			raw: "![" + current + "](",
			write: function () { return /[\[\]\\]/.test(next) ? null : "![" + next + "]("; },
		});
	}
	return forms;
}

function lineOf(text, index) {
	let line = 1;
	for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1;
	return line;
}

// Is the string that starts at index the value of something named "...alt..."?
// Looks at what comes before it on the same line: alt=  alt={  alt:  "alt":
// photoAlt =  image_alt:
const ALT_NAME = /(^|[^A-Za-z0-9_$])[A-Za-z0-9_$]*[aA][lL][tT][A-Za-z0-9_$]*["']?\s*[:=]\s*[{(]?\s*$/;
function isAltValue(text, index) {
	const lineStart = text.lastIndexOf("\n", index - 1) + 1;
	return ALT_NAME.test(text.slice(Math.max(lineStart, index - 120), index));
}

// Is the string that starts at index the value of a technical name, which
// is never the words an element shows?
const CODE_NAME = /(^|[^A-Za-z0-9_$])(href|src|srcSet|url|link|to|path|slug|id|key|class|className|type|rel|target|icon|variant|action|method|role|lang|locale|handle|import|from|require)["']?\s*[:=(]?\s*[{(]?\s*$/;
function isCodeValue(text, index) {
	const lineStart = text.lastIndexOf("\n", index - 1) + 1;
	return CODE_NAME.test(text.slice(Math.max(lineStart, index - 120), index));
}

function escapeRegex(text) {
	return text.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
}

// Words written between tags: <h2>Pick a time</h2>. In the file they may be
// spread over lines and indented, which the page shows as single spaces, so
// any run of white space matches any other. The white space around them is
// kept as it was.
function tagTextMatches(file, text) {
	const extension = path.extname(file);
	if (extension !== ".tsx" && extension !== ".jsx" && extension !== ".mdx") return [];
	const words = current.trim().split(/\s+/).map(escapeRegex);
	const pattern = new RegExp("(>\\s*)(" + words.join("\\s+") + ")(\\s*<)", "g");
	// Text with any of these needs wrapping to stay text: {"..."}.
	const written = /[{}<>&]/.test(next) ? "{" + JSON.stringify(next) + "}" : next;
	const found = [];
	let match;
	while ((match = pattern.exec(text)) !== null) {
		const index = match.index + match[1].length;
		found.push({ file: file, index: index, length: match[2].length, line: lineOf(text, index), replacement: written });
		pattern.lastIndex = match.index + match[1].length + match[2].length;
	}
	return found;
}

function matchesIn(file) {
	let text = "";
	try { text = readFileSync(path.join(root, file), "utf8"); } catch (error) { return []; }
	if (text.indexOf(current.trim().slice(0, 1)) === -1) return [];
	const found = visible ? tagTextMatches(file, text) : [];
	const taken = {};
	formsFor(file).forEach(function (form) {
		let from = 0;
		while (true) {
			const index = text.indexOf(form.raw, from);
			if (index === -1) break;
			from = index + form.raw.length;
			if (taken[index]) continue;
			if (visible) {
				// Not an attribute (title="...", aria-label="..."), not a
				// Markdown image's alt, not the value of a technical name.
				if (form.markdown || text.charAt(index - 1) === "=" || isCodeValue(text, index)) continue;
			} else if (!form.markdown && !isAltValue(text, index)) {
				continue;
			}
			taken[index] = true;
			found.push({
				file: file,
				index: index,
				length: form.raw.length,
				line: lineOf(text, index),
				replacement: form.write(index > 0 ? text.charAt(index - 1) : ""),
			});
		}
	});
	return found;
}


// ---------- Find it ----------
const files = listFiles();

// The element's own file, as react-grab names it: relative, absolute, or
// with a bundler prefix. Matched by its ending.
let hintFile = null;
if (typeof payload.file === "string" && payload.file) {
	const wanted = payload.file.split("\\").join("/").split("?")[0];
	const candidates = files.filter(function (file) { return wanted === file || wanted.endsWith("/" + file); });
	// The longest is the most specific ("app/about/page.tsx" over "page.tsx").
	candidates.sort(function (a, b) { return b.length - a.length; });
	hintFile = candidates[0] || null;
}
const hintLine = Number(payload.line) || 0;

let all = [];
files.forEach(function (file) { all = all.concat(matchesIn(file)); });

let chosen = null;
if (hintFile && hintLine) {
	const near = all.filter(function (match) {
		return match.file === hintFile && Math.abs(match.line - hintLine) <= NEAR_LINES;
	});
	if (near.length === 1) chosen = near[0];
}
if (!chosen) {
	if (all.length === 0) fail("not-found", "That text is not written anywhere in the site's editable files.");
	if (all.length > 1) {
		const where = [];
		all.forEach(function (match) { if (where.indexOf(match.file) === -1) where.push(match.file); });
		fail("ambiguous", "That text is written in " + all.length + " places.", { count: all.length, files: where.slice(0, 5) });
	}
	chosen = all[0];
}

if (chosen.replacement === null) {
	fail("special", "The new text has characters that cannot be written safely where this text lives.", { file: chosen.file, line: chosen.line });
}


// ---------- Change it ----------
const target = path.join(root, chosen.file);
const before = readFileSync(target, "utf8");
const after = before.slice(0, chosen.index) + chosen.replacement + before.slice(chosen.index + chosen.length);
if (path.extname(chosen.file) === ".json") {
	// A JSON file must still be JSON.
	try { JSON.parse(after); } catch (error) { fail("special", "The edit would have left " + chosen.file + " unreadable.", { file: chosen.file }); }
}
writeFileSync(target, after);
finish({ ok: true, file: chosen.file, line: chosen.line });
`;
