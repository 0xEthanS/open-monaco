// @/tests/unit/page-seo.test.ts
//
// Reading and changing one page's title tag and meta description
// (services/dev-environment/helpers/page-seo.ts). The helper is the script
// the sandbox runs; here it runs against a small site in a temporary folder.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PAGE_SEO_HELPER, STARTER_HERO_LEAD } from "@/services/dev-environment/helpers/page-seo";






// ============================================
// A site in a temporary folder
// ============================================
let root: string;
let site: string;


function write(file: string, content: unknown, indent: number | string = 2) {
	const full = path.join(site, file);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, typeof content === "string" ? content : `${JSON.stringify(content, null, indent)}\n`);
}

function read(file: string) {
	return JSON.parse(readFileSync(path.join(site, file), "utf8"));
}


type Result = { ok: boolean; reason?: string; error?: string; path?: string; kind?: string; title?: string; description?: string; hidden?: boolean; also?: string[] };


// Run the helper the way runHelper runs it in the sandbox.
function run(command: string, payload: unknown): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), PAGE_SEO_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify(payload));
	const result = spawnSync("node", [path.join(dir, "helper.mjs"), command, path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(result.stderr, "", "the helper must not crash");
	return JSON.parse(result.stdout) as Result;
}


const TITLE = "Remodeling Services in Springfield, IL | Acme Remodeling";
const DESCRIPTION = "Bathrooms, basements, flooring and tile. Free estimates.";


function servicesPage() {
	return {
		id: 7,
		title: "Services",
		html: "<p>Body</p>",
		seo: {
			title: TITLE,
			description: DESCRIPTION,
			canonical: "https://example.com/services/",
			og: { "og:title": TITLE, "og:description": "A different line for social.", "og:url": "https://example.com/services/" },
			twitter: { "twitter:title": TITLE, "twitter:description": DESCRIPTION },
		},
		jsonLd: [
			{ "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", item: { "@type": "WebPage", name: TITLE } }] },
			{ "@graph": [{ "@type": "WebPage", name: TITLE, description: DESCRIPTION }, { "@type": "Organization", name: TITLE }] },
		],
	};
}


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-page-seo-"));
	site = path.join(root, "app");
	mkdirSync(site);
	write("content/routes.json", {
		"/": { kind: "entry", file: "pages/home.json", type: "page" },
		"/services/": { kind: "entry", file: "pages/services.json", type: "page" },
		"/category/tile/": { kind: "listing", file: "listings/abc.json", type: "category" },
		"/no-seo/": { kind: "entry", file: "pages/no-seo.json", type: "page" },
		"/escape/": { kind: "entry", file: "../package.json", type: "page" },
		"/café/": { kind: "entry", file: "pages/cafe.json", type: "page" },
		"/absolute/": { kind: "entry", file: "/etc/hosts.json", type: "page" },
	});
	write("content/pages/home.json", { title: "Home", seo: { title: "Home | Example", description: null, og: {}, twitter: {} }, jsonLd: [] });
	write("content/pages/services.json", servicesPage());
	write("content/listings/abc.json", { path: "/category/tile/", seo: { title: "Tile Archives", description: "Posts about tile.", og: {}, twitter: {} }, jsonLd: [] });
	write("content/pages/no-seo.json", { title: "Bare", seo: null, jsonLd: [] });
	write("content/pages/cafe.json", { title: "Café", seo: { title: "Café", description: "", og: {}, twitter: {} }, jsonLd: [] });
	write("package.json", { name: "site", seo: { title: "x", description: "y" } });
	write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" } });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






