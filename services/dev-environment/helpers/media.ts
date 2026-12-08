// @/services/dev-environment/helpers/media.ts
//
// Injected helper: read a site's photos, and record a newly uploaded one,
// for the "Photos" page on a site's dashboard (/dashboard/media).
//
// This script is NOT installed in the sandbox. runHelper() (index.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again.
//
//   node helper.mjs list payload.json    one page of the site's images
//     payload: { search?: string, offset?: number, limit?: number, scope?: "site" | "all",
//                everything?: boolean }
//     ("everything" with scope "site": the whole list in one answer, for
//      the server's cache; the page then searches and pages in the browser.)
//     -> { ok: true, origin, total, offset, hasMore, counts: { site, all },
//          items: [{ id, path, thumb, alt, title, width, height, bytes, mime, missing, file }] }
//
//   Uploading is two steps, with the files written in between by the caller
//   (uploadSiteMedia in index.ts; this script never receives a file):
//
//   node helper.mjs plan payload.json    where a new photo will go
//     payload: { name, mime, thumb?: { width, height } }
//     -> { ok: true, path, file, thumb: { path, file } | null,
//          storage: "bucket" | "repo", folder, base }
//        A free address in the site's uploads folder, from the file's own
//        name (tidied), and one for its small version. Nothing is written.
//
//   node helper.mjs add payload.json     record a photo whose files are in place
//     payload: { path, thumb?: { path }, alt, title?, width, height, bytes, mime }
//       (`bytes` is only read for a photo in the bucket; see below)
//     -> { ok: true, id, path, files: [...] }
//        Adds the photo to the site's record. It checks the files are really
//        there, inside the uploads folder, and that the address is not taken.
//
//   node helper.mjs album payload.json   change the site's photo albums
//     payload: { action: "create", name }
//              { action: "rename", id, name }
//              { action: "delete", id }
//              { action: "add" | "remove", id, photos: [address, ...] }
//     -> { ok: true, albums, changed, label }
//        `label` says what happened, for the undo step. `changed` is false
//        when nothing had to be written (photos already in the album, say).
//
// Every answer is one JSON object on stdout; a refusal is { ok: false, error, field? }.
//
// Albums: a way for the site's owner to group photos (a photo can be in
// several). They are the owner's own sorting, kept in a small file of their
// own beside the record (content/media-albums.json, or
// "media": { "albumsFile": ... }):
//   { "version": 1, "albums": [{ "id": "a3", "name": "Kitchens", "photos": ["/wp-content/uploads/x.jpg"] }] }
// The record itself is never touched by an album change. "list" returns the
// albums with every answer, so the page has them without asking again.
//
// Where the list comes from: a migrated site keeps a record of every file
// its old media library had in content/media.json (address, alt text,
// title, size, and the smaller versions WordPress made of it). That file is
// megabytes long on a real site, so it is never sent anywhere whole: this
// script picks out the images, searches them, and returns one page with
// only what the grid shows.
//
// harness.config.json can name the file ("media": { "file": "content/media.json" }).
// Until the migration tool writes that section, the file is looked for next
// to the site's route table. A site without one answers { ok: false }.
//
// The record lists every file the old media library had, but a migration
// only copies the files the site uses, so most records can have no file in
// the site (1,707 of 2,244 on the first site looked at). Those only show
// while the old website still serves them, and using one on a page would
// give a broken image. So `scope` is "site" unless "all" is asked for: only
// images whose file the site has: in its public folder, or, once its media
// has moved to the shared bucket, listed in media-stored.json beside the
// record (the migration tool writes that list). `counts` gives both
// totals, before the search, for the filter's two labels. `missing` is true
// for a record with no file.
//
// `thumb` is a small version of the image (WordPress's "medium", about
// 300px, for choice), so the grid never loads full-size photos. For an
// image on the site it is a version whose file the site has, falling back
// to the image itself.
//
// Where a photo's files go ("storage" in the plan's answer). A site either
// keeps its media in its own public folder ("repo") or in the shared media
// bucket ("bucket"): the second when it has media-stored.json beside the
// record, which citrus-graft writes when it moves a site's media out
// (`migrate media-upload`). Such a site's .gitignore refuses every image, so
// a photo written into its public folder would show in the preview and
// never be published. For those sites the caller stores the files in the
// bucket itself (the keys never enter a sandbox) under `folder`, and "add"
// records the photo here and in media-stored.json without looking for a
// file: it takes the caller's word for `bytes`. Everything else is the same.
//
// Where uploads go: the folder most of the site's existing images are in
// (/wp-content/uploads on a migrated site), or "media": { "uploadsDir": ... }
// in harness.config.json, or /uploads for a site with no images yet. Always
// inside the site's public folder.
//
// The record is megabytes of JSON that someone else formats, so "add" does
// not parse and rewrite it: the new entry is put in as text before the
// closing bracket, in the file's own indentation. The change is then a few
// lines, not the whole file.
//
// It uses only Node's built-in modules. Like the other in-sandbox scripts
// this is a String.raw template, so it can't contain backticks or a dollar
// sign followed by a brace. After editing, write the string to a .mjs file
// and run node --check on it.




