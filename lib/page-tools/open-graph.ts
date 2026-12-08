// @/lib/page-tools/open-graph.ts
//
// The Open Graph tool: what a page's link preview will look like when its
// address is pasted into a message or a post, and what is wrong with the
// tags it is made from.
//
// The tags are read inside the preview (toolOpenGraph in
// services/dev-environment/bridge-script.ts) and arrive here as data from
// another origin, so readOpenGraph takes nothing on trust. Everything in
// this file is plain: no DOM, no React (tests/unit/page-tools.test.ts).




export type OpenGraphImage = {
	// As the tag has it.
	src: string;
	// Where it can be loaded from, for showing it.
	url: string;
	// Written as localhost: nobody outside this computer can load it.
	local: boolean;
	// Not a full address.
	relative: boolean;
	// It loaded.
	ok: boolean;
	width: number;
	height: number;
};

export type OpenGraphData = {
	path: string;
	title: string;
	// "og:title", "twitter:card", "description", ...: lower case.
	tags: Record<string, string>;
	canonical: string | null;
	image: OpenGraphImage | null;
};


// Roughly where apps cut the text off. Guides, not rules.
export const OG_TITLE_GUIDE = 60;
export const OG_DESCRIPTION_GUIDE = 200;
// The size the large card is drawn at, and its shape.
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
const OG_IMAGE_SMALLEST = 600;


const text = (value: unknown, most: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");
const size = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 20000) : 0);




// What the preview sent, checked. Null when it is not an answer at all.
export function readOpenGraph(raw: unknown): OpenGraphData | null {


	if (!raw || typeof raw !== "object") {
		return null;
	}
	const data = raw as Record<string, unknown>;


	const tags: Record<string, string> = {};
	if (data.tags && typeof data.tags === "object") {
		for (const [key, value] of Object.entries(data.tags as Record<string, unknown>).slice(0, 80)) {
			if (/^(og:|twitter:|description$)[a-z:_-]*$/.test(key)) {
				tags[key] = text(value, 1000);
			}
		}
	}


	let image: OpenGraphImage | null = null;
	if (data.image && typeof data.image === "object") {
		const from = data.image as Record<string, unknown>;
		const url = text(from.url, 2000);
		image = {
			src: text(from.src, 2000),
			// Only a web address is ever put into an <img>.
			url: /^https?:\/\//i.test(url) ? url : "",
			local: from.local === true,
			relative: from.relative === true,
			ok: from.ok === true,
			width: size(from.width),
			height: size(from.height),
		};
	}


	const path = text(data.path, 500);
	return {
		path: path.startsWith("/") ? path : "/",
		title: text(data.title, 1000),
		tags,
		canonical: typeof data.canonical === "string" ? text(data.canonical, 1000) : null,
		image,
	};


}




// What the card shows. Apps fall back: no og:title, the page's title; no
// og:description, the page's description.
export type OpenGraphCard = {
	title: string;
	description: string;
	image: string;
	// The large card (a wide picture above the text) or the small one.
	large: boolean;
};

export function openGraphCard(data: OpenGraphData): OpenGraphCard {
	const card = data.tags["twitter:card"] ?? "";
	return {
		title: data.tags["og:title"] || data.tags["twitter:title"] || data.title,
		description: data.tags["og:description"] || data.tags["twitter:description"] || data.tags.description || "",
		image: data.image?.ok ? data.image.url : "",
		// Without a card type most apps still draw a wide picture large.
		large: card !== "summary",
	};
}




export type OpenGraphFinding = {
	// "problem": the preview is broken or empty. "improve": it works, but
	// could be better.
	level: "problem" | "improve";
	title: string;
	detail: string;
	// How it is put right: with the SEO button above the preview (the title
	// and description, no credits), or by the assistant (ask is the request).
	fix: "seo" | "assistant";
	ask?: string;
};


const localAddress = (value: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value);