describe("reading a page's title and description", () => {

	it("reads them for the address the preview shows", () => {
		assert.deepEqual(run("info", { path: "/services/" }), { ok: true, path: "/services/", kind: "entry", title: TITLE, description: DESCRIPTION, hidden: false });
	});

	it("finds the page without its last slash, and with a query", () => {
		assert.equal(run("info", { path: "/services" }).path, "/services/");
		assert.equal(run("info", { path: "/services/?utm=1#top" }).path, "/services/");
	});

	it("finds a page whose address the browser writes encoded", () => {
		assert.equal(run("info", { path: "/caf%C3%A9/" }).path, "/café/");
	});

	it("reads an archive page", () => {
		const result = run("info", { path: "/category/tile/" });
		assert.equal(result.kind, "listing");
		assert.equal(result.title, "Tile Archives");
	});

	it("reads a missing description as empty", () => {
		assert.equal(run("info", { path: "/" }).description, "");
	});

	it("says a page outside the site's content cannot be edited here", () => {
		assert.equal(run("info", { path: "/made-by-hand/" }).reason, "not-found");
		assert.equal(run("info", { path: "services" }).reason, "not-found");
		assert.equal(run("info", {}).reason, "not-found");
		assert.equal(run("info", { path: "__proto__" }).reason, "not-found");
	});

	it("says so when the page keeps no title and description", () => {
		assert.equal(run("info", { path: "/no-seo/" }).reason, "special");
	});

	it("will not follow a route out of the content folder", () => {
		assert.equal(run("info", { path: "/escape/" }).reason, "special");
		assert.equal(run("info", { path: "/absolute/" }).reason, "special");
	});

	it("reads a page whose file name has unusual characters", () => {
		const routes = read("content/routes.json");
		routes["/party-%f0%9f%92%95/"] = { kind: "entry", file: "pages/party-%f0%9f%92%95 (1).json", type: "page" };
		write("content/routes.json", routes);
		write("content/pages/party-%f0%9f%92%95 (1).json", { seo: { title: "Party", description: "", og: {}, twitter: {} }, jsonLd: [] });
		assert.equal(run("info", { path: "/party-%f0%9f%92%95/" }).title, "Party");
	});

	it("says so when the site has no route table", () => {
		rmSync(path.join(site, "content/routes.json"));
		assert.equal(run("info", { path: "/" }).reason, "special");
	});

	it("uses the route table the site's settings name, inside content only", () => {
		write("content/other/routes.json", { "/elsewhere/": { kind: "entry", file: "../pages/home.json" } });
		write("content/other/home.json", { seo: { title: "Elsewhere", description: "", og: {}, twitter: {} }, jsonLd: [] });
		write("content/other/routes.json", { "/elsewhere/": { kind: "entry", file: "home.json" } });
		write("harness.config.json", { version: 1, seo: { routesFile: "content/other/routes.json" } });
		assert.equal(run("info", { path: "/elsewhere/" }).title, "Elsewhere");
		assert.equal(run("info", { path: "/services/" }).reason, "not-found");
		write("harness.config.json", { version: 1, seo: { routesFile: "../routes.json" } });
		assert.equal(run("info", { path: "/services/" }).reason, "special");
	});

	it("says so when the site is not set up for this", () => {
		write("harness.config.json", { version: 1, blog: { routesFile: "content/routes.json" } });
		const result = run("info", { path: "/services/" });
		assert.equal(result.reason, "special");
		assert.match(result.error ?? "", /not set up/);
		rmSync(path.join(site, "harness.config.json"));
		assert.equal(run("info", { path: "/services/" }).reason, "special");
		assert.equal(run("set", { path: "/services/", title: "x", description: "y" }).reason, "special");
		assert.equal(read("content/pages/services.json").seo.title, TITLE);
	});

});






describe("changing a page's title and description", () => {

	it("changes both, and the copies that said the same", () => {
		const result = run("set", { path: "/services/", title: "New title", description: "New description." });
		assert.equal(result.ok, true);
		assert.deepEqual(result.also, ["og:title", "twitter:title", "twitter:description", "structured data"]);

		const page = read("content/pages/services.json");
		assert.equal(page.seo.title, "New title");
		assert.equal(page.seo.description, "New description.");
		assert.equal(page.seo.og["og:title"], "New title");
		assert.equal(page.seo.twitter["twitter:title"], "New title");
		assert.equal(page.seo.twitter["twitter:description"], "New description.");
		// The page's own structured data follows; other nodes do not.
		assert.deepEqual(page.jsonLd[1]["@graph"][0], { "@type": "WebPage", name: "New title", description: "New description." });
		assert.equal(page.jsonLd[1]["@graph"][1].name, TITLE);
		assert.equal(page.jsonLd[0].itemListElement[0].item.name, TITLE);
	});

	it("records which of the two the owner changed, for the migrator", () => {
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		assert.deepEqual(read("content/pages/services.json").seoEdited, ["title"]);
		run("set", { path: "/services/", title: "New title", description: "New description." });
		assert.deepEqual(read("content/pages/services.json").seoEdited, ["title", "description"]);
		run("set", { path: "/services/", title: "Newer title", description: "New description." });
		assert.deepEqual(read("content/pages/services.json").seoEdited, ["title", "description"]);
	});

	it("leaves a copy that was written differently", () => {
		run("set", { path: "/services/", title: TITLE, description: "New description." });
		assert.equal(read("content/pages/services.json").seo.og["og:description"], "A different line for social.");
	});

	it("touches nothing else in the file, or any other file", () => {
		const before = servicesPage();
		const home = readFileSync(path.join(site, "content/pages/home.json"), "utf8");
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		const after = read("content/pages/services.json");
		assert.equal(after.html, before.html);
		assert.equal(after.seo.canonical, before.seo.canonical);
		assert.equal(after.seo.og["og:url"], before.seo.og["og:url"]);
		assert.equal(readFileSync(path.join(site, "content/pages/home.json"), "utf8"), home);
	});

	it("keeps the file's indentation and last line", () => {
		write("content/pages/services.json", servicesPage(), "\t");
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		const text = readFileSync(path.join(site, "content/pages/services.json"), "utf8");
		assert.ok(text.startsWith('{\n\t"id"'));
		assert.ok(text.endsWith("}\n"));
	});

	it("makes one line of what was typed", () => {
		const result = run("set", { path: "/services/", title: "  New \n  title  ", description: "Line one.\nLine two." });
		assert.equal(result.title, "New title");
		assert.equal(result.description, "Line one. Line two.");
	});

	it("stores markup as plain words, never as markup of its own", () => {
		const typed = '"><script>alert(1)</script>';
		run("set", { path: "/services/", title: typed, description: DESCRIPTION });
		assert.equal(read("content/pages/services.json").seo.title, typed);
	});

	it("clears a description when given none", () => {
		const result = run("set", { path: "/services/", title: TITLE, description: "" });
		assert.equal(result.ok, true);
		const page = read("content/pages/services.json");
		assert.equal(page.seo.description, null);
		assert.equal("twitter:description" in page.seo.twitter, false);
		assert.equal(page.jsonLd[1]["@graph"][0].description, DESCRIPTION);
	});

	it("moves the route table's timestamp so the preview re-reads content", () => {
		const routes = path.join(site, "content/routes.json");
		const old = new Date(Date.now() - 60_000);
		utimesSync(routes, old, old);
		const text = readFileSync(routes, "utf8");
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		assert.ok(statSync(routes).mtimeMs > old.getTime() + 30_000);
		assert.equal(readFileSync(routes, "utf8"), text);
	});

	const refused: [string, string, unknown][] = [
		["an empty title", "invalid", { path: "/services/", title: "   ", description: DESCRIPTION }],
		["a title that is too long", "invalid", { path: "/services/", title: "a".repeat(301), description: DESCRIPTION }],
		["a description that is too long", "invalid", { path: "/services/", title: TITLE, description: "a".repeat(1001) }],
		["a title that is not text", "invalid", { path: "/services/", title: 7, description: DESCRIPTION }],
		["a missing description", "invalid", { path: "/services/", title: TITLE }],
		["the same values again", "unchanged", { path: "/services/", title: TITLE, description: DESCRIPTION }],
		["a page that is not in the route table", "not-found", { path: "/nope/", title: "x", description: "y" }],
		["a page with no title and description stored", "special", { path: "/no-seo/", title: "x", description: "y" }],
		["a route that points out of the content folder", "special", { path: "/escape/", title: "x", description: "y" }],
	];
	for (const [what, reason, payload] of refused) {
		it(`refuses ${what}`, () => {
			const services = readFileSync(path.join(site, "content/pages/services.json"), "utf8");
			const packageJson = readFileSync(path.join(site, "package.json"), "utf8");
			const result = run("set", payload);
			assert.equal(result.ok, false);
			assert.equal(result.reason, reason);
			assert.equal(readFileSync(path.join(site, "content/pages/services.json"), "utf8"), services);
			assert.equal(readFileSync(path.join(site, "package.json"), "utf8"), packageJson);
			assert.equal(existsSync(path.join(site, "content/pages/no-seo.json")), true);
		});
	}

});






