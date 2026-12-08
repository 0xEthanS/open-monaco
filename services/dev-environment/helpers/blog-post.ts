// @/services/dev-environment/helpers/blog-post.ts
//
// Injected helper: read a site's blog settings, or add a blog post to it.
//
// This script is NOT installed in the sandbox. runHelper() (index.ts) writes
// it into a one-off folder outside the git working copy, runs it with Node
// from the site's folder, and removes it again. The only thing that lives in
// the site is harness.config.json, which tells this script where the site
// keeps its posts and how its URLs and SEO tags are formed.
//
//   node helper.mjs info                 -> categories, tags, authors, recent posts
//   node helper.mjs add  payload.json    -> writes the post, its route, and the
//                                           archive pages it belongs on
//   node helper.mjs posts                -> every post: address, title, date, categories
//                                           and its file (for the dashboard's list)
//   node helper.mjs find payload.json    -> { path }: is that address a blog post?
//                                           { post: { path, title } } or { post: null }
//   node helper.mjs get  payload.json    -> { path }: the post's fields, for the edit form
//   node helper.mjs update payload.json  -> { path, title, categories, tags, and any of
//                                           html, excerpt, seoTitle, seoDescription,
//                                           featuredImage }: rewrites the post and every
//                                           archive page that repeats its details. A field
//                                           left out is kept as it is. The address, date
//                                           and author never change.
//
// It prints one JSON object on stdout: { ok: true, ... } or
// { ok: false, error, field }. Nothing is written unless every check passes.
//
// It uses only Node's built-in modules, so it does not depend on what a site
// has installed.
//
// Like the other in-sandbox scripts this is a String.raw template, so it can't
// contain backticks or a dollar sign followed by a brace. After editing,
// write the string to a .mjs file and run node --check on it.




