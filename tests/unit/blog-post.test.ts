// @/tests/unit/blog-post.test.ts
//
// Listing a site's blog posts ("posts") and editing one it already has: the
// "find", "get" and "update" commands of the blog helper (services/dev-environment/helpers/blog-post.ts).
// The helper is the script the sandbox runs; here it runs against a small
// site in a temporary folder.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BLOG_POST_HELPER } from "@/services/dev-environment/helpers/blog-post";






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

function read(file: string) {
	return JSON.parse(readFileSync(path.join(site, file), "utf8"));
}

function raw(file: string) {
	return readFileSync(path.join(site, file), "utf8");
}


// biome-ignore lint/suspicious/noExplicitAny: the helper's answers differ per command
type Result = any;


// Run the helper the way runHelper runs it in the sandbox.
function run(command: string, payload: unknown): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), BLOG_POST_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify(payload));
	const result = spawnSync("node", [path.join(dir, "helper.mjs"), command, path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(result.stderr, "", "the helper must not crash");
	return JSON.parse(result.stdout);
}


const POST = "/cork-flooring/";
const BODY = '<p>Cork is warm underfoot.</p>\n<img class="wp-image-7" src="/wp-content/uploads/cork.jpg" alt="Cork floor" width="800" height="600">';
const SHARE_IMAGE = "https://example.com/wp-content/uploads/share.png";


function listed(pathname: string, title: string, terms: Record<string, string[]>, date: string) {
	return { path: pathname, type: "post", title, excerptHtml: "<p>Short.</p>", text: "Short.", date, author: "sam", terms, image: null };
}


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-blog-"));
	site = path.join(root, "site");

	write("harness.config.json", {
		version: 1,
		blog: {
			enabled: true,
			siteFile: "content/site.json",
			routesFile: "content/routes.json",
			termsFile: "content/terms.json",
			authorsFile: "content/authors.json",
			redirectsFile: "content/redirects.json",
			postsDir: "content/posts",
			postType: "post",
			urlPattern: "/{slug}/",
			taxonomies: { categories: "category", tags: "post_tag" },
			defaultAuthor: "sam",
			timeZone: "America/New_York",
			seo: { titlePattern: "{title} | {siteName}", robots: null },
		},
	});
	write("content/site.json", { name: "Example", origin: "https://example.com" });
	write("content/authors.json", [{ slug: "sam", name: "Sam", path: "/author/sam/" }]);
	write("content/redirects.json", []);
	write("content/terms.json", {
		category: [
			{ slug: "flooring", name: "Flooring", path: "/category/flooring/", count: 2 },
			{ slug: "tile", name: "Tile", path: "/category/tile/", count: 1 },
		],
		post_tag: [{ slug: "cork", name: "Cork", path: "/tag/cork/", count: 1 }],
	});
	write("content/routes.json", {
		"/": { kind: "entry", file: "pages/home.json", type: "page", heading: "Home" },
		"/about/": { kind: "entry", file: "pages/about.json", type: "page", heading: "About" },
		[POST]: { kind: "entry", file: "posts/cork-flooring.json", type: "post", heading: "Cork Flooring" },
		"/blog/": { kind: "listing", file: "listings/blog.json", type: "archive" },
		"/category/flooring/": { kind: "listing", file: "listings/flooring.json", type: "archive" },
		"/category/tile/": { kind: "listing", file: "listings/tile.json", type: "archive" },
		"/tag/cork/": { kind: "listing", file: "listings/cork.json", type: "archive" },
	});
	write("content/posts/cork-flooring.json", {
		id: 7,
		type: "post",
		slug: "cork-flooring",
		path: POST,
		title: "Cork Flooring",
		excerptHtml: "<p>Short.</p>",
		html: BODY,
		date: "2026-03-02T09:00:00",
		dateGmt: "2026-03-02T14:00:00",
		modified: "2026-03-02T09:00:00",
		modifiedGmt: "2026-03-02T14:00:00",
		author: "sam",
		featuredImage: null,
		terms: { category: ["flooring"], post_tag: ["cork"] },
		media: [],
		seo: {
			title: "Cork Flooring | Example",
			description: "A written description.",
			og: { "og:title": "Cork Flooring | Example", "og:description": "A written description.", "og:image": SHARE_IMAGE, "article:section": "Flooring" },
			twitter: { "twitter:title": "Cork Flooring | Example" },
			h1: ["Cork Flooring"],
		},
		jsonLd: [{ "@type": "BlogPosting", headline: "Cork Flooring", description: "Its own description.", dateModified: "2026-03-02T09:00:00-05:00" }],
	});
	const cork = listed(POST, "Cork Flooring", { category: ["flooring"], post_tag: ["cork"] }, "2026-03-02T09:00:00");
	const oak = listed("/oak/", "Oak", { category: ["flooring"], post_tag: [] }, "2026-01-01T09:00:00");
	const slate = listed("/slate/", "Slate", { category: ["tile"], post_tag: [] }, "2026-02-01T09:00:00");
	write("content/listings/blog.json", { page: 1, items: [cork, slate, oak] });
	write("content/listings/flooring.json", { page: 1, items: [cork, oak] });
	write("content/listings/tile.json", { page: 1, items: [slate] });
	write("content/listings/cork.json", { page: 1, items: [cork] });
});


afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});


const same = { path: POST, title: "Cork Flooring", categories: ["flooring"], tags: ["cork"] };






describe("posts: the dashboard's list", () => {


	it("lists the site's posts, newest first, with category names and each post's file", () => {
		write("content/posts/oak.json", {
			type: "post", path: "/oak/", title: "Oak", html: "<p>Oak.</p>",
			date: "2026-05-01T09:00:00", dateGmt: "2026-05-01T13:00:00", terms: { category: ["flooring", "tile"], post_tag: [] },
		});
		const routes = read("content/routes.json");
		write("content/routes.json", { ...routes, "/oak/": { kind: "entry", file: "posts/oak.json", type: "post", heading: "Oak" } });

		const result = run("posts", {});
		assert.equal(result.ok, true);
		assert.deepEqual(result.posts, [
			{ path: "/oak/", title: "Oak", date: "2026-05-01T09:00:00", categories: ["Flooring", "Tile"], file: "content/posts/oak.json" },
			{ path: POST, title: "Cork Flooring", date: "2026-03-02T09:00:00", categories: ["Flooring"], file: "content/posts/cork-flooring.json" },
		]);
	});


	it("leaves out a post file the route table does not know", () => {
		write("content/posts/orphan.json", { type: "post", path: "/orphan/", title: "Orphan", html: "<p>x</p>", date: "2026-06-01T09:00:00", terms: {} });
		assert.deepEqual(run("posts", {}).posts.map((post: Result) => post.path), [POST]);
	});


});






describe("find: is this address a blog post?", () => {


	it("answers with the post for a post's address, with or without its slash", () => {
		assert.deepEqual(run("find", { path: POST }).post, { path: POST, title: "Cork Flooring" });
		assert.deepEqual(run("find", { path: "/cork-flooring" }).post, { path: POST, title: "Cork Flooring" });
		assert.deepEqual(run("find", { path: "/cork-flooring/?x=1#top" }).post, { path: POST, title: "Cork Flooring" });
	});


	it("answers null for a page, an archive and an address nothing lives at", () => {
		for (const address of ["/", "/about/", "/blog/", "/category/flooring/", "/nothing/", "cork-flooring", ""]) {
			const result = run("find", { path: address });
			assert.equal(result.ok, true);
			assert.equal(result.post, null, address);
		}
	});


});






describe("get: a post's fields for the form", () => {


	it("returns the stored fields", () => {
		const { post } = run("get", { path: POST });
		assert.equal(post.title, "Cork Flooring");
		assert.equal(post.html, BODY);
		assert.deepEqual(post.categories, ["flooring"]);
		assert.deepEqual(post.tags, ["cork"]);
		assert.equal(post.seoDescription, "A written description.");
		assert.equal(post.featuredImage, null);
		assert.equal(post.standard, true);
	});


	it("says when the body is outside the standard format", () => {
		const stored = read("content/posts/cork-flooring.json");
		write("content/posts/cork-flooring.json", { ...stored, html: '<div class="builder-row"><p>Built.</p></div>' });
		assert.equal(run("get", { path: POST }).post.standard, false);
	});


	it("refuses an address that is not a post", () => {
		assert.equal(run("get", { path: "/about/" }).ok, false);
	});


});






