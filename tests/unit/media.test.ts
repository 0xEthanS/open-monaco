// @/tests/unit/media.test.ts
//
// Listing a site's photos and recording an uploaded one
// (services/dev-environment/helpers/media.ts), for the "Photos" page on a
// site's dashboard. The helper is the script the
// sandbox runs; here it runs against a small site in a temporary folder.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MEDIA_HELPER } from "@/services/dev-environment/helpers/media";






// ============================================
// A site in a temporary folder
// ============================================
let root: string;
let site: string;


function write(file: string, content: unknown) {
	const full = path.join(site, file);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
}


// biome-ignore lint/suspicious/noExplicitAny: the helper's answer
type Result = any;


// Run the helper the way runHelper runs it in the sandbox.
function run(command: string, payload: unknown): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), MEDIA_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify(payload));
	const result = spawnSync("node", [path.join(dir, "helper.mjs"), command, path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(result.stderr, "", "the helper must not crash");
	return JSON.parse(result.stdout);
}


function photo(id: number, name: string, extra: Record<string, unknown> = {}) {
	return {
		id,
		path: `/wp-content/uploads/${name}`,
		alt: "",
		mime: "image/jpeg",
		title: "",
		width: 1200,
		height: 900,
		bytes: 250_000,
		sizes: { medium: `/wp-content/uploads/${name.replace(".jpg", "-300x225.jpg")}`, full: `/wp-content/uploads/${name}` },
		...extra,
	};
}


const MEDIA = [
	photo(1, "kitchen-before.jpg", { alt: "Kitchen before the remodel" }),
	photo(2, "kitchen-after.jpg", { title: "Finished kitchen" }),
	photo(3, "vanity.jpg", { alt: "New bathroom vanity" }),
	{ id: 4, path: "/wp-content/uploads/price-list.pdf", mime: "application/pdf", title: "Price list" },
	{ id: 5, path: "/wp-content/uploads/logo.svg", mime: "image/svg+xml", alt: "Logo", sizes: {} },
	{ id: 6, path: "https://elsewhere.example/photo.jpg", mime: "image/jpeg" },
];


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-media-"));
	site = path.join(root, "site");
	write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" } });
	write("content/routes.json", {});
	write("content/site.json", { name: "Example", origin: "https://example.com" });
	write("content/media.json", MEDIA);
	write("public/wp-content/uploads/vanity.jpg", "image");
});


afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