export const BLOG_POST_HELPER = String.raw`
import { existsSync, readdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const payloadFile = process.argv[3];
const root = process.cwd();

// The answer is written in full before the script ends. process.stdout.write
// followed by process.exit cut a long answer off at 64 KB (what a pipe holds):
// a long list of posts, or one long post, is longer than that.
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
function writeJson(file, value) {
	writeFileSync(path.join(root, file), JSON.stringify(value, null, 2) + "\n");
}


// ---------- The site's own settings ----------
const config = readJson("harness.config.json", null);
if (!config) fail("This site has no harness.config.json, so it cannot take blog posts yet.");
if (config.version !== 1) fail("This site's harness.config.json is version " + config.version + "; this helper understands version 1.");
const blog = config.blog;
if (!blog || !blog.enabled) fail("Blog posts are not turned on for this site.");

const site = readJson(blog.siteFile, null);
const routes = readJson(blog.routesFile, null);
const terms = readJson(blog.termsFile, {});
const authors = readJson(blog.authorsFile, []);
if (!site || !site.origin) fail("Could not read the site's settings (" + blog.siteFile + ").");
if (!routes) fail("Could not read the site's routes (" + blog.routesFile + ").");

const contentDir = path.dirname(blog.routesFile);

// Does the site have this file? In its public folder, or, for a site whose
// media is kept in the shared bucket, in the list of what is there
// (media-stored.json, beside the route table; citrus-graft and the Photos
// page keep it). Such a site has no image files in its own folders at all.
const storedMedia = {};
(function () {
	const list = readJson(contentDir + "/media-stored.json", null);
	(list && Array.isArray(list.files) ? list.files : []).forEach(function (address) {
		if (typeof address === "string") storedMedia[address] = true;
	});
})();
function siteHasFile(address) {
	if (storedMedia[address] === true) return true;
	try {
		if (storedMedia[decodeURIComponent(address)] === true) return true;
		return existsSync(path.join(root, "public", decodeURIComponent(address)));
	} catch (error) {
		return false;
	}
}
const categoryKey = blog.taxonomies.categories;
const tagKey = blog.taxonomies.tags;

function loadPosts() {
	const dir = path.join(root, blog.postsDir);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter(function (name) { return name.endsWith(".json"); })
		.map(function (name) { return readJson(path.join(blog.postsDir, name), null); })
		.filter(Boolean);
}
function newestFirst(a, b) {
	return String(b.dateGmt || b.date).localeCompare(String(a.dateGmt || a.date));
}


// ---------- info ----------
if (command === "info") {
	const posts = loadPosts().sort(newestFirst);
	const pick = function (list) {
		return (list || []).map(function (term) { return { slug: term.slug, name: term.name }; })
			.sort(function (a, b) { return a.name.localeCompare(b.name); });
	};
	finish({
		ok: true,
		siteName: site.name,
		origin: site.origin,
		urlPattern: blog.urlPattern,
		categories: pick(terms[categoryKey]),
		tags: pick(terms[tagKey]),
		authors: authors.map(function (author) { return { slug: author.slug, name: author.name }; }),
		defaultAuthor: blog.defaultAuthor,
		postCount: posts.length,
		recent: posts.slice(0, 8).map(function (post) { return { title: post.title, path: post.path, date: post.date }; }),
	});
}

// ---------- posts ----------
// Every post the site has, newest first, for the dashboard's list. Only a
// post the route table knows as one: a file left behind without a route is
// not on the site. The file is given so the caller can mark a post as new
// or changed from the working copy.
// citrus-graft keeps a copy of this rule (its harness-check command), to say
// how many posts this lists: change both together.
if (command === "posts") {
	const names = {};
	(terms[categoryKey] || []).forEach(function (term) { names[term.slug] = term.name; });
	const list = [];
	loadPosts().sort(newestFirst).forEach(function (post) {
		const route = post && typeof post.path === "string" ? routes[post.path] : null;
		if (!route || route.kind !== "entry" || route.type !== blog.postType) return;
		const slugs = post.terms && Array.isArray(post.terms[categoryKey]) ? post.terms[categoryKey] : [];
		list.push({
			path: post.path,
			title: post.title || "",
			date: post.date || "",
			categories: slugs.map(function (slug) { return names[slug] || slug; }),
			file: contentDir + "/" + route.file,
		});
	});
	finish({ ok: true, posts: list });
}

if (["add", "find", "get", "update"].indexOf(command) === -1) fail("Unknown command: " + command);


// ---------- add, find, get, update: what was sent ----------
let input = null;
try {
	input = JSON.parse(readFileSync(payloadFile, "utf8"));
} catch (error) {
	fail("Could not read the post that was sent.");
}

function text(value) {
	return typeof value === "string" ? value.trim() : "";
}
function escapeHtml(value) {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function plainText(html, limit) {
	const plain = html
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
		.replace(/\s+/g, " ")
		.trim();
	return limit && plain.length > limit ? plain.slice(0, limit).replace(/\s+\S*$/, "") + "…" : plain;
}
// A second line of defence: the Harness cleans the body before sending it, and
// this removes anything that could run code if something slipped through.
function safeHtml(html) {
	return html
		.replace(/<(script|style|iframe|object|embed|form|link|meta)\b[\s\S]*?<\/\1\s*>/gi, "")
		.replace(/<(script|style|iframe|object|embed|form|link|meta)\b[^>]*>/gi, "")
		.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
		.replace(/(href|src)\s*=\s*("|')\s*(javascript|data|vbscript):[^"']*\2/gi, '$1="#"');
}


// ---------- The standard body format ----------
// A site keeps each post's body as HTML in one narrow shape: the shape its post
// template styles, and the one the migration tool holds every post to (its
// verify step fails a site whose posts are outside it). The lists below are a
// copy of the ones in citrus-graft/services/migration/cli/lib/standard-html.ts; keep the
// two the same. A body that uses anything else is refused, with what was
// found, so nothing is ever dropped from a post without its author knowing.
const BODY_TAGS = "p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd a img picture source figure figcaption blockquote cite strong em b i u s del ins sub sup small mark abbr span br hr pre code table caption colgroup col thead tbody tfoot tr th td iframe".split(" ");
const BODY_ATTRIBUTES = {
	"*": "id class style title lang aria-label",
	a: "href target rel name download",
	img: "src alt width height srcset sizes loading decoding",
	source: "src srcset sizes media type",
	iframe: "src width height allow allowfullscreen loading frameborder referrerpolicy",
	td: "colspan rowspan headers",
	th: "colspan rowspan headers scope",
	col: "span",
	colgroup: "span",
	ol: "start reversed type",
	li: "value",
	blockquote: "cite",
};
const BODY_CLASS = /^(?:align(?:left|right|center|none|wide|full)|size-[\w-]+|wp-image-\d+|wp-caption(?:-text)?|wp-element-caption|wp-block-[\w-]+|has-text-align-(?:left|center|right)|is-style-[\w-]+|is-layout-[\w-]+|columns-\d+|gallery(?:-[\w-]+)?|blocks-gallery-[\w-]+)$/;

function bodyProblems(html) {
	const found = {};
	if (/<!--/.test(html)) found["an HTML comment"] = true;
	const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
	let match;
	while ((match = tagPattern.exec(html))) {
		const tag = match[2].toLowerCase();
		if (BODY_TAGS.indexOf(tag) === -1) {
			found["<" + tag + ">"] = true;
			continue;
		}
		if (match[1]) continue;
		const allowed = (BODY_ATTRIBUTES["*"] + " " + (BODY_ATTRIBUTES[tag] || "")).split(" ");
		const attributePattern = /([^\s"'=<>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
		let attribute;
		while ((attribute = attributePattern.exec(match[3]))) {
			const name = attribute[1].toLowerCase();
			const value = (attribute[2] || "").replace(/^["']|["']$/g, "");
			if (allowed.indexOf(name) === -1) {
				found["the attribute " + name + " on <" + tag + ">"] = true;
			} else if (name === "class") {
				value.split(/\s+/).filter(Boolean).forEach(function (cls) {
					if (!BODY_CLASS.test(cls)) found["the class " + cls] = true;
				});
			} else if (name === "style" && !/^text-align: (left|right|center|justify)$/.test(value)) {
				found["an inline style other than text alignment"] = true;
			} else if ((name === "href" || name === "src") && /^\s*(javascript|data|vbscript):/i.test(value)) {
				found["a " + name + " that is not a web address"] = true;
			} else if (tag === "iframe" && name === "src" && !/^(https?:)?\/\//i.test(value)) {
				found["an embed with no web address"] = true;
			}
		}
	}
	return Object.keys(found);
}
function slugify(value) {
	return value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
		.replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90).replace(/-+$/g, "");
}

// ---------- find, get, update: a post the site already has ----------
// The post at an address, by the route table (which spells addresses with
// their trailing slash). Only an entry of the blog's own post type counts.
function postRouteAt(address) {
	const wanted = text(address).split("?")[0].split("#")[0];
	if (!wanted.startsWith("/")) return null;
	const bare = wanted.replace(/\/+$/, "");
	const keys = [wanted, bare + "/", bare];
	for (let index = 0; index < keys.length; index += 1) {
		const route = routes[keys[index]];
		if (route && route.kind === "entry" && route.type === blog.postType) return { path: keys[index], route: route };
	}
	return null;
}

if (command === "find") {
	const found = postRouteAt(input.path);
	if (!found) finish({ ok: true, post: null });
	const data = readJson(contentDir + "/" + found.route.file, null);
	finish({ ok: true, post: { path: found.path, title: (data && data.title) || found.route.heading || "" } });
}

if (command === "get" || command === "update") {
	const found = postRouteAt(input.path);
	if (!found) fail("There is no blog post at " + text(input.path) + ".", "path");
	const postFile = contentDir + "/" + found.route.file;
	const post = readJson(postFile, null);
	if (!post || typeof post.html !== "string") fail("The post's file could not be read.", "path");
	const postTerms = post.terms || {};
	const slugsOf = function (key) { return Array.isArray(postTerms[key]) ? postTerms[key] : []; };

	if (command === "get") {
		finish({
			ok: true,
			post: {
				path: found.path,
				title: post.title || "",
				html: post.html,
				excerptHtml: post.excerptHtml || "",
				categories: slugsOf(categoryKey),
				tags: slugsOf(tagKey),
				author: post.author || "",
				date: post.date || "",
				featuredImage: post.featuredImage && post.featuredImage.src
					? { src: String(post.featuredImage.src), alt: String(post.featuredImage.alt || "") }
					: null,
				seoTitle: (post.seo && post.seo.title) || "",
				seoDescription: (post.seo && post.seo.description) || "",
				// False for a body outside the standard format (a page-builder
				// post): the form then leaves the body alone.
				standard: bodyProblems(post.html).length === 0,
			},
		});
	}

	// ----- update: every check first, then the writes -----
	const before = JSON.stringify(post);
	const oldTitle = post.title || "";
	const title = text(input.title);
	if (!title) fail("The post needs a title.", "title");
	if (title.length > 200) fail("The title is too long (200 characters at most).", "title");

	// The body, only when one was sent: an edit to the title or the tags
	// leaves the stored HTML exactly as it is.
	let html = post.html;
	if (typeof input.html === "string") {
		const outside = bodyProblems(text(input.html));
		if (outside.length > 0) {
			fail("The post uses formatting the site cannot store: " + outside.slice(0, 6).join(", ") + (outside.length > 6 ? " and " + (outside.length - 6) + " more" : "") + ". Use headings, paragraphs, lists, links, images, quotes and tables.", "html");
		}
		html = safeHtml(text(input.html));
		if (!plainText(html)) fail("The post needs some content.", "html");
	}

	const categories = known(input.categories, categoryKey, "categories");
	const tags = known(input.tags, tagKey, "tags");

	let excerptHtml = post.excerptHtml || "";
	if (typeof input.excerpt === "string") {
		const body = plainText(html);
		const excerpt = text(input.excerpt) || (body.split(" ").length > 55 ? body.split(" ").slice(0, 55).join(" ") + " […]" : body);
		excerptHtml = "<p>" + escapeHtml(excerpt) + "</p>";
	}

	const seo = post.seo || {};
	const titlePattern = function (value) {
		return blog.seo.titlePattern.replace("{title}", function () { return value; }).replace("{siteName}", function () { return site.name || ""; });
	};
	let seoTitle = seo.title || titlePattern(oldTitle);
	if (typeof input.seoTitle === "string") seoTitle = text(input.seoTitle) || titlePattern(title);
	// A search title that followed the post's title before follows it still.
	else if (seoTitle === titlePattern(oldTitle)) seoTitle = titlePattern(title);
	let seoDescription = seo.description || "";
	if (typeof input.seoDescription === "string") seoDescription = text(input.seoDescription) || plainText(plainText(excerptHtml), 155);

	const oldImage = post.featuredImage && post.featuredImage.src ? post.featuredImage : null;
	let featuredImage = oldImage;
	if (input.featuredImage !== undefined) {
		const image = input.featuredImage;
		if (!image || !text(image.src)) {
			featuredImage = null;
		} else {
			const src = text(image.src);
			if (!/^(\/|https:\/\/)/.test(src)) fail("The featured image must be an address starting with / or https://.", "featuredImage");
			if (src.startsWith("/") && !siteHasFile(src)) {
				fail("No file at " + src + " on this site.", "featuredImage");
			}
			if (!text(image.alt)) fail("Describe the featured image (alt text).", "featuredImage");
			// The same picture keeps what the site knows about it (its size).
			featuredImage = oldImage && oldImage.src === src
				? Object.assign({}, oldImage, { alt: text(image.alt) })
				: { src: src, alt: text(image.alt), width: null, height: null };
		}
	}
	const absoluteAddress = function (address) { return address.startsWith("/") ? site.origin + address : address; };

	// ----- the post itself -----
	const newTerms = Object.assign({}, postTerms);
	newTerms[categoryKey] = categories.map(function (term) { return term.slug; });
	newTerms[tagKey] = tags.map(function (term) { return term.slug; });
	const oldSlugs = slugsOf(categoryKey).map(function (slug) { return categoryKey + ":" + slug; })
		.concat(slugsOf(tagKey).map(function (slug) { return tagKey + ":" + slug; }));
	const newSlugs = newTerms[categoryKey].map(function (slug) { return categoryKey + ":" + slug; })
		.concat(newTerms[tagKey].map(function (slug) { return tagKey + ":" + slug; }));

	post.title = title;
	post.html = html;
	post.excerptHtml = excerptHtml;
	post.featuredImage = featuredImage;
	post.terms = newTerms;
	if (Array.isArray(post.media)) {
		const kept = post.media.filter(function (src) { return !oldImage || src !== oldImage.src; });
		if (featuredImage && featuredImage.src.startsWith("/") && kept.indexOf(featuredImage.src) === -1) kept.push(featuredImage.src);
		post.media = kept;
	}

	// What is written elsewhere from these (social tags, structured data)
	// only follows a field that really changed. A post's share image or
	// its structured-data description can differ from its fields on purpose
	// (a site-wide share image, say), and saving another field must not
	// overwrite them.
	const titleChanged = title !== oldTitle;
	const seoTitleChanged = seoTitle !== (seo.title || "");
	const seoDescriptionChanged = seoDescription !== (seo.description || "");
	const imageChanged = JSON.stringify(featuredImage) !== JSON.stringify(oldImage);
	const filedChanged = oldSlugs.join("|") !== newSlugs.join("|");

	const og = Object.assign({}, seo.og || {});
	const twitter = Object.assign({}, seo.twitter || {});
	if (seoTitleChanged) {
		og["og:title"] = seoTitle;
		twitter["twitter:title"] = seoTitle;
	}
	if (seoDescriptionChanged) {
		og["og:description"] = seoDescription;
		twitter["twitter:description"] = seoDescription;
	}
	if (filedChanged) {
		if (categories[0]) og["article:section"] = categories[0].name; else delete og["article:section"];
		if (tags[0]) og["article:tag"] = tags[0].name; else delete og["article:tag"];
	}
	if (!imageChanged) {
		// The picture is as it was: so are its tags.
	} else if (featuredImage) {
		og["og:image"] = absoluteAddress(featuredImage.src);
		og["og:image:secure_url"] = absoluteAddress(featuredImage.src);
		og["og:image:alt"] = featuredImage.alt;
		if (featuredImage.width) og["og:image:width"] = String(featuredImage.width); else delete og["og:image:width"];
		if (featuredImage.height) og["og:image:height"] = String(featuredImage.height); else delete og["og:image:height"];
		twitter["twitter:image"] = absoluteAddress(featuredImage.src);
	} else if (oldImage && og["og:image"] === absoluteAddress(oldImage.src)) {
		// The picture was taken off the post: its share image goes with it.
		["og:image", "og:image:secure_url", "og:image:alt", "og:image:width", "og:image:height"].forEach(function (key) { delete og[key]; });
		if (twitter["twitter:image"] === absoluteAddress(oldImage.src)) delete twitter["twitter:image"];
	}
	post.seo = Object.assign({}, seo, { title: seoTitle, description: seoDescription, og: og, twitter: twitter, h1: [title] });

	const article = (Array.isArray(post.jsonLd) ? post.jsonLd : []).find(function (item) { return item && item["@type"] === "BlogPosting"; });
	if (article) {
		if (titleChanged) article.headline = title;
		if (seoDescriptionChanged) article.description = seoDescription;
		if (imageChanged && featuredImage) article.image = { "@type": "ImageObject", url: absoluteAddress(featuredImage.src) };
		else if (imageChanged && oldImage) delete article.image;
	}
	(Array.isArray(post.jsonLd) ? post.jsonLd : []).forEach(function (item) {
		if (!item || item["@type"] !== "BreadcrumbList" || !Array.isArray(item.itemListElement)) return;
		item.itemListElement.forEach(function (crumb) {
			if (crumb && crumb.item && crumb.item.url === site.origin + found.path) crumb.item.name = title;
		});
	});

	// Nothing was changed: nothing is written, and the post keeps its
	// "last modified" date.
	if (JSON.stringify(post) === before) {
		finish({ ok: true, unchanged: true, path: found.path, url: site.origin + found.path, title: title, files: [] });
	}

	const now = new Date();
	const modifiedGmt = now.toISOString().slice(0, 19);
	const modified = localParts(now);
	post.modified = modified;
	post.modifiedGmt = modifiedGmt;
	if (article) {
		const minutes = Math.round((new Date(modified + "Z").getTime() - new Date(modifiedGmt + "Z").getTime()) / 60000);
		const two = function (n) { return String(Math.abs(n)).padStart(2, "0"); };
		article.dateModified = modified + (minutes < 0 ? "-" : "+") + two(Math.trunc(minutes / 60)) + ":" + two(minutes % 60);
	}

	// ----- archive pages -----
	// A listing page repeats each post's title, excerpt, picture and terms.
	// Each listing file is read once and written once, however many of the
	// steps below touch it.
	const listed = { title: title, excerptHtml: excerptHtml, text: plainText(html, 600), terms: newTerms, image: featuredImage };
	const listings = {};
	function listing(file) {
		if (!listings[file]) listings[file] = { file: file, data: readJson(contentDir + "/" + file, null), dirty: false };
		return listings[file];
	}

	// 1. Wherever the post is listed now, its details are brought up to date.
	//    Only the details an item already carries: a listing keeps its shape.
	Object.keys(routes).forEach(function (key) {
		if (routes[key].kind !== "listing") return;
		const page = listing(routes[key].file);
		if (!page.data || !Array.isArray(page.data.items)) return;
		page.data.items.forEach(function (existing) {
			if (!existing || existing.path !== found.path) return;
			Object.keys(listed).forEach(function (field) {
				if (field in existing && JSON.stringify(existing[field]) !== JSON.stringify(listed[field])) {
					existing[field] = listed[field];
					page.dirty = true;
				}
			});
		});
	});

	// 2. A category or tag the post left or joined: its archive loses or
	//    gains the post. As when a post is added, pages keep their size and
	//    their number, and no archive address is added or removed.
	function rewriteArchive(parent, change) {
		const first = routes[parent];
		if (!first || first.kind !== "listing") return;
		const pages = [listing(first.file)];
		for (let number = 2; routes[parent + "page/" + number + "/"] && routes[parent + "page/" + number + "/"].kind === "listing"; number += 1) {
			pages.push(listing(routes[parent + "page/" + number + "/"].file));
		}
		if (pages.some(function (page) { return !page.data || !Array.isArray(page.data.items); })) return;
		const size = pages.length > 1 ? Math.max(1, pages[0].data.items.length) : Infinity;
		let all = [];
		pages.forEach(function (page) { page.data.items.forEach(function (existing) { all.push(existing); }); });
		all = change(all);
		if (!all) return;
		pages.forEach(function (page, index) {
			page.data.items = index === pages.length - 1 ? all.slice(index * size) : all.slice(index * size, (index + 1) * size);
			page.dirty = true;
		});
	}
	const termAt = function (marked) {
		const key = marked.slice(0, marked.indexOf(":"));
		const slug = marked.slice(marked.indexOf(":") + 1);
		return (terms[key] || []).find(function (candidate) { return candidate.slug === slug; }) || null;
	};
	let termsChanged = false;
	oldSlugs.filter(function (marked) { return newSlugs.indexOf(marked) === -1; }).forEach(function (marked) {
		const term = termAt(marked);
		if (!term) return;
		if (term.path) rewriteArchive(term.path, function (all) {
			return all.some(function (existing) { return existing.path === found.path; })
				? all.filter(function (existing) { return existing.path !== found.path; })
				: null;
		});
		term.count = Math.max(0, (Number(term.count) || 0) - 1);
		termsChanged = true;
	});
	newSlugs.filter(function (marked) { return oldSlugs.indexOf(marked) === -1; }).forEach(function (marked) {
		const term = termAt(marked);
		if (!term) return;
		if (term.path) rewriteArchive(term.path, function (all) {
			if (all.some(function (existing) { return existing.path === found.path; })) return null;
			const entry = Object.assign({ path: found.path, type: post.type, date: post.date, author: post.author }, listed);
			const at = all.findIndex(function (existing) { return String(existing.date) < String(entry.date); });
			all.splice(at === -1 ? all.length : at, 0, entry);
			return all;
		});
		term.count = (Number(term.count) || 0) + 1;
		termsChanged = true;
	});

	// ----- write everything -----
	const changed = [postFile];
	writeJson(postFile, post);
	if (found.route.heading !== undefined && found.route.heading !== title) {
		found.route.heading = title;
		writeJson(blog.routesFile, routes);
		changed.push(blog.routesFile);
	}
	Object.keys(listings).forEach(function (file) {
		if (!listings[file].dirty) return;
		writeJson(contentDir + "/" + file, listings[file].data);
		changed.push(contentDir + "/" + file);
	});
	if (termsChanged) {
		writeJson(blog.termsFile, terms);
		changed.push(blog.termsFile);
	}

	finish({ ok: true, path: found.path, url: site.origin + found.path, title: title, files: changed });
}


// ---------- add ----------
const title = text(input.title);
// Checked as it was sent, before safeHtml: something outside the format is
// reported to the author, never quietly removed.
const outside = bodyProblems(text(input.html));
if (outside.length > 0) {
	fail("The post uses formatting the site cannot store: " + outside.slice(0, 6).join(", ") + (outside.length > 6 ? " and " + (outside.length - 6) + " more" : "") + ". Use headings, paragraphs, lists, links, images, quotes and tables.", "html");
}
const html = safeHtml(text(input.html));
if (!title) fail("The post needs a title.", "title");
if (title.length > 200) fail("The title is too long (200 characters at most).", "title");
if (!plainText(html)) fail("The post needs some content.", "html");

const slug = slugify(text(input.slug) || title);
if (!slug) fail("The permalink needs at least one letter or number.", "slug");
const pathname = blog.urlPattern.replace("{slug}", slug);

// The address must be free: not a page, a post, an archive, or an old address that redirects.
if (routes[pathname]) fail("Something already lives at " + pathname + ". Choose a different permalink.", "slug");
const redirects = readJson(blog.redirectsFile, []);
const bare = pathname.replace(/\/$/, "");
if (redirects.some(function (rule) { return rule.source === pathname || rule.source === bare; })) {
	fail(pathname + " is an old address that redirects somewhere else. Choose a different permalink.", "slug");
}
const postFile = blog.postsDir + "/" + slug + ".json";
if (existsSync(path.join(root, postFile))) fail("A post file named " + slug + ".json already exists.", "slug");

// Categories, tags and the author must already exist on the site: a new one would need its own
// archive page and address, which this version does not create.
function known(list, key, field) {
	const all = terms[key] || [];
	return (Array.isArray(list) ? list : []).map(function (wanted) {
		const term = all.find(function (candidate) { return candidate.slug === wanted; });
		if (!term) fail("Unknown " + field + ": " + wanted, field);
		return term;
	});
}
const categories = known(input.categories, categoryKey, "categories");
const tags = known(input.tags, tagKey, "tags");
const author = authors.find(function (candidate) { return candidate.slug === (text(input.author) || blog.defaultAuthor); });
if (!author) fail("Unknown author.", "author");

// Dates: the site stores the local time and the UTC time, both without a zone.
const when = text(input.date) ? new Date(input.date) : new Date();
if (Number.isNaN(when.getTime())) fail("The publish date could not be read.", "date");
const dateGmt = when.toISOString().slice(0, 19);
function localParts(date) {
	const parts = {};
	new Intl.DateTimeFormat("en-CA", {
		timeZone: blog.timeZone || "UTC", hour12: false,
		year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
	}).formatToParts(date).forEach(function (part) { parts[part.type] = part.value; });
	return parts.year + "-" + parts.month + "-" + parts.day + "T" + (parts.hour === "24" ? "00" : parts.hour) + ":" + parts.minute + ":" + parts.second;
}
const dateLocal = localParts(when);
const offsetMinutes = Math.round((new Date(dateLocal + "Z").getTime() - new Date(dateGmt + "Z").getTime()) / 60000);
const pad = function (n) { return String(Math.abs(n)).padStart(2, "0"); };
const offset = (offsetMinutes < 0 ? "-" : "+") + pad(Math.trunc(offsetMinutes / 60)) + ":" + pad(offsetMinutes % 60);

// Featured image: an address on this site or a full address elsewhere.
let featuredImage = null;
const image = input.featuredImage;
if (image && text(image.src)) {
	const src = text(image.src);
	if (!/^(\/|https:\/\/)/.test(src)) fail("The featured image must be an address starting with / or https://.", "featuredImage");
	if (src.startsWith("/") && !siteHasFile(src)) {
		fail("No file at " + src + " on this site.", "featuredImage");
	}
	if (!text(image.alt)) fail("Describe the featured image (alt text).", "featuredImage");
	featuredImage = { src: src, alt: text(image.alt), width: Number(image.width) || null, height: Number(image.height) || null };
}
const absolute = function (address) { return address.startsWith("/") ? site.origin + address : address; };

const posts = loadPosts().sort(newestFirst);
const newest = posts[0] || null;
const body = plainText(html);
const excerpt = text(input.excerpt) || (body.split(" ").length > 55 ? body.split(" ").slice(0, 55).join(" ") + " […]" : body);
const seoTitle = text(input.seoTitle) || blog.seo.titlePattern.replace("{title}", title).replace("{siteName}", site.name || "");
const seoDescription = text(input.seoDescription) || plainText(excerpt, 155);
const canonical = site.origin + pathname;

// Site-wide social tags (site name, locale, publisher, default share image) are the same on every
// post, so they are carried over from the newest existing post; the per-post ones are set here.
const og = {};
const twitter = {};
const perPost = ["og:url", "og:title", "og:description", "article:section", "article:tag"];
if (newest && newest.seo) {
	Object.keys(newest.seo.og || {}).forEach(function (key) { if (!perPost.includes(key)) og[key] = newest.seo.og[key]; });
	Object.keys(newest.seo.twitter || {}).forEach(function (key) { twitter[key] = newest.seo.twitter[key]; });
}
og["og:url"] = canonical;
og["og:type"] = og["og:type"] || "article";
og["og:title"] = seoTitle;
og["og:description"] = seoDescription;
if (site.name && !og["og:site_name"]) og["og:site_name"] = site.name;
if (categories[0]) og["article:section"] = categories[0].name;
if (tags[0]) og["article:tag"] = tags[0].name;
if (featuredImage) {
	og["og:image"] = absolute(featuredImage.src);
	og["og:image:secure_url"] = absolute(featuredImage.src);
	og["og:image:alt"] = featuredImage.alt;
	if (featuredImage.width) og["og:image:width"] = String(featuredImage.width); else delete og["og:image:width"];
	if (featuredImage.height) og["og:image:height"] = String(featuredImage.height); else delete og["og:image:height"];
	twitter["twitter:image"] = absolute(featuredImage.src);
}
twitter["twitter:title"] = seoTitle;
twitter["twitter:description"] = seoDescription;

// Structured data: the article and its breadcrumb are written fresh; anything else the newest post
// carries (the organisation graph) is site-wide and copied as it is.
const publisher = newest && newest.jsonLd ? (newest.jsonLd.find(function (item) { return item && item["@type"] === "BlogPosting"; }) || {}).publisher : null;
const article = {
	"@context": "https://schema.org/",
	"@type": "BlogPosting",
	datePublished: dateLocal + offset,
	dateModified: dateLocal + offset,
	mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
	headline: title,
	author: { "@type": "Person", name: author.name, url: site.origin + author.path },
	description: seoDescription,
};
if (featuredImage) article.image = { "@type": "ImageObject", url: absolute(featuredImage.src) };
if (publisher) article.publisher = publisher;
const jsonLd = [article];
if (blog.breadcrumb) {
	jsonLd.push({
		"@context": "https://schema.org", name: "Breadcrumb", "@type": "BreadcrumbList",
		itemListElement: [
			{ "@type": "ListItem", position: 1, item: { "@type": "WebPage", "@id": site.origin + blog.breadcrumb.path + "#webpage", url: site.origin + blog.breadcrumb.path, name: blog.breadcrumb.name } },
			{ "@type": "ListItem", position: 2, item: { "@type": "WebPage", "@id": canonical + "#webpage", url: canonical, name: title } },
		],
	});
}
((newest && newest.jsonLd) || []).forEach(function (item) {
	const type = item && item["@type"];
	if (type !== "BlogPosting" && type !== "BreadcrumbList") jsonLd.push(item);
});

const entryTerms = {};
entryTerms[categoryKey] = categories.map(function (term) { return term.slug; });
entryTerms[tagKey] = tags.map(function (term) { return term.slug; });
const entry = {
	id: posts.reduce(function (max, post) { return Math.max(max, Number(post.id) || 0); }, 0) + 1,
	type: blog.postType,
	slug: slug,
	path: pathname,
	status: "publish",
	title: title,
	excerptHtml: "<p>" + escapeHtml(excerpt) + "</p>",
	html: html,
	date: dateLocal,
	dateGmt: dateGmt,
	modified: dateLocal,
	modifiedGmt: dateGmt,
	author: author.slug,
	parent: 0,
	menuOrder: 0,
	template: "",
	builder: null,
	featuredImage: featuredImage,
	terms: entryTerms,
	media: featuredImage && featuredImage.src.startsWith("/") ? [featuredImage.src] : [],
	seo: {
		title: seoTitle,
		description: seoDescription,
		canonical: canonical,
		robots: blog.seo.robots || null,
		xRobotsTag: null,
		og: og,
		twitter: twitter,
		jsonLdTypes: ["BlogPosting"],
		h1: [title],
		lang: site.lang || null,
		hreflang: [],
		prev: null,
		next: null,
	},
	jsonLd: jsonLd,
	// The body passed bodyProblems above, so it is in the standard format.
	format: "standard",
	formatNotes: [],
};


// ---------- Archive pages the post belongs on ----------
// An archive (a tag, a category, an author) is one file per page, with its posts written into it.
// The new post goes in by date; pages keep their size and their number, and the last page takes
// whatever is left over. No archive address is added or removed, so nothing the old site had moves.
const item = {
	path: entry.path, type: entry.type, title: entry.title, excerptHtml: entry.excerptHtml,
	text: plainText(html, 600), date: entry.date, author: entry.author, terms: entry.terms, image: entry.featuredImage,
};
const listingWrites = [];
function addToArchive(parent) {
	const first = routes[parent];
	if (!first || first.kind !== "listing") return;
	const files = [first.file];
	for (let page = 2; routes[parent + "page/" + page + "/"] && routes[parent + "page/" + page + "/"].kind === "listing"; page += 1) {
		files.push(routes[parent + "page/" + page + "/"].file);
	}
	const pages = files.map(function (file) { return { file: file, data: readJson(contentDir + "/" + file, null) }; });
	if (pages.some(function (page) { return !page.data || !Array.isArray(page.data.items); })) return;
	const size = pages.length > 1 ? Math.max(1, pages[0].data.items.length) : Infinity;
	const all = [];
	pages.forEach(function (page) { page.data.items.forEach(function (existing) { all.push(existing); }); });
	if (all.some(function (existing) { return existing.path === item.path; })) return;
	const at = all.findIndex(function (existing) { return String(existing.date) < String(item.date); });
	all.splice(at === -1 ? all.length : at, 0, item);
	pages.forEach(function (page, index) {
		page.data.items = index === pages.length - 1 ? all.slice(index * size) : all.slice(index * size, (index + 1) * size);
		listingWrites.push(page);
	});
}
categories.concat(tags).forEach(function (term) { if (term.path) addToArchive(term.path); });
if (author.path) addToArchive(author.path);
Object.keys(routes).forEach(function (key) {
	if (routes[key].kind === "listing" && routes[key].type === "archive") {
		const data = readJson(contentDir + "/" + routes[key].file, null);
		if (data && data.page === 1 && data.items && data.items[0] && data.items[0].type === blog.postType) addToArchive(key);
	}
});


// ---------- Write everything ----------
const changed = [postFile, blog.routesFile];
writeJson(postFile, entry);
routes[pathname] = { kind: "entry", file: postFile.slice(contentDir.length + 1), type: blog.postType, heading: title };
listingWrites.forEach(function (page) {
	writeJson(contentDir + "/" + page.file, page.data);
	changed.push(contentDir + "/" + page.file);
});
categories.concat(tags).forEach(function (term) { term.count = (Number(term.count) || 0) + 1; });
if (categories.length + tags.length > 0) {
	writeJson(blog.termsFile, terms);
	changed.push(blog.termsFile);
}
// Routes last: the site treats a new routes file as the signal that content changed.
writeJson(blog.routesFile, routes);

finish({ ok: true, path: pathname, url: canonical, title: title, files: changed });
`;