describe("hiding a page from search engines", () => {

	const INDEXED = "index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1";

	// The services page as a migrated site stores it: listed, with the SEO plugin's usual value.
	function listed() {
		const page = servicesPage() as ReturnType<typeof servicesPage> & { seo: { robots?: string | null; xRobotsTag?: string | null } };
		page.seo.robots = INDEXED;
		page.seo.xRobotsTag = null;
		write("content/pages/services.json", page);
	}

	it("says whether a page is hidden", () => {
		assert.equal(run("info", { path: "/services/" }).hidden, false);
		listed();
		assert.equal(run("info", { path: "/services/" }).hidden, false);
		const page = read("content/pages/services.json");
		page.seo.robots = "follow, noindex";
		write("content/pages/services.json", page);
		assert.equal(run("info", { path: "/services/" }).hidden, true);
	});

	it("counts a noindex sent as a header too", () => {
		const page = read("content/pages/services.json");
		page.seo.robots = INDEXED;
		page.seo.xRobotsTag = "noindex";
		write("content/pages/services.json", page);
		assert.equal(run("info", { path: "/services/" }).hidden, true);
	});

	it("hides a page: the robots value the site prints, and its sitemap reads, says noindex", () => {
		listed();
		const result = run("set", { path: "/services/", title: TITLE, description: DESCRIPTION, hidden: true });
		assert.equal(result.ok, true);
		assert.equal(result.hidden, true);
		const page = read("content/pages/services.json");
		assert.equal(page.seo.robots, "noindex, follow");
		assert.deepEqual(page.seoEdited, ["robots"]);
		// Nothing else moved.
		assert.equal(page.seo.title, TITLE);
		assert.equal(page.seo.description, DESCRIPTION);
		assert.equal(page.seo.canonical, "https://example.com/services/");
	});

	it("shows it again with the site's usual value, and clears a noindex header", () => {
		write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" }, blog: { seo: { robots: INDEXED } } });
		const page = read("content/pages/services.json");
		page.seo.robots = "follow, noindex";
		page.seo.xRobotsTag = "noindex";
		write("content/pages/services.json", page);
		const result = run("set", { path: "/services/", title: TITLE, description: DESCRIPTION, hidden: false });
		assert.equal(result.hidden, false);
		const after = read("content/pages/services.json");
		assert.equal(after.seo.robots, INDEXED);
		assert.equal(after.seo.xRobotsTag, null);
		assert.deepEqual(after.seoEdited, ["robots"]);
	});

	it("falls back to a plain value when the site names no usual one", () => {
		const page = read("content/pages/services.json");
		page.seo.robots = "noindex, follow";
		write("content/pages/services.json", page);
		run("set", { path: "/services/", title: TITLE, description: DESCRIPTION, hidden: false });
		assert.equal(read("content/pages/services.json").seo.robots, "index, follow");
	});

	it("leaves the robots value alone when hidden is not sent, or is the same", () => {
		listed();
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		let page = read("content/pages/services.json");
		assert.equal(page.seo.robots, INDEXED);
		assert.deepEqual(page.seoEdited, ["title"]);
		run("set", { path: "/services/", title: "Newer title", description: DESCRIPTION, hidden: false });
		page = read("content/pages/services.json");
		assert.equal(page.seo.robots, INDEXED);
		assert.deepEqual(page.seoEdited, ["title"]);
	});

	it("keeps what was already recorded when a page is then hidden", () => {
		listed();
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION, hidden: true });
		assert.deepEqual(read("content/pages/services.json").seoEdited, ["title", "robots"]);
		run("set", { path: "/services/", title: "New title", description: "New description.", hidden: true });
		assert.deepEqual(read("content/pages/services.json").seoEdited, ["title", "robots", "description"]);
	});

	it("refuses to hide the home page, and changes nothing", () => {
		const before = readFileSync(path.join(site, "content/pages/home.json"), "utf8");
		const result = run("set", { path: "/", title: "Home | Example", description: "", hidden: true });
		assert.equal(result.ok, false);
		assert.equal(result.reason, "invalid");
		assert.match(result.error ?? "", /home page/i);
		assert.equal(readFileSync(path.join(site, "content/pages/home.json"), "utf8"), before);
	});

	it("can show a home page that was hidden already", () => {
		const home = read("content/pages/home.json");
		home.seo.robots = "noindex, follow";
		write("content/pages/home.json", home);
		const result = run("set", { path: "/", title: "Home | Example", description: "", hidden: false });
		assert.equal(result.ok, true);
		assert.equal(read("content/pages/home.json").seo.robots, "index, follow");
	});

	it("says nothing changed when hidden is all that was sent and it is the same", () => {
		listed();
		const result = run("set", { path: "/services/", title: TITLE, description: DESCRIPTION, hidden: false });
		assert.equal(result.reason, "unchanged");
	});

	it("refuses a value that is not yes or no", () => {
		listed();
		const before = readFileSync(path.join(site, "content/pages/services.json"), "utf8");
		const result = run("set", { path: "/services/", title: TITLE, description: DESCRIPTION, hidden: "yes" });
		assert.equal(result.reason, "invalid");
		assert.equal(readFileSync(path.join(site, "content/pages/services.json"), "utf8"), before);
	});

	it("is shown in the list of every page", () => {
		listed();
		run("set", { path: "/services/", title: TITLE, description: DESCRIPTION, hidden: true });
		const result = run("list", {}) as unknown as { pages: { path: string; hidden: boolean; edited: boolean }[] };
		const page = result.pages.find((entry) => entry.path === "/services/");
		assert.equal(page?.hidden, true);
		assert.equal(page?.edited, true);
		assert.equal(result.pages.find((entry) => entry.path === "/")?.hidden, false);
	});

});