describe("the site's photos", () => {


	it("starts on the photos whose file the site has, and gives both counts", () => {
		const result = run("list", {});
		assert.equal(result.ok, true);
		assert.deepEqual(result.items.map((item: Result) => item.id), [3]);
		assert.equal(result.total, 1);
		assert.deepEqual(result.counts, { site: 1, all: 4 });
		assert.equal(result.items[0].missing, false);
		// Its small version is not in the site, so the image itself is used.
		assert.equal(result.items[0].thumb, "/wp-content/uploads/vanity.jpg");

		// Once the small version is there, that is used.
		write("public/wp-content/uploads/vanity-300x225.jpg", "small");
		assert.equal(run("list", {}).items[0].thumb, "/wp-content/uploads/vanity-300x225.jpg");
	});


	it("counts a photo kept in the shared bucket as one the site has", () => {
		// The file is not in the public folder; the list of what is in the
		// bucket names it, and its small version.
		write("content/media-stored.json", {
			base: "https://media.example.com/site",
			files: ["/wp-content/uploads/kitchen-after.jpg", "/wp-content/uploads/kitchen-after-300x225.jpg"],
		});
		const result = run("list", {});
		assert.equal(result.ok, true);
		assert.deepEqual(result.items.map((item: Result) => item.id), [3, 2]);
		assert.deepEqual(result.counts, { site: 2, all: 4 });
		const kitchen = result.items[1];
		assert.equal(kitchen.missing, false);
		assert.equal(kitchen.thumb, "/wp-content/uploads/kitchen-after-300x225.jpg");

		// A new photo cannot take the address of one that is in the bucket.
		const plan = run("plan", { name: "kitchen-after.jpg", mime: "image/jpeg" });
		assert.equal(plan.ok, true);
		assert.notEqual(plan.path, "/wp-content/uploads/kitchen-after.jpg");
	});


	it("lists every image in the record when asked, newest first, with a small version of each", () => {
		const result = run("list", { scope: "all" });
		assert.equal(result.ok, true);
		assert.equal(result.origin, "https://example.com");
		// The PDF and the image on another site are left out.
		assert.equal(result.total, 4);
		assert.deepEqual(result.items.map((item: Result) => item.id), [5, 3, 2, 1]);

		const vanity = result.items[1];
		assert.equal(vanity.path, "/wp-content/uploads/vanity.jpg");
		assert.equal(result.items[2].thumb, "/wp-content/uploads/kitchen-after-300x225.jpg");
		assert.equal(vanity.alt, "New bathroom vanity");
		assert.equal(vanity.width, 1200);
		// Its file is in the site's public folder; the others' are not.
		assert.equal(vanity.missing, false);
		assert.equal(result.items[2].missing, true);

		// A vector image is its own small version.
		assert.equal(result.items[0].thumb, "/wp-content/uploads/logo.svg");
	});


	it("searches the file name, the title and the alt text; every word has to match", () => {
		assert.deepEqual(run("list", { scope: "all", search: "kitchen" }).items.map((item: Result) => item.id), [2, 1]);
		assert.deepEqual(run("list", { scope: "all", search: "KITCHEN finished" }).items.map((item: Result) => item.id), [2]);
		assert.deepEqual(run("list", { scope: "all", search: "bathroom" }).items.map((item: Result) => item.id), [3]);
		const none = run("list", { scope: "all", search: "garage" });
		assert.equal(none.total, 0);
		assert.deepEqual(none.items, []);
	});


	it("gives the whole on-site list in one answer when asked, however long it is", () => {
		// Far more than one page, and far more than the 64 KB a pipe holds:
		// the answer has to arrive whole.
		const many = Array.from({ length: 900 }, (_, index) => photo(100 + index, `job-${index}.jpg`, { alt: `Photo number ${index} of a finished bathroom remodel, with a long description` }));
		write("content/media.json", many);
		for (const entry of many) {
			write(`public${entry.path}`, "image");
		}

		const result = run("list", { scope: "site", everything: true });
		assert.equal(result.ok, true);
		assert.equal(result.items.length, 900);
		assert.equal(result.hasMore, false);
		assert.equal(JSON.stringify(result).length > 64 * 1024, true);

		// "everything" is only for the on-site list: the full record stays paged.
		assert.equal(run("list", { scope: "all", everything: true }).items.length, 60);
	});


	it("returns one page at a time and says whether there is more", () => {
		const first = run("list", { scope: "all", limit: 3 });
		assert.equal(first.items.length, 3);
		assert.equal(first.hasMore, true);
		const second = run("list", { scope: "all", limit: 3, offset: 3 });
		assert.deepEqual(second.items.map((item: Result) => item.id), [1]);
		assert.equal(second.hasMore, false);
		assert.equal(second.total, 4);
	});


	it("answers not ok for a site with no photo list, and for a list outside the site", () => {
		rmSync(path.join(site, "content/media.json"));
		assert.equal(run("list", {}).ok, false);

		write("harness.config.json", { version: 1, media: { file: "../outside.json" } });
		assert.equal(run("list", {}).ok, false);
	});


	it("reads the list from where the site's settings say", () => {
		write("harness.config.json", { version: 1, media: { file: "data/photos.json" } });
		write("data/photos.json", [photo(9, "deck.jpg")]);
		assert.deepEqual(run("list", { scope: "all" }).items.map((item: Result) => item.id), [9]);
	});


});






