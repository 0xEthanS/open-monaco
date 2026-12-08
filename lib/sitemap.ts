// @/lib/sitemap.ts
//
// Reading a site's sitemap, for the read-only "Sitemap" dialog
// (components/seo/sitemap-dialog.tsx). The XML is the site's own
// /sitemap.xml, fetched inside its sandbox (getSitemap in
// services/dev-environment); this turns it into a list of pages.
//
// A sitemap is either a list of pages (<urlset>) or a list of other
// sitemaps (<sitemapindex>). Both are read with the same few patterns: the
// file is machine-written and flat, and a full XML parser would be a new
// dependency for a dozen lines. Plain text in, plain data out
// (tests/unit/sitemap.test.ts).




export type SitemapEntry = {
	// The address as the sitemap has it.
	loc: string;
	// "2026-11-20", or "" when the sitemap gives none.
	lastModified: string;
};

export type ParsedSitemap = {
	// "pages": a list of pages. "index": a list of other sitemaps.
	// "none": not a sitemap.
	kind: "pages" | "index" | "none";
	entries: SitemapEntry[];
};


// More than any site here has; a guard against a file that is not one.
export const SITEMAP_MOST = 5000;


function unescapeXml(value: string): string {
	return value
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&")
		.trim();
}


const inside = (block: string, tag: string) => unescapeXml(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block)?.[1] ?? "");




export function parseSitemap(xml: string | null | undefined): ParsedSitemap {


	if (typeof xml !== "string") {
		return { kind: "none", entries: [] };
	}
	const index = /<sitemapindex\b/i.test(xml);
	if (!index && !/<urlset\b/i.test(xml)) {
		return { kind: "none", entries: [] };
	}


	const entries: SitemapEntry[] = [];
	const blocks = new RegExp(index ? "<sitemap\\b[^>]*>([\\s\\S]*?)</sitemap>" : "<url\\b[^>]*>([\\s\\S]*?)</url>", "gi");
	for (let match = blocks.exec(xml); match && entries.length < SITEMAP_MOST; match = blocks.exec(xml)) {
		const loc = inside(match[1], "loc");
		// Only a web address is kept: it is shown, and may be opened.
		if (/^https?:\/\/[^\s<>"]+$/i.test(loc)) {
			entries.push({ loc, lastModified: inside(match[1], "lastmod").slice(0, 10) });
		}
	}


	return { kind: index ? "index" : "pages", entries };


}




// The part of an address after the site's name: "/services/bathrooms/".
// What a person recognises a page by; the whole address is the same for
// every line.
export function sitemapPath(loc: string): string {
	try {
		const url = new URL(loc);
		return decodeURI(url.pathname) + url.search;
	} catch {
		return loc;
	}
}


// A sitemap named by a sitemap index, as a path that can be asked of the
// site's own dev server. Null for anything that is not a plain .xml path:
// the path goes into a command line, and comes from the site.
export function childSitemapPath(loc: string): string | null {
	try {
		const path = new URL(loc).pathname;
		return /^\/[A-Za-z0-9._\/-]{1,200}\.xml$/.test(path) && !path.includes("..") ? path : null;
	} catch {
		return null;
	}
}


// Where the site's sitemap is on the live site, from any address in it.
export function sitemapAddress(loc: string | undefined): string {
	try {
		return loc ? `${new URL(loc).origin}/sitemap.xml` : "";
	} catch {
		return "";
	}
}