export function openGraphFindings(data: OpenGraphData): OpenGraphFinding[] {


	const found: OpenGraphFinding[] = [];
	const tags = data.tags;
	const page = data.path === "/" ? "the home page" : `the page ${data.path}`;


	// ---- The title ----
	const title = tags["og:title"] || "";
	if (!title && !data.title) {
		found.push({
			level: "problem",
			title: "This page has no title",
			detail: "A link to it shows its address and nothing else.",
			fix: "seo",
		});
	} else if (!title) {
		found.push({
			level: "improve",
			title: "No title set for sharing",
			detail: "Apps use the page's own title instead, which is usually fine. Set one if a shared link should read differently.",
			fix: "assistant",
			ask: `Add an Open Graph title to ${page}, the same as the page's title.`,
		});
	} else if (title.length > OG_TITLE_GUIDE) {
		found.push({
			level: "improve",
			title: "The title may be cut off",
			detail: `It is ${title.length} characters. Most apps show about ${OG_TITLE_GUIDE}.`,
			fix: "seo",
		});
	}


	// ---- The description ----
	const description = tags["og:description"] || "";
	const fallback = tags.description || "";
	if (!description && !fallback) {
		found.push({
			level: "problem",
			title: "This page has no description",
			detail: "A link to it shows no text under the title.",
			fix: "seo",
		});
	} else if (!description) {
		found.push({
			level: "improve",
			title: "No description set for sharing",
			detail: "Apps use the page's own description instead, which is usually fine.",
			fix: "assistant",
			ask: `Add an Open Graph description to ${page}, the same as the page's description.`,
		});
	} else if (description.length > OG_DESCRIPTION_GUIDE) {
		found.push({
			level: "improve",
			title: "The description may be cut off",
			detail: `It is ${description.length} characters. Most apps show about ${OG_DESCRIPTION_GUIDE}.`,
			fix: "seo",
		});
	}


	// ---- The picture ----
	const image = data.image;
	if (!image) {
		found.push({
			level: "problem",
			title: "No picture",
			detail: "A link to this page shows as plain text. A picture is what makes a shared link stand out.",
			fix: "assistant",
			ask: `Add an Open Graph image to ${page}, ${OG_IMAGE_WIDTH} by ${OG_IMAGE_HEIGHT} pixels. Use a suitable photo the site already has.`,
		});
	} else if (image.local) {
		found.push({
			level: "problem",
			title: "The picture's address is not your website's",
			detail: "It is written as an address on this computer (localhost), so no app can load it. The site's own address needs to be set.",
			fix: "assistant",
			ask: "The Open Graph image address is written as localhost. Set the site's address (metadataBase) so that shared links use the real website address.",
		});
	} else if (!image.ok) {
		found.push({
			level: "problem",
			title: "The picture does not load",
			detail: `Its address is ${image.src.slice(0, 120)}. A link to this page shows no picture.`,
			fix: "assistant",
			ask: `The Open Graph image for ${page} does not load (${image.src.slice(0, 200)}). Point it at a picture that exists.`,
		});
	} else {
		if (image.relative) {
			found.push({
				level: "problem",
				title: "The picture's address is not complete",
				detail: "It has to be a full address starting with https://, or apps cannot find it.",
				fix: "assistant",
				ask: "The Open Graph image address is relative. Set the site's address (metadataBase) so that it becomes a full https address.",
			});
		}
		if (image.width < OG_IMAGE_SMALLEST) {
			found.push({
				level: "improve",
				title: "The picture is small",
				detail: `It is ${image.width} by ${image.height} pixels and will look blurry or be shown as a small square. ${OG_IMAGE_WIDTH} by ${OG_IMAGE_HEIGHT} is the size to aim for.`,
				fix: "assistant",
				ask: `The Open Graph image for ${page} is only ${image.width} by ${image.height} pixels. Replace it with one that is ${OG_IMAGE_WIDTH} by ${OG_IMAGE_HEIGHT}.`,
			});
		} else if (image.height > 0) {
			const shape = image.width / image.height;
			if (shape < 1.7 || shape > 2.1) {
				found.push({
					level: "improve",
					title: "The picture will be cropped",
					detail: `It is ${image.width} by ${image.height} pixels. Apps show a wide picture (${OG_IMAGE_WIDTH} by ${OG_IMAGE_HEIGHT}), so the top and bottom or the sides are cut off.`,
					fix: "assistant",
					ask: `The Open Graph image for ${page} is ${image.width} by ${image.height} pixels and gets cropped. Use one that is ${OG_IMAGE_WIDTH} by ${OG_IMAGE_HEIGHT}.`,
				});
			}
		}
	}


	// ---- The card type, and the address ----
	if (image?.ok && !tags["twitter:card"]) {
		found.push({
			level: "improve",
			title: "No card type for X",
			detail: "Without it X (Twitter) may show the picture as a small square beside the text.",
			fix: "assistant",
			ask: "Add the twitter:card tag with the value summary_large_image to the site's pages.",
		});
	}
	const address = tags["og:url"] || data.canonical || "";
	if (address && localAddress(address)) {
		found.push({
			level: "problem",
			title: "The page's address is not your website's",
			detail: "It is written as an address on this computer (localhost), so shares and likes are not counted for your real page.",
			fix: "assistant",
			ask: "The page's Open Graph address is written as localhost. Set the site's address (metadataBase) so that it uses the real website address.",
		});
	}


	return found;


}