describe("listing every page's title and description", () => {

	it("lists each page the site keeps a title for", () => {
		const result = run("list", {}) as unknown as { ok: boolean; pages: { path: string; kind: string; type: string; title: string; description: string; hidden: boolean; edited: boolean }[] };
		assert.equal(result.ok, true);
		assert.deepEqual(result.pages.map((page) => page.path).sort(), ["/", "/café/", "/category/tile/", "/services/"]);
		assert.deepEqual(result.pages.find((page) => page.path === "/services/"), { path: "/services/", kind: "entry", type: "page", title: TITLE, description: DESCRIPTION, hidden: false, edited: false });
		assert.deepEqual(result.pages.find((page) => page.path === "/category/tile/"), { path: "/category/tile/", kind: "listing", type: "category", title: "Tile Archives", description: "Posts about tile.", hidden: false, edited: false });
		assert.equal(result.pages.find((page) => page.path === "/")?.description, "");
	});

	it("leaves out a page with no stored title, and a route that points out of the content folder", () => {
		const result = run("list", {}) as unknown as { pages: { path: string }[] };
		assert.equal(result.pages.some((page) => page.path === "/no-seo/" || page.path === "/escape/"), false);
	});

	it("marks a page the owner has changed", () => {
		run("set", { path: "/services/", title: "New title", description: DESCRIPTION });
		const result = run("list", {}) as unknown as { pages: { path: string; title: string; edited: boolean }[] };
		const page = result.pages.find((entry) => entry.path === "/services/");
		assert.equal(page?.title, "New title");
		assert.equal(page?.edited, true);
	});

	it("says so when the site is not set up for this", () => {
		rmSync(path.join(site, "harness.config.json"));
		assert.equal(run("list", {}).reason, "special");
	});

	// A real site has hundreds of pages: far more output than a pipe holds
	// at once. The answer used to arrive cut short.
	it("returns the whole list for a large site", () => {
		const routes: Record<string, unknown> = {};
		for (let i = 0; i < 1500; i += 1) {
			routes[`/page-${i}/`] = { kind: "entry", file: `pages/p${i}.json`, type: "page" };
			write(`content/pages/p${i}.json`, { seo: { title: `Title ${i} `.repeat(6), description: `Description ${i} `.repeat(12), og: {}, twitter: {} }, jsonLd: [] });
		}
		write("content/routes.json", routes);
		const result = run("list", {}) as unknown as { ok: boolean; pages: unknown[] };
		assert.equal(result.ok, true);
		assert.equal(result.pages.length, 1500);
	});

});