export const MEDIA_HELPER = String.raw`
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const payloadFile = process.argv[3];
const root = process.cwd();

const MOST_PER_PAGE = 120;
// The most the "everything" answer holds (see list).
const MOST_AT_ONCE = 5000;

// The answer is written in full before the script ends. process.stdout.write
// followed by process.exit cut a long answer off at 64 KB (what a pipe holds):
// the whole list of a site's photos is longer than that.
function finish(value) {
	const data = Buffer.from(JSON.stringify(value));
	let at = 0;
	while (at < data.length) {
		try {
			at += writeSync(1, data, at, data.length - at);
		} catch (error) {
			// The reader is behind: try again.
			if (!error || error.code !== "EAGAIN") throw error;
		}
	}
	process.exit(0);
}
function fail(error, field) {
	finish({ ok: false, error: error, field: field || null });
}
function readJson(file, fallback) {
	try {
		return JSON.parse(readFileSync(path.join(root, file), "utf8"));
	} catch (error) {
		return fallback;
	}
}
function text(value) {
	return typeof value === "string" ? value.trim() : "";
}


// ---------- The site's own settings ----------
const config = readJson("harness.config.json", null);
if (!config) fail("This site has no harness.config.json, so its photos cannot be listed yet.");

// The folder the site's content lives in: wherever its route table is.
const routesFile = (config.seo && config.seo.routesFile) || (config.blog && config.blog.routesFile) || "content/routes.json";
const contentDir = path.dirname(routesFile);

// Inside the site's folder, a .json file, whatever the settings say.
const wantedFile = text(config.media && config.media.file) || contentDir + "/media.json";
const mediaFile = path.normalize(wantedFile);
if (path.isAbsolute(mediaFile) || mediaFile.startsWith("..") || !mediaFile.endsWith(".json")) {
	fail("This site's photo list is not somewhere it can be read from.");
}

const media = readJson(mediaFile, null);
if (!Array.isArray(media)) fail("This site has no photo list (" + mediaFile + ").");

const siteFile = (config.blog && config.blog.siteFile) || contentDir + "/site.json";
const site = readJson(siteFile, {}) || {};

if (["list", "plan", "add", "album"].indexOf(command) === -1) fail("Unknown command: " + command);


// ---------- What was sent ----------
let input = {};
try {
	input = JSON.parse(readFileSync(payloadFile, "utf8")) || {};
} catch (error) {
	input = {};
}

// An address on this site, and nothing else.
function local(value) {
	const address = text(value);
	return address.startsWith("/") && !address.startsWith("//") && address.indexOf("..") === -1 ? address : "";
}

function onDisk(address) {
	try {
		return Boolean(address) && existsSync(path.join(root, "public", decodeURIComponent(address)));
	} catch (error) {
		return false;
	}
}

// Files that have left the repository for the shared bucket: the migration
// tool lists them in media-stored.json, beside the record, once they are
// there. The site still serves each one at its own address.
const storedFile = contentDir + "/media-stored.json";
const storedData = readJson(storedFile, null);
// A site whose media is in the bucket: new photos go there too, never into
// the site's own folders (see "Where a photo's files go", above).
const inBucket = Boolean(storedData && typeof storedData.base === "string" && storedData.base && Array.isArray(storedData.files));
const stored = {};
(inBucket ? storedData.files : []).forEach(function (address) {
	if (typeof address === "string") stored[address] = true;
});
// The site's folder in the bucket: the last part of the address it is served from.
const bucketFolder = inBucket ? storedData.base.replace(/\/+$/, "").split("/").pop() : "";

// Does the site have this file: in its public folder, or in the bucket?
function have(address) {
	if (!address) return false;
	if (stored[address] === true) return true;
	try {
		if (stored[decodeURIComponent(address)] === true) return true;
	} catch (error) {
		// Not an encoded address.
	}
	return onDisk(address);
}

// citrus-graft keeps a copy of this rule and of have() (its harness-check
// command), to say how many photos this page will list: change both together.
const everyImage = media.filter(function (entry) {
	return entry && typeof entry === "object" && text(entry.mime).indexOf("image/") === 0 && local(entry.path);
});


// ---------- Albums ----------
const MOST_ALBUMS = 100;
const MOST_ALBUM_NAME = 60;

const wantedAlbumsFile = text(config.media && config.media.albumsFile) || path.posix.dirname(mediaFile.split(path.sep).join("/")) + "/media-albums.json";
const albumsFile = path.normalize(wantedAlbumsFile);
if (path.isAbsolute(albumsFile) || albumsFile.startsWith("..") || !albumsFile.endsWith(".json")) {
	fail("This site's albums are not somewhere they can be kept.");
}

// The albums as the file has them, with anything malformed left out.
function readAlbums() {
	const data = readJson(albumsFile, null);
	const list = data && Array.isArray(data.albums) ? data.albums : [];
	const seen = {};
	return list
		.filter(function (album) { return album && typeof album === "object" && text(album.id) && text(album.name) && !seen[text(album.id)] && (seen[text(album.id)] = true); })
		.map(function (album) {
			const photos = [];
			(Array.isArray(album.photos) ? album.photos : []).forEach(function (address) {
				const clean = local(address);
				if (clean && photos.indexOf(clean) === -1) photos.push(clean);
			});
			return { id: text(album.id), name: text(album.name), photos: photos };
		});
}

if (command === "album") {
	const albums = readAlbums();
	const action = text(input.action);
	const find = function () {
		const album = albums.find(function (candidate) { return candidate.id === text(input.id); });
		if (!album) fail("That album no longer exists.", "id");
		return album;
	};
	const cleanName = function () {
		const name = text(input.name).replace(/\s+/g, " ").slice(0, MOST_ALBUM_NAME);
		if (!name) fail("Give the album a name.", "name");
		const clash = albums.find(function (candidate) { return candidate.name.toLowerCase() === name.toLowerCase() && candidate.id !== text(input.id); });
		if (clash) fail("There is already an album called " + clash.name + ".", "name");
		return name;
	};
	// Only photos the record knows, so an album never holds a made-up address.
	const known = {};
	everyImage.forEach(function (entry) { known[local(entry.path)] = true; });
	const wantedPhotos = function () {
		const list = [];
		(Array.isArray(input.photos) ? input.photos : []).forEach(function (address) {
			const clean = local(address);
			if (clean && known[clean] && list.indexOf(clean) === -1) list.push(clean);
		});
		if (list.length === 0) fail("Choose at least one photo.", "photos");
		return list;
	};
	const several = function (count) { return count === 1 ? "1 photo" : count + " photos"; };

	let label = "";
	let changed = true;

	if (action === "create") {
		if (albums.length >= MOST_ALBUMS) fail("A site can have " + MOST_ALBUMS + " albums at most.", "name");
		const name = cleanName();
		// a1, a2, a3... never reused while the album exists.
		const next = albums.reduce(function (max, album) { return Math.max(max, Number(String(album.id).replace(/^a/, "")) || 0); }, 0) + 1;
		albums.push({ id: "a" + next, name: name, photos: [] });
		label = "New album: " + name;
	} else if (action === "rename") {
		const album = find();
		const name = cleanName();
		changed = album.name !== name;
		label = "Renamed album: " + album.name + " to " + name;
		album.name = name;
	} else if (action === "delete") {
		const album = find();
		albums.splice(albums.indexOf(album), 1);
		label = "Deleted album: " + album.name;
	} else if (action === "add") {
		const album = find();
		const added = wantedPhotos().filter(function (address) { return album.photos.indexOf(address) === -1; });
		album.photos = album.photos.concat(added);
		changed = added.length > 0;
		label = "Added " + several(added.length) + " to album: " + album.name;
	} else if (action === "remove") {
		const album = find();
		const wanted = wantedPhotos();
		const kept = album.photos.filter(function (address) { return wanted.indexOf(address) === -1; });
		changed = kept.length !== album.photos.length;
		label = "Removed " + several(album.photos.length - kept.length) + " from album: " + album.name;
		album.photos = kept;
	} else {
		fail("Unknown album change: " + action);
	}

	if (changed) {
		mkdirSync(path.dirname(path.join(root, albumsFile)), { recursive: true });
		writeFileSync(path.join(root, albumsFile), JSON.stringify({ version: 1, albums: albums }, null, 2) + "\n");
	}
	finish({ ok: true, albums: albums, changed: changed, label: label, file: albumsFile.split(path.sep).join("/") });
}


// ---------- plan, add: a new photo ----------
const EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

// The folder new photos go in: named in the settings, or where most of the
// site's images already are.
function uploadsDir() {
	const named = local(config.media && config.media.uploadsDir).replace(/\/+$/, "");
	if (named) return named;
	const tally = {};
	let best = "";
	everyImage.forEach(function (entry) {
		const dir = path.posix.dirname(local(entry.path));
		tally[dir] = (tally[dir] || 0) + 1;
		if (!best || tally[dir] > tally[best]) best = dir;
	});
	return best && best !== "/" ? best : "/uploads";
}

function taken(address) {
	return have(address) || media.some(function (entry) { return entry && entry.path === address; });
}

if (command === "plan") {
	const extension = EXTENSIONS[text(input.mime)];
	if (!extension) fail("Photos have to be JPEG, PNG or WebP images.", "file");

	// The file's own name, tidied: letters, digits and dashes.
	const base = text(input.name).replace(/\.[A-Za-z0-9]+$/, "")
		.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
		.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "") || "photo";

	const dir = uploadsDir();
	const small = input.thumb && Number(input.thumb.width) > 0 && Number(input.thumb.height) > 0
		? "-" + Math.round(Number(input.thumb.width)) + "x" + Math.round(Number(input.thumb.height))
		: "";

	// The first name nothing has: photo.jpg, photo-2.jpg, photo-3.jpg...
	let name = base;
	for (let number = 2; number < 1000; number += 1) {
		const address = dir + "/" + name + "." + extension;
		const smallAddress = small ? dir + "/" + name + small + "." + extension : "";
		if (!taken(address) && !(smallAddress && taken(smallAddress))) break;
		name = base + "-" + number;
	}
	const address = dir + "/" + name + "." + extension;
	const smallAddress = small ? dir + "/" + name + small + "." + extension : "";

	finish({
		ok: true,
		path: address,
		file: "public" + address,
		thumb: smallAddress ? { path: smallAddress, file: "public" + smallAddress } : null,
		// Where the caller has to put the files: "bucket" (the shared media
		// bucket, under this folder) or "repo" (the site's public folder).
		storage: inBucket ? "bucket" : "repo",
		folder: bucketFolder,
		base: inBucket ? storedData.base.replace(/\/+$/, "") : "",
	});
}

if (command === "add") {
	const dir = uploadsDir();
	const inUploads = function (address) {
		return Boolean(address) && path.posix.dirname(address) === dir && /^[a-z0-9][a-z0-9-]*\.(jpg|png|webp)$/.test(path.posix.basename(address));
	};

	const address = local(input.path);
	if (!inUploads(address)) fail("That is not somewhere a photo can be added.", "file");
	if (!EXTENSIONS[text(input.mime)]) fail("Photos have to be JPEG, PNG or WebP images.", "file");
	// In the bucket there is no file here to look for: the caller stored it
	// and says how large it was. In the site's own folder, it has to be there.
	if (!inBucket && !onDisk(address)) fail("The photo's file did not arrive. Try again.", "file");
	if (inBucket && stored[address] === true) fail("A photo with that address already exists.", "file");
	if (media.some(function (entry) { return entry && entry.path === address; })) fail("A photo with that address already exists.", "file");

	const small = input.thumb ? local(input.thumb.path) : "";
	if (small && (!inUploads(small) || (!inBucket && !onDisk(small)))) fail("The photo's small version did not arrive. Try again.", "file");

	const storedBytes = Math.round(Number(input.bytes));
	if (inBucket && !(storedBytes > 0 && storedBytes <= 50 * 1024 * 1024)) fail("The photo's file did not arrive. Try again.", "file");

	const alt = text(input.alt).replace(/\s+/g, " ").slice(0, 300);
	if (!alt) fail("Describe the photo (alt text).", "alt");
	const width = Math.round(Number(input.width));
	const height = Math.round(Number(input.height));
	if (!(width > 0 && width <= 20000 && height > 0 && height <= 20000)) fail("The photo's size could not be read.", "file");

	const entry = {
		id: media.reduce(function (max, existing) { return Math.max(max, Number(existing && existing.id) || 0); }, 0) + 1,
		path: address,
		alt: alt,
		mime: text(input.mime),
		title: text(input.title).replace(/\s+/g, " ").slice(0, 200),
		caption: "",
		width: width,
		height: height,
		// What is really on disk, not what was claimed; for a photo in the
		// bucket, what the caller stored.
		bytes: inBucket ? storedBytes : statSync(path.join(root, "public", decodeURIComponent(address))).size,
		sizes: small ? { medium: small, full: address } : { full: address },
	};

	// Put in as text, before the closing bracket, in the file's own
	// indentation (see the top of this file).
	const raw = readFileSync(path.join(root, mediaFile), "utf8");
	const end = raw.lastIndexOf("]");
	if (end === -1) fail("The site's photo list could not be changed.");
	const indentMatch = /\n([ \t]+)\{/.exec(raw);
	const pretty = raw.indexOf("\n") !== -1 && Boolean(indentMatch);
	const before = raw.slice(0, end).replace(/\s+$/, "");
	const empty = before.endsWith("[");
	let written;
	if (pretty) {
		const indent = indentMatch[1];
		const block = JSON.stringify(entry, null, indent).split("\n").map(function (line) { return indent + line; }).join("\n");
		written = before + (empty ? "" : ",") + "\n" + block + "\n" + raw.slice(end);
	} else {
		written = before + (empty ? "" : ",") + JSON.stringify(entry) + raw.slice(end);
	}
	// It has to still be the list, with the new photo last.
	let check = null;
	try {
		check = JSON.parse(written);
	} catch (error) {
		check = null;
	}
	if (!Array.isArray(check) || check.length !== media.length + 1 || check[check.length - 1].path !== address) {
		fail("The site's photo list could not be changed.");
	}
	// The list of what is in the bucket, worked out before anything is
	// written, so the two files change together or not at all.
	let storedWritten = null;
	if (inBucket) {
		const added = [address].concat(small ? [small] : []);
		const storedRaw = readFileSync(path.join(root, storedFile), "utf8");
		const storedEnd = storedRaw.lastIndexOf("]");
		const itemIndent = /\n([ \t]+)"\//.exec(storedRaw);
		// As text, after the last address, in the file's own indentation:
		// the file lists thousands of addresses and the change is two lines.
		if (storedEnd !== -1 && itemIndent && storedData.files.length > 0) {
			const head = storedRaw.slice(0, storedEnd).replace(/\s+$/, "");
			storedWritten = head + added.map(function (item) { return ",\n" + itemIndent[1] + JSON.stringify(item); }).join("") + "\n" + storedRaw.slice(storedRaw.lastIndexOf("\n", storedEnd) + 1);
		}
		let storedCheck = null;
		try {
			storedCheck = storedWritten ? JSON.parse(storedWritten) : null;
		} catch (error) {
			storedCheck = null;
		}
		const good = storedCheck && Array.isArray(storedCheck.files) && storedCheck.files.length === storedData.files.length + added.length
			&& storedCheck.base === storedData.base && added.every(function (item) { return storedCheck.files.indexOf(item) !== -1; });
		// Any doubt: written out whole instead.
		if (!good) {
			const whole = Object.assign({}, storedData, { files: storedData.files.concat(added) });
			storedWritten = JSON.stringify(whole, null, 2) + "\n";
		}
	}

	writeFileSync(path.join(root, mediaFile), written);
	if (storedWritten) writeFileSync(path.join(root, storedFile), storedWritten);

	finish({
		ok: true,
		id: entry.id,
		path: address,
		bytes: entry.bytes,
		files: inBucket
			? [mediaFile, storedFile.split(path.sep).join("/")]
			: [mediaFile, "public" + address].concat(small ? ["public" + small] : []),
	});
}


// ---------- list ----------
const search = text(input.search).toLowerCase().slice(0, 200);
const offset = Math.max(0, Math.floor(Number(input.offset) || 0));
let limit = Math.min(MOST_PER_PAGE, Math.max(1, Math.floor(Number(input.limit) || 60)));

const onSite = everyImage.filter(function (entry) { return have(local(entry.path)); });
const scope = input.scope === "all" ? "all" : "site";
const images = scope === "all" ? everyImage : onSite;

// Every word typed has to be somewhere in the file's name, title or alt text.
const words = search.split(/\s+/).filter(Boolean);
const matching = words.length === 0 ? images : images.filter(function (entry) {
	const haystack = (local(entry.path).split("/").pop() + " " + text(entry.title) + " " + text(entry.alt)).toLowerCase();
	return words.every(function (word) { return haystack.indexOf(word) !== -1; });
});

// The whole list of what the site has, in one answer. Only for that list:
// the full record is thousands of entries and stays a page at a time.
if (input.everything === true && scope === "site") limit = Math.min(matching.length, MOST_AT_ONCE) || 1;

// Newest first. The old library numbered files as they were uploaded.
matching.sort(function (a, b) { return (Number(b.id) || 0) - (Number(a.id) || 0); });

const items = matching.slice(offset, offset + limit).map(function (entry) {
	const address = local(entry.path);
	const sizes = entry.sizes && typeof entry.sizes === "object" ? entry.sizes : {};
	const present = have(address);
	// The small version: "medium", then "thumbnail". For an image the site
	// has, one whose own file the site has too, else the image itself.
	const small = [local(sizes.medium), local(sizes.thumbnail)].filter(Boolean);
	const thumb = present
		? (small.find(have) || address)
		: (small[0] || address);
	return {
		id: Number(entry.id) || 0,
		path: address,
		// A vector image is its own small version.
		thumb: text(entry.mime) === "image/svg+xml" ? address : thumb,
		alt: text(entry.alt),
		title: text(entry.title),
		width: Number(entry.width) || null,
		height: Number(entry.height) || null,
		bytes: Number(entry.bytes) || null,
		mime: text(entry.mime),
		missing: !present,
		// For the caller, to mark a photo added since the last publish.
		file: "public" + address,
	};
});

finish({
	ok: true,
	origin: text(site.origin),
	total: matching.length,
	offset: offset,
	hasMore: offset + items.length < matching.length,
	counts: { site: onSite.length, all: everyImage.length },
	// Where this site's media is served from when it is kept in the shared
	// bucket (one more place the page can load a photo from); "" otherwise.
	mediaBase: inBucket ? storedData.base.replace(/\/+$/, "") : "",
	// The file that lists what is in the bucket, for the caller to mark
	// photos added since the last publish.
	storedFile: inBucket ? storedFile.split(path.sep).join("/") : "",
	albums: readAlbums(),
	items: items,
});
`;
