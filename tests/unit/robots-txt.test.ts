// @/tests/unit/robots-txt.test.ts
//
// Reading and changing a site's robots.txt
// (services/dev-environment/helpers/robots-txt.ts). The helper is the script
// the sandbox runs; here it runs against a small site in a temporary folder.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ROBOTS_TXT_HELPER, ROBOTS_TXT_MOST } from "@/services/dev-environment/helpers/robots-txt";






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


type Result = { ok: boolean; reason?: string; error?: string; text?: string; sitemapLine?: string; edited?: boolean; blocksAll?: boolean; removedSitemapLines?: number };


// Run the helper the way runHelper runs it in the sandbox.
function run(command: string, payload: unknown = {}): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), ROBOTS_TXT_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify(payload));
	const result = spawnSync("node", [path.join(dir, "helper.mjs"), command, path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(result.stderr, "", "the helper must not crash");
	return JSON.parse(result.stdout) as Result;
}


// A migrated site's file, as WordPress served it: Windows line endings, its
// own sitemap line, and a rule that shuts one named crawler out.
const SOURCE = "User-agent: *\r\nDisallow: /wp-admin/\r\nAllow: /wp-admin/admin-ajax.php\r\n\r\nUser-agent: SemrushBot\r\nDisallow: /\r\n\r\n# Link to your sitemap\r\nSitemap: https://example.com/sitemaps.xml\n";
const SHOWN = "User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\n\nUser-agent: SemrushBot\nDisallow: /\n\n# Link to your sitemap";


function siteJson() {
	return { origin: "https://example.com", name: "Example", trailingSlash: true, sitemaps: ["https://example.com/sitemaps.xml"], robotsTxt: SOURCE, icons: [] };
}


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-robots-"));
	site = path.join(root, "app");
	mkdirSync(site);
	write("content/routes.json", { "/": { kind: "entry", file: "pages/home.json", type: "page" } });
	write("content/site.json", siteJson());
	write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" } });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






describe("reading a site's robots.txt", () => {

	it("shows the rules without the sitemap line, which the site adds itself", () => {
		assert.deepEqual(run("info"), { ok: true, text: SHOWN, sitemapLine: "Sitemap: https://example.com/sitemap.xml", edited: false, blocksAll: false });
	});

	it("shows an empty box for a site with no rules", () => {
		write("content/site.json", { ...siteJson(), robotsTxt: null });
		assert.equal(run("info").text, "");
	});

	it("reads the file the site's settings name", () => {
		write("content/data/site.json", { ...siteJson(), robotsTxt: "User-agent: *\nDisallow: /named/\n" });
		write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" }, blog: { siteFile: "content/data/site.json" } });
		assert.equal(run("info").text, "User-agent: *\nDisallow: /named/");
	});

	it("says so when the site is not set up for this, or names a file outside its content", () => {
		write("harness.config.json", { version: 1 });
		assert.equal(run("info").reason, "special");
		write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" }, blog: { siteFile: "../package.json" } });
		assert.equal(run("info").reason, "special");
		write("harness.config.json", { version: 2, seo: { routesFile: "content/routes.json" } });
		assert.equal(run("info").reason, "special");
	});

});






describe("changing a site's robots.txt", () => {

	const NEW = `${SHOWN}\n\nUser-agent: *\nDisallow: /test-only/`;

	it("saves the new rules, and keeps what the site had before", () => {
		const result = run("set", { text: NEW });
		assert.equal(result.ok, true);
		assert.equal(result.text, NEW);
		assert.equal(result.edited, true);
		const after = read("content/site.json");
		assert.equal(after.robotsTxt, `${NEW}\n`);
		assert.equal(after.robotsTxtEdited, true);
		assert.equal(after.robotsTxtSource, SOURCE);
	});

	it("touches nothing else in the file, and keeps how it was written", () => {
		write("content/site.json", siteJson(), "\t");
		run("set", { text: NEW });
		const raw = readFileSync(path.join(site, "content/site.json"), "utf8");
		assert.match(raw, /^\{\n\t"origin"/);
		assert.equal(raw.endsWith("}\n"), true);
		const { robotsTxt, robotsTxtEdited, robotsTxtSource, ...rest } = read("content/site.json");
		const { robotsTxt: before, ...original } = siteJson();
		assert.deepEqual(rest, original);
		assert.deepEqual(Object.keys(read("content/site.json")).slice(0, 6), Object.keys(siteJson()));
		assert.ok(robotsTxt && robotsTxtEdited && robotsTxtSource && before);
	});

	it("does not replace the original on a second edit", () => {
		run("set", { text: NEW });
		run("set", { text: "User-agent: *\nDisallow: /second/" });
		const after = read("content/site.json");
		assert.equal(after.robotsTxt, "User-agent: *\nDisallow: /second/\n");
		assert.equal(after.robotsTxtSource, SOURCE);
	});

	it("takes out sitemap lines and says how many", () => {
		const result = run("set", { text: "User-agent: *\nDisallow: /a/\nSitemap: https://example.com/old.xml\nsitemap: https://example.com/other.xml" });
		assert.equal(result.removedSitemapLines, 2);
		assert.equal(read("content/site.json").robotsTxt, "User-agent: *\nDisallow: /a/\n");
	});

	it("saves an empty box as no rules", () => {
		const result = run("set", { text: "  \n\n" });
		assert.equal(result.ok, true);
		assert.equal(result.text, "");
		assert.equal(read("content/site.json").robotsTxt, null);
	});

	it("accepts fields it does not know, comments and Windows line endings", () => {
		const result = run("set", { text: "# Notes\r\nUser-agent: *\r\nCrawl-delay: 10\r\nContent-Signal: search=yes, ai-train=no\r\nDisallow: /x/ # why\r\n" });
		assert.equal(result.ok, true);
		assert.equal(read("content/site.json").robotsTxt, "# Notes\nUser-agent: *\nCrawl-delay: 10\nContent-Signal: search=yes, ai-train=no\nDisallow: /x/ # why\n");
	});

	it("says nothing changed when the text is what is shown", () => {
		const before = readFileSync(path.join(site, "content/site.json"), "utf8");
		assert.equal(run("set", { text: SHOWN }).reason, "unchanged");
		assert.equal(run("set", { text: `${SHOWN}\n\n` }).reason, "unchanged");
		assert.equal(readFileSync(path.join(site, "content/site.json"), "utf8"), before);
	});

	for (const [name, text, expected] of [
		["a line that is not a rule or a comment", "User-agent: *\nplease do not crawl", /Line 2/],
		["markup", "<script>alert(1)</script>", /Line 1/],
		["a control character", "User-agent: *\nDisallow: /a\u0000b", /characters/],
		["a text that is too long", `# ${"x".repeat(ROBOTS_TXT_MOST)}`, /at most/],
	] as const) {
		it(`refuses ${name}, and changes nothing`, () => {
			const before = readFileSync(path.join(site, "content/site.json"), "utf8");
			const result = run("set", { text });
			assert.equal(result.ok, false);
			assert.equal(result.reason, "invalid");
			assert.match(result.error ?? "", expected);
			assert.equal(readFileSync(path.join(site, "content/site.json"), "utf8"), before);
		});
	}

	it("refuses a request with no text", () => {
		assert.equal(run("set", {}).reason, "invalid");
		assert.equal(run("set", { text: 5 }).reason, "invalid");
	});

});






describe("rules that shut every search engine out", () => {

	const BLOCK = "User-agent: *\nDisallow: /";

	it("are refused until the owner confirms, and nothing is written", () => {
		const before = readFileSync(path.join(site, "content/site.json"), "utf8");
		const result = run("set", { text: BLOCK });
		assert.equal(result.ok, false);
		assert.equal(result.reason, "blocks-all");
		assert.equal(readFileSync(path.join(site, "content/site.json"), "utf8"), before);
	});

	it("are saved once confirmed, and reported as blocking", () => {
		const result = run("set", { text: BLOCK, confirmBlockAll: true });
		assert.equal(result.ok, true);
		assert.equal(result.blocksAll, true);
		assert.equal(run("info").blocksAll, true);
	});

	for (const [name, text] of [
		["shares its group with other crawlers", "User-agent: Googlebot\nUser-agent: *\nDisallow: /"],
		["uses a wildcard, odd spacing or other capitals", "user-agent:*\nDISALLOW :  /*   # all of it"],
		["comes after another group", "User-agent: Bingbot\nAllow: /\n\nUser-agent: *\nAllow: /public/\nDisallow: /"],
	] as const) {
		it(`are caught when the rule ${name}`, () => {
			assert.equal(run("set", { text }).reason, "blocks-all");
		});
	}

	for (const [name, text] of [
		["only a named crawler is shut out", "User-agent: SemrushBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/"],
		["everything is allowed", "User-agent: *\nDisallow:"],
		["a folder is disallowed", "User-agent: *\nDisallow: /wp-admin/"],
		["the named crawler's group ends before the rules for everyone", "User-agent: MJ12bot\nDisallow: /\nUser-agent: *\nAllow: /"],
	] as const) {
		it(`are not confused with a file where ${name}`, () => {
			const result = run("set", { text });
			assert.equal(result.ok, true);
			assert.equal(result.blocksAll, false);
		});
	}

});






describe("restoring the original", () => {

	it("puts back what the site had, word for word, and clears the record", () => {
		const before = readFileSync(path.join(site, "content/site.json"), "utf8");
		run("set", { text: "User-agent: *\nDisallow: /a/" });
		const result = run("set", { restore: true });
		assert.equal(result.ok, true);
		assert.equal(result.text, SHOWN);
		assert.equal(result.edited, false);
		assert.equal(readFileSync(path.join(site, "content/site.json"), "utf8"), before);
	});

	it("puts back 'no rules' for a site that had none", () => {
		write("content/site.json", { ...siteJson(), robotsTxt: null });
		run("set", { text: "User-agent: *\nDisallow: /a/" });
		run("set", { restore: true });
		const after = read("content/site.json");
		assert.equal(after.robotsTxt, null);
		assert.equal("robotsTxtSource" in after, false);
		assert.equal("robotsTxtEdited" in after, false);
	});

	it("says so when there is nothing to restore", () => {
		assert.equal(run("set", { restore: true }).reason, "unchanged");
	});

});