describe("listing the site's own pages, for the page tree", () => {

	type Pages = { ok: boolean; reason?: string; pages: { path: string; title: string }[] };

	it("lists pages only: no posts, archives or other content types", () => {
		const routes = read("content/routes.json");
		routes["/2024/05/a-post/"] = { kind: "entry", file: "posts/a-post.json", type: "post" };
		routes["/projects/kitchen/"] = { kind: "entry", file: "projects/kitchen.json", type: "project" };
		write("content/routes.json", routes);
		write("content/posts/a-post.json", { title: "A post" });
		write("content/projects/kitchen.json", { title: "Kitchen" });
		const result = run("pages", {}) as unknown as Pages;
		assert.equal(result.ok, true);
		assert.deepEqual(result.pages.map((page) => page.path), ["/", "/absolute/", "/café/", "/escape/", "/no-seo/", "/services/"]);
	});

	it("names each page by its own title, and a page it cannot read by its heading", () => {
		const routes = read("content/routes.json");
		routes["/about/"] = { kind: "entry", file: "pages/missing.json", type: "page", heading: "About us" };
		write("content/routes.json", routes);
		const pages = (run("pages", {}) as unknown as Pages).pages;
		assert.equal(pages.find((page) => page.path === "/services/")?.title, "Services");
		assert.equal(pages.find((page) => page.path === "/about/")?.title, "About us");
		// A route that points out of the content folder is listed, but nothing is read through it.
		assert.equal(pages.find((page) => page.path === "/escape/")?.title, "");
	});

	it("turns the entities WordPress writes in titles back into characters", () => {
		write("content/pages/services.json", { title: "Kitchens &amp; Baths &#8211; Tom&#8217;s <em>Pick</em>" });
		const pages = (run("pages", {}) as unknown as Pages).pages;
		assert.equal(pages.find((page) => page.path === "/services/")?.title, "Kitchens & Baths – Tom’s Pick");
	});

	it("passes on the site's menus: labels, addresses and nesting only, every item in its place", () => {
		write("content/menus.json", [
			{ location: "nav:top", items: [
				{ label: "Services &amp; More", href: "/services/", id: 9, classes: ["x"], children: [
					{ label: "Caf\u00e9", href: "/caf\u00e9/", children: [] },
				] },
				"not an item",
			] },
		]);
		const result = run("pages", {}) as unknown as { menus: unknown };
		assert.deepEqual(result.menus, [
			{ location: "nav:top", items: [
				{ label: "Services & More", href: "/services/", children: [
					{ label: "Caf\u00e9", href: "/caf\u00e9/", children: [] },
				] },
				// Not an item, but kept as an empty one: a new page's place in the
				// menu is given by position.
				{ label: "", href: null, children: [] },
			] },
		]);
	});

	it("names each page's content file, for telling new and changed pages apart", () => {
		const pages = (run("pages", {}) as unknown as { pages: { path: string; file: string | null }[] }).pages;
		assert.equal(pages.find((page) => page.path === "/services/")?.file, "content/pages/services.json");
		assert.equal(pages.find((page) => page.path === "/escape/")?.file, null);
	});

	it("passes on no menus when the site keeps none", () => {
		assert.deepEqual((run("pages", {}) as unknown as { menus: unknown }).menus, []);
	});

	it("always lists the home page, even when it is an archive of posts", () => {
		const routes = read("content/routes.json");
		routes["/"] = { kind: "listing", file: "listings/home.json", type: "post" };
		write("content/routes.json", routes);
		const pages = (run("pages", {}) as unknown as Pages).pages;
		assert.equal(pages[0].path, "/");
		assert.equal(pages[0].title, "Home");
	});

	it("says so when the site is not set up for this", () => {
		rmSync(path.join(site, "harness.config.json"));
		assert.equal(run("pages", {}).reason, "special");
	});

});