describe("update: saving an edit", () => {


	it("writes nothing when nothing changed", () => {
		const before = raw("content/posts/cork-flooring.json");
		const result = run("update", same);
		assert.equal(result.ok, true);
		assert.equal(result.unchanged, true);
		assert.deepEqual(result.files, []);
		assert.equal(raw("content/posts/cork-flooring.json"), before);
	});


	it("a new title reaches the post, the route and every listing, and nothing else moves", () => {
		const result = run("update", { ...same, title: "Cork Floors" });
		assert.equal(result.ok, true);

		const post = read("content/posts/cork-flooring.json");
		assert.equal(post.title, "Cork Floors");
		// The body was not sent, so it is exactly as it was stored.
		assert.equal(post.html, BODY);
		assert.deepEqual(post.seo.h1, ["Cork Floors"]);
		// The search title followed the title before, so it follows it still.
		assert.equal(post.seo.title, "Cork Floors | Example");
		assert.equal(post.seo.og["og:title"], "Cork Floors | Example");
		assert.equal(post.jsonLd[0].headline, "Cork Floors");
		// Fields with their own values are left alone.
		assert.equal(post.seo.description, "A written description.");
		assert.equal(post.seo.og["og:image"], SHARE_IMAGE);
		assert.equal(post.jsonLd[0].description, "Its own description.");
		// The post was modified; its date and address were not.
		assert.notEqual(post.modified, "2026-03-02T09:00:00");
		assert.equal(post.date, "2026-03-02T09:00:00");
		assert.equal(post.path, POST);

		assert.equal(read("content/routes.json")[POST].heading, "Cork Floors");
		for (const file of ["blog", "flooring", "cork"]) {
			const item = read(`content/listings/${file}.json`).items.find((entry: Result) => entry.path === POST);
			assert.equal(item.title, "Cork Floors", file);
		}
		// A listing the post is not on is not rewritten.
		assert.equal(result.files.includes("content/listings/tile.json"), false);
	});


	it("a search title that was written by hand does not follow the title", () => {
		const stored = read("content/posts/cork-flooring.json");
		write("content/posts/cork-flooring.json", { ...stored, seo: { ...stored.seo, title: "Hand written" } });
		run("update", { ...same, title: "Cork Floors" });
		assert.equal(read("content/posts/cork-flooring.json").seo.title, "Hand written");
	});


	it("a new body is stored and its text reaches the listings", () => {
		const result = run("update", { ...same, html: "<p>Cork is quiet and warm.</p>" });
		assert.equal(result.ok, true);
		assert.equal(read("content/posts/cork-flooring.json").html, "<p>Cork is quiet and warm.</p>");
		assert.equal(read("content/listings/blog.json").items[0].text, "Cork is quiet and warm.");
	});


	it("refuses a body the site cannot store, and writes nothing", () => {
		const before = raw("content/posts/cork-flooring.json");
		const result = run("update", { ...same, html: '<div onclick="x()">No</div>' });
		assert.equal(result.ok, false);
		assert.equal(result.field, "html");
		assert.equal(raw("content/posts/cork-flooring.json"), before);
	});


	it("moving the post to another category moves it between the archives", () => {
		const result = run("update", { ...same, categories: ["tile"] });
		assert.equal(result.ok, true);

		assert.deepEqual(read("content/posts/cork-flooring.json").terms.category, ["tile"]);
		assert.deepEqual(read("content/listings/flooring.json").items.map((item: Result) => item.path), ["/oak/"]);
		// Newest first: the post (March) goes in above Slate (February).
		assert.deepEqual(read("content/listings/tile.json").items.map((item: Result) => item.path), [POST, "/slate/"]);
		// Archives it was on and still is are untouched in membership.
		assert.equal(read("content/listings/blog.json").items.length, 3);
		assert.equal(read("content/listings/cork.json").items.length, 1);

		const terms = read("content/terms.json");
		assert.equal(terms.category.find((term: Result) => term.slug === "flooring").count, 1);
		assert.equal(terms.category.find((term: Result) => term.slug === "tile").count, 2);
		assert.equal(read("content/posts/cork-flooring.json").seo.og["article:section"], "Tile");
	});


	it("refuses a category the site does not have, an empty title and an address that is not a post", () => {
		assert.equal(run("update", { ...same, categories: ["marble"] }).ok, false);
		assert.equal(run("update", { ...same, title: "  " }).field, "title");
		assert.equal(run("update", { ...same, path: "/about/" }).ok, false);
	});


	it("accepts a featured image the site keeps in the media bucket, and still refuses one it does not have", () => {
		// Nothing is in the site's public folder. Without the list of what
		// is in the bucket, the image is not the site's.
		const image = { src: "/wp-content/uploads/cork-floor.jpg", alt: "A cork floor", width: 1200, height: 800 };
		const refused = run("update", { ...same, featuredImage: image });
		assert.equal(refused.ok, false);
		assert.equal(refused.field, "featuredImage");

		write("content/media-stored.json", { base: "https://media.example.com/site", prefixes: ["wp-content"], files: ["/wp-content/uploads/cork-floor.jpg"] });
		const saved = run("update", { ...same, featuredImage: image });
		assert.equal(saved.ok, true);
		assert.equal(JSON.parse(raw("content/posts/cork-flooring.json")).featuredImage.src, "/wp-content/uploads/cork-floor.jpg");

		// An address that is in neither place is still refused.
		const other = run("update", { ...same, featuredImage: { ...image, src: "/wp-content/uploads/not-there.jpg" } });
		assert.equal(other.ok, false);
		assert.equal(other.field, "featuredImage");
	});


	it("a new excerpt and search description are stored; an emptied description falls back to the excerpt", () => {
		run("update", { ...same, excerpt: "Cork, in short.", seoDescription: "" });
		const post = read("content/posts/cork-flooring.json");
		assert.equal(post.excerptHtml, "<p>Cork, in short.</p>");
		assert.equal(post.seo.description, "Cork, in short.");
		assert.equal(post.jsonLd[0].description, "Cork, in short.");
	});


});