describe("uploading a photo", () => {


	const UPLOADS = "/wp-content/uploads";

	// What uploadSiteMedia does between the two steps: write the files.
	function place(file: string, content = "image bytes") {
		write(file, content);
	}


	it("plans a free address in the folder the site's images are in, from the file's own name", () => {
		const plan = run("plan", { name: "My Kitchen Photo (1).JPG", mime: "image/jpeg", thumb: { width: 300, height: 225 } });
		assert.equal(plan.ok, true);
		assert.equal(plan.path, `${UPLOADS}/my-kitchen-photo-1.jpg`);
		assert.equal(plan.file, `public${UPLOADS}/my-kitchen-photo-1.jpg`);
		assert.deepEqual(plan.thumb, { path: `${UPLOADS}/my-kitchen-photo-1-300x225.jpg`, file: `public${UPLOADS}/my-kitchen-photo-1-300x225.jpg` });
	});


	it("never plans an address that a file or a record already has", () => {
		// vanity.jpg is on disk; kitchen-after.jpg is only in the record.
		assert.equal(run("plan", { name: "vanity.jpg", mime: "image/jpeg" }).path, `${UPLOADS}/vanity-2.jpg`);
		assert.equal(run("plan", { name: "kitchen-after.jpeg", mime: "image/jpeg" }).path, `${UPLOADS}/kitchen-after-2.jpg`);
		// The extension comes from the kind of image, not from the name.
		assert.equal(run("plan", { name: "diagram.jpg", mime: "image/png" }).path, `${UPLOADS}/diagram.png`);
		assert.equal(run("plan", { name: "???", mime: "image/webp" }).path, `${UPLOADS}/photo.webp`);
	});


	it("refuses a file that is not a JPEG, PNG or WebP", () => {
		const plan = run("plan", { name: "movie.mp4", mime: "video/mp4" });
		assert.equal(plan.ok, false);
		assert.equal(plan.field, "file");
	});


	it("for a site whose media is in the bucket, plans the upload for the bucket and records it without any file", () => {
		// The site keeps no image in its own folders: this file says where
		// they are, and lists them.
		const storedBefore = `${JSON.stringify({
			base: "https://media.example.com/site",
			prefixes: ["wp-content"],
			files: [`${UPLOADS}/kitchen-after.jpg`, `${UPLOADS}/vanity.jpg`],
		}, null, 2)}\n`;
		write("content/media-stored.json", storedBefore);

		const plan = run("plan", { name: "Deck.jpg", mime: "image/jpeg", thumb: { width: 300, height: 225 } });
		assert.equal(plan.ok, true);
		assert.equal(plan.storage, "bucket");
		assert.equal(plan.folder, "site");
		assert.equal(plan.base, "https://media.example.com/site");
		assert.equal(plan.path, `${UPLOADS}/deck.jpg`);

		// Nothing is written into the site's public folder; the caller says
		// how large the file it stored was.
		const mediaBefore = readFileSync(path.join(site, "content/media.json"), "utf8");
		const result = run("add", {
			path: plan.path,
			thumb: { path: plan.thumb.path },
			alt: "A new cedar deck",
			width: 2000,
			height: 1500,
			bytes: 123_456,
			mime: "image/jpeg",
		});
		assert.equal(result.ok, true);
		assert.deepEqual(result.files, ["content/media.json", "content/media-stored.json"]);

		const list = JSON.parse(readFileSync(path.join(site, "content/media.json"), "utf8"));
		assert.equal(list.length, MEDIA.length + 1);
		assert.equal(list.at(-1).path, `${UPLOADS}/deck.jpg`);
		assert.equal(list.at(-1).bytes, 123_456);
		assert.equal(readFileSync(path.join(site, "content/media.json"), "utf8").startsWith(mediaBefore.slice(0, mediaBefore.lastIndexOf("}") + 1)), true);

		// Both addresses are added to the list of what is in the bucket, and
		// everything that was in that file is still there, byte for byte.
		const storedAfter = readFileSync(path.join(site, "content/media-stored.json"), "utf8");
		const stored = JSON.parse(storedAfter);
		assert.equal(stored.base, "https://media.example.com/site");
		assert.deepEqual(stored.files, [`${UPLOADS}/kitchen-after.jpg`, `${UPLOADS}/vanity.jpg`, `${UPLOADS}/deck.jpg`, `${UPLOADS}/deck-300x225.jpg`]);
		assert.equal(storedAfter.startsWith(storedBefore.slice(0, storedBefore.lastIndexOf('"') + 1)), true);

		// The photo is on the site, newest first, and the page is told where
		// the bucket serves it from.
		const page = run("list", {});
		assert.equal(page.mediaBase, "https://media.example.com/site");
		assert.equal(page.storedFile, "content/media-stored.json");
		assert.equal(page.items[0].path, `${UPLOADS}/deck.jpg`);
		assert.equal(page.items[0].missing, false);
		assert.equal(page.items[0].thumb, `${UPLOADS}/deck-300x225.jpg`);

		// The same address cannot be recorded twice, and a size has to be given.
		assert.equal(run("add", { path: plan.path, alt: "Again", width: 10, height: 10, bytes: 5, mime: "image/jpeg" }).ok, false);
		assert.equal(run("add", { path: `${UPLOADS}/porch.jpg`, alt: "Porch", width: 10, height: 10, mime: "image/jpeg" }).field, "file");
	});


	it("for a site that keeps its images in its own folder, the plan says so and the file still has to be there", () => {
		const plan = run("plan", { name: "deck.jpg", mime: "image/jpeg" });
		assert.equal(plan.storage, "repo");
		assert.equal(plan.folder, "");
		// No file was put in place, and a claimed size does not stand in for one.
		const result = run("add", { path: plan.path, alt: "Deck", width: 10, height: 10, bytes: 999, mime: "image/jpeg" });
		assert.equal(result.ok, false);
		assert.equal(result.field, "file");
		assert.equal(run("list", {}).mediaBase, "");
	});


	it("records a photo whose files are in place, changing only a few lines of the record", () => {
		const before = readFileSync(path.join(site, "content/media.json"), "utf8");
		place(`public${UPLOADS}/deck.jpg`, "0123456789");
		place(`public${UPLOADS}/deck-300x225.jpg`, "012");

		const result = run("add", {
			path: `${UPLOADS}/deck.jpg`,
			thumb: { path: `${UPLOADS}/deck-300x225.jpg` },
			alt: "  A new   cedar deck ",
			width: 2000,
			height: 1500,
			mime: "image/jpeg",
		});
		assert.equal(result.ok, true);
		assert.equal(result.id, 7);

		const after = readFileSync(path.join(site, "content/media.json"), "utf8");
		// Everything that was there is still there, byte for byte.
		assert.equal(after.startsWith(before.slice(0, before.lastIndexOf("}") + 1)), true);
		const list = JSON.parse(after);
		assert.equal(list.length, MEDIA.length + 1);
		assert.deepEqual(list.at(-1), {
			id: 7,
			path: `${UPLOADS}/deck.jpg`,
			alt: "A new cedar deck",
			mime: "image/jpeg",
			title: "",
			caption: "",
			width: 2000,
			height: 1500,
			// The size of the file on disk.
			bytes: 10,
			sizes: { medium: `${UPLOADS}/deck-300x225.jpg`, full: `${UPLOADS}/deck.jpg` },
		});

		// It is the newest photo on the site, shown by its small version.
		const first = run("list", {}).items[0];
		assert.equal(first.path, `${UPLOADS}/deck.jpg`);
		assert.equal(first.thumb, `${UPLOADS}/deck-300x225.jpg`);
		assert.equal(first.file, `public${UPLOADS}/deck.jpg`);
	});


	it("refuses a photo with no description, with no file, outside the uploads folder, or already recorded", () => {
		const before = readFileSync(path.join(site, "content/media.json"), "utf8");
		place(`public${UPLOADS}/deck.jpg`);
		const photo = { path: `${UPLOADS}/deck.jpg`, alt: "A deck", width: 800, height: 600, mime: "image/jpeg" };

		assert.equal(run("add", { ...photo, alt: " " }).field, "alt");
		assert.equal(run("add", { ...photo, path: `${UPLOADS}/not-there.jpg` }).ok, false);
		assert.equal(run("add", { ...photo, path: "/elsewhere/deck.jpg" }).ok, false);
		assert.equal(run("add", { ...photo, path: `${UPLOADS}/../deck.jpg` }).ok, false);
		assert.equal(run("add", { ...photo, path: `${UPLOADS}/vanity.jpg` }).ok, false);
		assert.equal(run("add", { ...photo, thumb: { path: `${UPLOADS}/deck-300x225.jpg` } }).ok, false);
		assert.equal(run("add", { ...photo, width: 0 }).ok, false);

		assert.equal(readFileSync(path.join(site, "content/media.json"), "utf8"), before);
	});


	it("adds to a record written on one line, and to an empty one", () => {
		writeFileSync(path.join(site, "content/media.json"), JSON.stringify(MEDIA));
		place(`public${UPLOADS}/deck.jpg`);
		assert.equal(run("add", { path: `${UPLOADS}/deck.jpg`, alt: "A deck", width: 800, height: 600, mime: "image/jpeg" }).ok, true);
		assert.equal(JSON.parse(readFileSync(path.join(site, "content/media.json"), "utf8")).length, MEDIA.length + 1);

		writeFileSync(path.join(site, "content/media.json"), "[]\n");
		// With no images yet, uploads go to /uploads.
		const plan = run("plan", { name: "first.png", mime: "image/png" });
		assert.equal(plan.path, "/uploads/first.png");
		place("public/uploads/first.png");
		assert.equal(run("add", { path: "/uploads/first.png", alt: "The first", width: 10, height: 10, mime: "image/png" }).ok, true);
		assert.equal(JSON.parse(readFileSync(path.join(site, "content/media.json"), "utf8"))[0].path, "/uploads/first.png");
	});


});






