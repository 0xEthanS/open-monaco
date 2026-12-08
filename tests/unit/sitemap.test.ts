// @/tests/unit/sitemap.test.ts
//
// Reading a site's sitemap for the read-only "Sitemap" dialog
// (lib/sitemap.ts): a list of pages, a list of other sitemaps, and things
// that are neither. The XML comes from the site, and one part of it (a
// child sitemap's address) ends up in a command line, so that part is tested
// with addresses that must not get through.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { childSitemapPath, parseSitemap, sitemapAddress, sitemapPath } from "@/lib/sitemap";






const pagesXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url>
<loc>https://example.com/</loc>
<lastmod>2026-11-02T10:15:00.000Z</lastmod>
<changefreq>weekly</changefreq>
</url>
<url><loc>https://example.com/services/bathrooms/</loc></url>
<url><loc>https://example.com/search?q=tile&amp;page=2</loc><lastmod>2025-07-30</lastmod></url>
</urlset>`;

const indexXml = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>https://example.com/post-sitemap.xml</loc><lastmod>2026-01-01</lastmod></sitemap>
<sitemap><loc><![CDATA[https://example.com/page-sitemap.xml]]></loc></sitemap>
</sitemapindex>`;


describe("reading a sitemap", () => {


	it("lists the pages, with the day each was last changed when the sitemap says", () => {
		assert.deepEqual(parseSitemap(pagesXml), {
			kind: "pages",
			entries: [
				{ loc: "https://example.com/", lastModified: "2026-11-02" },
				{ loc: "https://example.com/services/bathrooms/", lastModified: "" },
				{ loc: "https://example.com/search?q=tile&page=2", lastModified: "2025-07-30" },
			],
		});
	});


	it("tells a list of sitemaps from a list of pages", () => {
		const parsed = parseSitemap(indexXml);
		assert.equal(parsed.kind, "index");
		assert.deepEqual(parsed.entries.map((entry) => entry.loc), ["https://example.com/post-sitemap.xml", "https://example.com/page-sitemap.xml"]);
	});


	it("is nothing for what is not a sitemap", () => {
		assert.deepEqual(parseSitemap("<html><body>Not found</body></html>"), { kind: "none", entries: [] });
		assert.deepEqual(parseSitemap(""), { kind: "none", entries: [] });
		assert.deepEqual(parseSitemap(null), { kind: "none", entries: [] });
		assert.deepEqual(parseSitemap(undefined), { kind: "none", entries: [] });
	});


	it("is an empty list for a sitemap with no pages", () => {
		assert.deepEqual(parseSitemap("<urlset></urlset>"), { kind: "pages", entries: [] });
	});


	it("keeps only web addresses", () => {
		const parsed = parseSitemap("<urlset><url><loc>javascript:alert(1)</loc></url><url><loc>/relative/</loc></url><url><loc>https://example.com/ok/</loc></url><url><loc></loc></url></urlset>");
		assert.deepEqual(parsed.entries.map((entry) => entry.loc), ["https://example.com/ok/"]);
	});


});


describe("a page's address, as it is shown", () => {


	it("is the part after the site's name", () => {
		assert.equal(sitemapPath("https://example.com/"), "/");
		assert.equal(sitemapPath("https://example.com/services/bathrooms/"), "/services/bathrooms/");
		assert.equal(sitemapPath("https://example.com/search?q=tile&page=2"), "/search?q=tile&page=2");
		assert.equal(sitemapPath("https://example.com/caf%C3%A9/"), "/café/");
	});


	it("is the address itself when it cannot be read as one", () => {
		assert.equal(sitemapPath("not an address"), "not an address");
	});


});


describe("a sitemap named by a list of sitemaps", () => {


	it("is asked for by its path", () => {
		assert.equal(childSitemapPath("https://example.com/post-sitemap.xml"), "/post-sitemap.xml");
		assert.equal(childSitemapPath("https://example.com/sitemaps/pages-1.xml"), "/sitemaps/pages-1.xml");
	});


	it("is not asked for when its path is anything but a plain .xml path", () => {
		// The path goes into a command line inside the site's sandbox.
		assert.equal(childSitemapPath("https://example.com/sitemap.xml;rm -rf /"), null);
		assert.equal(childSitemapPath("https://example.com/$(whoami).xml"), null);
		assert.equal(childSitemapPath("https://example.com/a b.xml"), null);
		assert.equal(childSitemapPath("https://example.com/\"quoted\".xml"), null);
		assert.equal(childSitemapPath("https://example.com/sitemap.php"), null);
		assert.equal(childSitemapPath("https://example.com/"), null);
		assert.equal(childSitemapPath("not an address"), null);
	});


});


describe("where the sitemap is on the live site", () => {


	it("is /sitemap.xml at the site's own address", () => {
		assert.equal(sitemapAddress("https://example.com/services/bathrooms/"), "https://example.com/sitemap.xml");
	});


	it("is nothing when the sitemap is empty", () => {
		assert.equal(sitemapAddress(undefined), "");
		assert.equal(sitemapAddress("not an address"), "");
	});


});