describe("adding a new page", () => {

	type Added = { ok: boolean; reason?: string; error?: string; path?: string; title?: string; file?: string; inMenu?: boolean };

	const MENU = [
		{ location: "nav:top", items: [
			{ label: "Home", href: "/", children: [] },
			{ label: "Services", href: "/services/", children: [
				{ label: "Tile", href: "/tile/", children: [] },
			] },
		] },
		{ location: "footer:links", items: [] },
	];

	function add(payload: unknown) {
		return run("add", payload) as unknown as Added;
	}

	beforeEach(() => {
		write("content/site.json", { origin: "https://example.com", name: "Example Co", trailingSlash: true, lang: "en-US" });
		write("content/menus.json", MENU, "\t");
		write("content/pages/home.json", {
			id: 40, type: "page", title: "Home",
			seo: {
				title: "Home | Example", description: null, robots: "index, follow",
				og: { "og:site_name": "Example Co", "og:locale": "en_US", "og:image": "https://example.com/share.png", "og:title": "Home | Example", "og:url": "https://example.com/" },
				twitter: { "twitter:card": "summary", "twitter:site": "example", "twitter:title": "Home | Example" },
			},
			jsonLd: [],
		});
		write("content/pages/services.json", { ...servicesPage(), id: 77 });
	});

	it("writes a page at the top level, outside the menu", () => {
		const result = add({ title: "Kitchen Remodeling", parent: null, menu: null });
		assert.deepEqual(result, { ok: true, path: "/kitchen-remodeling/", title: "Kitchen Remodeling", file: "content/pages/kitchen-remodeling.json", inMenu: false });
		// No heading on the route: the starter hero in the body holds the title.
		assert.deepEqual(read("content/routes.json")["/kitchen-remodeling/"], { kind: "entry", file: "pages/kitchen-remodeling.json", type: "page", heading: null });
		const page = read("content/pages/kitchen-remodeling.json");
		assert.equal(page.type, "page");
		assert.equal(page.title, "Kitchen Remodeling");
		assert.match(page.html, /<section class="hx-hero">/);
		assert.match(page.html, /<h1 class="hx-hero__title">Kitchen Remodeling<\/h1>/);
		assert.match(page.html, /<p class="hx-hero__eyebrow">Example Co<\/p>/);
		// No contact page on this site, so no button.
		assert.doesNotMatch(page.html, /hx-hero__button"/);
		assert.equal(page.parent, 0);
		assert.equal(page.id, 78);
		assert.equal(page.seo.title, "Kitchen Remodeling | Example Co");
		assert.equal(page.seo.canonical, "https://example.com/kitchen-remodeling/");
		assert.equal(page.seo.robots, "index, follow");
		// The site-wide tags come from the home page; the page's own are its own.
		assert.equal(page.seo.og["og:image"], "https://example.com/share.png");
		assert.equal(page.seo.og["og:url"], "https://example.com/kitchen-remodeling/");
		assert.equal(page.seo.og["og:title"], "Kitchen Remodeling | Example Co");
		assert.equal(page.seo.twitter["twitter:site"], "example");
		assert.deepEqual(read("content/menus.json"), MENU);
	});

	it("gives the starter hero a button to the site's contact page, and escapes the title", () => {
		const routes = read("content/routes.json");
		routes["/contact-us/"] = { kind: "entry", file: "pages/home.json", type: "page" };
		write("content/routes.json", routes);
		add({ title: 'Tom & Jerry\'s "Den"', parent: null, menu: null });
		const html = read("content/pages/tom-and-jerry-s-den.json").html;
		assert.match(html, /<a class="hx-hero__button" href="\/contact-us\/">Get in touch<\/a>/);
		assert.match(html, /Tom &amp; Jerry's &quot;Den&quot;/);
	});

	it("gives the hero's title the site's own heading font and colour, when the site names them", () => {
		// No stylesheet: the title keeps what the page gives it.
		add({ title: "Plain", parent: null, menu: null });
		assert.doesNotMatch(read("content/pages/plain.json").html, /\.hx-hero__title\{font-family:var\(/);
		// The stock theme name alone is used, as a last resort.
		write("app/globals.css", "@theme inline {\n  --font-heading: var(--font-sans);\n}\n");
		add({ title: "Stock", parent: null, menu: null });
		assert.match(read("content/pages/stock.json").html, /\.hx-hero__title\{font-family:var\(--font-heading,inherit\);\}/);
		// The site's own names win, for the font and for the colour.
		write("components/site/site.css", ":root {\n  --acme-red: #d2202f;\n  --acme-heading: #333;\n  --acme-heading-font: var(--font-poppins), Helvetica;\n}\n");
		add({ title: "Branded", parent: null, menu: null });
		assert.match(read("content/pages/branded.json").html, /\.hx-hero__title\{font-family:var\(--acme-heading-font,inherit\);color:var\(--acme-heading,inherit\);\}/);
	});

	it("lists a page still showing its starter text, for Publish to refuse, until it is replaced", () => {
		// The line Publish looks for is the line the helper writes.
		assert.ok(PAGE_SEO_HELPER.includes(`const STARTER_LEAD = "${STARTER_HERO_LEAD}";`));
		type Starters = { ok: boolean; pages: { path: string; title: string }[] };
		assert.deepEqual((run("starters", {}) as unknown as Starters).pages, []);
		add({ title: "Gallery", parent: null, menu: null });
		assert.deepEqual((run("starters", {}) as unknown as Starters).pages, [{ path: "/gallery/", title: "Gallery" }]);
		const page = read("content/pages/gallery.json");
		page.html = page.html.replace(STARTER_HERO_LEAD, "Photos of our recent work.");
		write("content/pages/gallery.json", page);
		assert.deepEqual((run("starters", {}) as unknown as Starters).pages, []);
	});

	// A site with no page of its own yet has no pages folder. Writing the
	// first one used to crash on the missing folder.
	it("makes the pages folder when the site has none yet", () => {
		rmSync(path.join(site, "content/pages"), { recursive: true, force: true });
		write("content/routes.json", { "/category/tile/": { kind: "listing", file: "listings/abc.json", type: "category" } });
		const result = add({ title: "First Page", parent: null, menu: null });
		assert.equal(result.ok, true);
		assert.equal(result.file, "content/pages/first-page.json");
		assert.equal(read("content/pages/first-page.json").title, "First Page");
	});

	it("lists the new page with the others", () => {
		add({ title: "Kitchen Remodeling", parent: null, menu: null });
		const pages = (run("pages", {}) as unknown as { pages: { path: string; title: string }[] }).pages;
		assert.ok(pages.some((page) => page.path === "/kitchen-remodeling/" && page.title === "Kitchen Remodeling"));
	});

	it("puts it under a page: the address under the parent's, last in its dropdown", () => {
		const result = add({ title: "Kitchens", parent: "/services/", menu: { location: "nav:top", trail: [1], label: "Services", mode: "inside" } });
		assert.equal(result.path, "/services/kitchens/");
		assert.equal(result.inMenu, true);
		assert.equal(read("content/pages/services-kitchens.json").parent, 77);
		assert.deepEqual(read("content/menus.json")[0].items[1].children, [
			{ label: "Tile", href: "/tile/", children: [] },
			{ label: "Kitchens", href: "/services/kitchens/", children: [] },
		]);
	});

	it("puts it right after a menu item", () => {
		add({ title: "Contact", parent: null, menu: { location: "nav:top", trail: [0], label: "Home", mode: "after" } });
		assert.deepEqual(read("content/menus.json")[0].items.map((item: { label: string }) => item.label), ["Home", "Contact", "Services"]);
	});

	it("keeps each file's own indentation", () => {
		add({ title: "Contact", parent: null, menu: { location: "nav:top", trail: [0], label: "Home", mode: "after" } });
		assert.match(readFileSync(path.join(site, "content/menus.json"), "utf8"), /^\[\n\t\{/);
		assert.match(readFileSync(path.join(site, "content/routes.json"), "utf8"), /^\{\n {2}"/);
	});

	it("writes nothing when the menu changed since the tree was loaded", () => {
		const routesBefore = readFileSync(path.join(site, "content/routes.json"), "utf8");
		const result = add({ title: "Kitchens", parent: "/services/", menu: { location: "nav:top", trail: [1], label: "Our Services", mode: "inside" } });
		assert.equal(result.reason, "special");
		assert.equal(readFileSync(path.join(site, "content/routes.json"), "utf8"), routesBefore);
		assert.equal(existsSync(path.join(site, "content/pages/services-kitchens.json")), false);
	});

	it("refuses an address that is taken or redirects", () => {
		assert.equal(add({ title: "Services", parent: null, menu: null }).reason, "unchanged");
		write("content/redirects.json", [{ source: "/old-page", destination: "/", statusCode: 301 }]);
		assert.equal(add({ title: "Old Page", parent: null, menu: null }).reason, "unchanged");
	});

	it("refuses a name with nothing to make an address from, or a parent that is not a page", () => {
		assert.equal(add({ title: "   ", parent: null, menu: null }).reason, "invalid");
		assert.equal(add({ title: "!!!", parent: null, menu: null }).reason, "invalid");
		assert.equal(add({ title: "Tile", parent: "/category/tile/", menu: null }).reason, "not-found");
	});

	it("makes the address plain and the title as typed", () => {
		const result = add({ title: "Café & Bar  <b>Menu</b>", parent: null, menu: null });
		assert.equal(result.path, "/cafe-and-bar-menu/");
		assert.equal(result.title, "Café & Bar Menu");
	});

	it("follows the site's rule for the last slash", () => {
		write("content/site.json", { origin: "https://example.com", name: "Example Co", trailingSlash: false });
		assert.equal(add({ title: "Gallery", parent: null, menu: null }).path, "/gallery");
	});

	it("takes a new page out again, leaving every file as it was", () => {
		const routesBefore = readFileSync(path.join(site, "content/routes.json"), "utf8");
		const menusBefore = readFileSync(path.join(site, "content/menus.json"), "utf8");
		add({ title: "Kitchens", parent: "/services/", menu: { location: "nav:top", trail: [1], label: "Services", mode: "inside" } });
		const result = run("remove", { path: "/services/kitchens/" }) as unknown as { ok: boolean; path: string; file: string; menus: number };
		assert.deepEqual(result, { ok: true, path: "/services/kitchens/", file: "content/pages/services-kitchens.json", menus: 1 });
		assert.equal(readFileSync(path.join(site, "content/routes.json"), "utf8"), routesBefore);
		assert.equal(readFileSync(path.join(site, "content/menus.json"), "utf8"), menusBefore);
		assert.equal(existsSync(path.join(site, "content/pages/services-kitchens.json")), false);
	});

	it("finds the page however its address is written", () => {
		add({ title: "Gallery", parent: null, menu: null });
		assert.equal((run("remove", { path: "/gallery" }) as unknown as Added).ok, true);
		assert.equal(read("content/routes.json")["/gallery/"], undefined);
	});

	it("refuses a page with pages under it, by address or in the menu", () => {
		add({ title: "Kitchens", parent: "/services/", menu: null });
		assert.equal(run("remove", { path: "/services/" }).reason, "special");
		assert.ok(existsSync(path.join(site, "content/pages/services.json")));
		write("content/menus.json", [{ location: "nav:top", items: [
			{ label: "Gallery", href: "/gallery/", children: [{ label: "Tile", href: "/tile/", children: [] }] },
		] }]);
		add({ title: "Gallery", parent: null, menu: null });
		assert.equal(run("remove", { path: "/gallery/" }).reason, "special");
		assert.ok(read("content/routes.json")["/gallery/"]);
	});

	it("refuses the home page, an archive and an address that is not a page", () => {
		assert.equal(run("remove", { path: "/" }).reason, "not-found");
		assert.equal(run("remove", { path: "/category/tile/" }).reason, "not-found");
		assert.equal(run("remove", { path: "/nowhere/" }).reason, "not-found");
	});

	it("moves an item from one dropdown into another, and nothing else", () => {
		const routesBefore = readFileSync(path.join(site, "content/routes.json"), "utf8");
		const result = run("move", { from: { location: "nav:top", trail: [1, 0], label: "Tile" }, path: "/tile/", to: { location: "nav:top", trail: [0], label: "Home", mode: "after" } }) as unknown as { ok: boolean; inMenu: boolean };
		assert.equal(result.ok, true);
		assert.deepEqual(read("content/menus.json")[0].items.map((item: { label: string }) => item.label), ["Home", "Tile", "Services"]);
		assert.deepEqual(read("content/menus.json")[0].items[2].children, []);
		assert.equal(readFileSync(path.join(site, "content/routes.json"), "utf8"), routesBefore);
	});

	it("puts a page that was not in the menu in, under its own title", () => {
		run("move", { from: null, path: "/services/", to: { location: "nav:top", trail: [0], label: "Home", mode: "before" } });
		assert.deepEqual(read("content/menus.json")[0].items[0], { label: "Services", href: "/services/", children: [] });
	});

	it("takes an item out of the menu, but not one with items under it", () => {
		assert.equal((run("move", { from: { location: "nav:top", trail: [1, 0], label: "Tile" }, path: "/tile/", to: null }) as unknown as Added).ok, true);
		assert.deepEqual(read("content/menus.json")[0].items[1].children, []);
		const menusBefore = readFileSync(path.join(site, "content/menus.json"), "utf8");
		write("content/menus.json", MENU, "\t");
		assert.equal(run("move", { from: { location: "nav:top", trail: [1], label: "Services" }, path: "/services/", to: null }).reason, "special");
		assert.notEqual(menusBefore, "");
	});

	it("names the items under one that cannot leave the menu, shown in the tree or not", () => {
		write("content/menus.json", [{ location: "nav:top", items: [
			{ label: "Services", href: "/services/", children: [{ label: "Meet the Team", href: "/services/#team", children: [] }] },
		] }]);
		const result = run("move", { from: { location: "nav:top", trail: [0], label: "Services" }, path: "/services/", to: null });
		assert.equal(result.reason, "special");
		assert.match(result.error ?? "", /\u201cMeet the Team\u201d sits under this one/);
	});

	it("keeps a page's short menu label when it leaves the menu, and gives it back", () => {
		write("content/menus.json", [{ location: "nav:top", items: [
			{ label: "Home", href: "/", children: [] },
			{ label: "What we do", href: "/services/", children: [] },
		] }]);
		run("move", { from: { location: "nav:top", trail: [1], label: "What we do" }, path: "/services/", to: null });
		assert.equal(read("content/pages/services.json").menuLabel, "What we do");
		run("move", { from: null, path: "/services/", to: { location: "nav:top", trail: [0], label: "Home", mode: "after" } });
		assert.deepEqual(read("content/menus.json")[0].items[1], { label: "What we do", href: "/services/", children: [] });
	});

	it("does not touch the page's file when its label is its title, or another menu still has the label", () => {
		const before = readFileSync(path.join(site, "content/pages/services.json"), "utf8");
		// The fixture's label is the page's title ("Services").
		write("content/menus.json", [{ location: "nav:top", items: [{ label: "Services", href: "/services/", children: [] }] }]);
		run("move", { from: { location: "nav:top", trail: [0], label: "Services" }, path: "/services/", to: null });
		assert.equal(readFileSync(path.join(site, "content/pages/services.json"), "utf8"), before);
		// A different label, but the footer menu keeps it.
		write("content/menus.json", [
			{ location: "nav:top", items: [{ label: "Our work", href: "/services/", children: [] }] },
			{ location: "footer:links", items: [{ label: "Our work", href: "/services/", children: [] }] },
		]);
		run("move", { from: { location: "nav:top", trail: [0], label: "Our work" }, path: "/services/", to: null });
		assert.equal(readFileSync(path.join(site, "content/pages/services.json"), "utf8"), before);
		// And coming back, it takes the footer's label.
		write("content/menus.json", [
			{ location: "nav:top", items: [{ label: "Home", href: "/", children: [] }] },
			{ location: "footer:links", items: [{ label: "Our work", href: "/services/", children: [] }] },
		]);
		run("move", { from: null, path: "/services/", to: { location: "nav:top", trail: [0], label: "Home", mode: "after" } });
		assert.equal(read("content/menus.json")[0].items[1].label, "Our work");
	});

	it("refuses to put an item inside itself, or to write a menu that changed", () => {
		const before = readFileSync(path.join(site, "content/menus.json"), "utf8");
		assert.equal(run("move", { from: { location: "nav:top", trail: [1], label: "Services" }, path: "/services/", to: { location: "nav:top", trail: [1, 0], label: "Tile", mode: "inside" } }).reason, "invalid");
		assert.equal(run("move", { from: { location: "nav:top", trail: [1], label: "Our Services" }, path: "/services/", to: { location: "nav:top", trail: [0], label: "Home", mode: "after" } }).reason, "special");
		assert.equal(readFileSync(path.join(site, "content/menus.json"), "utf8"), before);
	});

	it("never writes outside the content folder", () => {
		const result = add({ title: "../../etc", parent: null, menu: null });
		assert.equal(result.path, "/etc/");
		assert.equal(result.file, "content/pages/etc.json");
	});

});