describe("albums", () => {


	const UPLOADS = "/wp-content/uploads";
	const albumsFile = () => JSON.parse(readFileSync(path.join(site, "content/media-albums.json"), "utf8"));


	it("a site starts with none, and every list answer carries them", () => {
		assert.deepEqual(run("list", {}).albums, []);
		run("album", { action: "create", name: "Kitchens" });
		assert.deepEqual(run("list", {}).albums, [{ id: "a1", name: "Kitchens", photos: [] }]);
	});


	it("creates, fills, renames and deletes an album, leaving the photo record alone", () => {
		const record = readFileSync(path.join(site, "content/media.json"), "utf8");

		const created = run("album", { action: "create", name: "  Kitchens  " });
		assert.equal(created.ok, true);
		assert.equal(created.label, "New album: Kitchens");
		assert.deepEqual(created.albums, [{ id: "a1", name: "Kitchens", photos: [] }]);

		const added = run("album", { action: "add", id: "a1", photos: [`${UPLOADS}/kitchen-before.jpg`, `${UPLOADS}/kitchen-after.jpg`] });
		assert.equal(added.label, "Added 2 photos to album: Kitchens");
		assert.deepEqual(added.albums[0].photos, [`${UPLOADS}/kitchen-before.jpg`, `${UPLOADS}/kitchen-after.jpg`]);

		// A photo can be in more than one album.
		run("album", { action: "create", name: "Before and after" });
		run("album", { action: "add", id: "a2", photos: [`${UPLOADS}/kitchen-after.jpg`] });

		const removed = run("album", { action: "remove", id: "a1", photos: [`${UPLOADS}/kitchen-before.jpg`] });
		assert.equal(removed.label, "Removed 1 photo from album: Kitchens");
		assert.deepEqual(removed.albums[0].photos, [`${UPLOADS}/kitchen-after.jpg`]);

		assert.equal(run("album", { action: "rename", id: "a1", name: "Kitchen remodels" }).albums[0].name, "Kitchen remodels");

		const deleted = run("album", { action: "delete", id: "a1" });
		assert.deepEqual(deleted.albums.map((album: Result) => album.name), ["Before and after"]);
		assert.deepEqual(albumsFile(), { version: 1, albums: [{ id: "a2", name: "Before and after", photos: [`${UPLOADS}/kitchen-after.jpg`] }] });

		// A new album never takes the number of one that still exists.
		assert.equal(run("album", { action: "create", name: "Decks" }).albums.at(-1).id, "a3");

		assert.equal(readFileSync(path.join(site, "content/media.json"), "utf8"), record);
	});


	it("says when a change changed nothing, and writes nothing then", () => {
		run("album", { action: "create", name: "Kitchens" });
		run("album", { action: "add", id: "a1", photos: [`${UPLOADS}/vanity.jpg`] });
		const before = readFileSync(path.join(site, "content/media-albums.json"), "utf8");

		assert.equal(run("album", { action: "add", id: "a1", photos: [`${UPLOADS}/vanity.jpg`] }).changed, false);
		assert.equal(run("album", { action: "remove", id: "a1", photos: [`${UPLOADS}/kitchen-after.jpg`] }).changed, false);
		assert.equal(run("album", { action: "rename", id: "a1", name: "Kitchens" }).changed, false);
		assert.equal(readFileSync(path.join(site, "content/media-albums.json"), "utf8"), before);
	});


	it("refuses a nameless or duplicate album, an album that is gone, and photos the site does not know", () => {
		run("album", { action: "create", name: "Kitchens" });

		assert.equal(run("album", { action: "create", name: "   " }).field, "name");
		assert.equal(run("album", { action: "create", name: "kitchens" }).field, "name");
		assert.equal(run("album", { action: "rename", id: "a9", name: "Decks" }).field, "id");
		assert.equal(run("album", { action: "delete", id: "a9" }).ok, false);
		assert.equal(run("album", { action: "explode", id: "a1" }).ok, false);
		// Not in the record, not an address on the site, or not a list at all.
		assert.equal(run("album", { action: "add", id: "a1", photos: ["/somewhere/else.jpg", "https://elsewhere.example/x.jpg"] }).field, "photos");
		assert.equal(run("album", { action: "add", id: "a1", photos: "everything" }).field, "photos");

		assert.deepEqual(albumsFile().albums, [{ id: "a1", name: "Kitchens", photos: [] }]);
	});


	it("reads an albums file with damage in it without failing", () => {
		write("content/media-albums.json", { version: 1, albums: [null, { id: "a1" }, { id: "a2", name: "Decks", photos: [`${UPLOADS}/vanity.jpg`, `${UPLOADS}/vanity.jpg`, 7, "../x"] }, { id: "a2", name: "Twice" }] });
		assert.deepEqual(run("list", {}).albums, [{ id: "a2", name: "Decks", photos: [`${UPLOADS}/vanity.jpg`] }]);
	});


});
