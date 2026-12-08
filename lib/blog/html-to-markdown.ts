// @/lib/blog/html-to-markdown.ts
//
// A stored post body (HTML) -> Markdown, for the edit form's content box,
// which is the same Markdown box a new post is written in. Browser only: it
// reads the HTML with the browser's own parser.
//
// Markdown cannot say everything a stored body can (a captioned figure, an
// image with a size and a class, a styled table), and a post migrated from
// WordPress has plenty of that. Those parts are kept as they are stored, as
// HTML inside the Markdown: Markdown allows HTML in it, and the converter a
// save uses passes it through untouched. So the words of a post are edited
// as Markdown and, say, its images stay as the <img ...> tags the site has.
//
// Nothing here is trusted on its own: `editableBody` converts the body,
// converts the result back the way a save would (lib/blog/standard-body.ts),
// and only calls the body editable when that gives the same HTML again.
// Otherwise the form locks the content box and the stored body is never
// rewritten. A body with an embedded video (an iframe) is always locked: a
// save removes iframes from a body it is sent (safeHtml in the blog helper).
//
// citrus-graft keeps a COPY of this file and of standard-body.ts
// (citrus-graft/services/migration/cli/lib/harness/), so a migration can say
// which posts will open with their content editable. The two applications
// do not share code: when this file changes, make the same change there.

import { markdownToStandardBody } from "@/lib/blog/standard-body";






const BLOCKS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "HR", "TABLE", "FIGURE", "DL", "DIV"]);


// Characters that would start Markdown formatting where plain words are meant.
function escapeText(value: string) {
	return value.replace(/([\\`*_[\]<>])/g, "\\$1");
}


// The first thing found that Markdown cannot write, for the debug log in
// editableBody.
let firstProblem: string | null = null;
function problem(found: Element | string) {
	if (firstProblem === null) {
		firstProblem = typeof found === "string" ? found.slice(0, 200) : (found.cloneNode(false) as Element).outerHTML.slice(0, 200);
	}
}


// Anything with attributes Markdown has no way to carry.
function plain(element: Element, allowed: string[] = []) {
	const ok = Array.from(element.attributes).every((attribute) => allowed.includes(attribute.name));
	if (!ok) problem(element);
	return ok;
}




// The words inside a paragraph, heading, list item or link. A part Markdown
// cannot write (an image with a class and a size, a span) is kept as the
// HTML it is stored as.
function inline(node: Node): string | null {
	const written = inlineStrict(node);
	if (written === null && node.nodeType === Node.ELEMENT_NODE && !BLOCKS.has((node as Element).tagName)) {
		return (node as Element).outerHTML.replace(/\s*\n\s*/g, " ");
	}
	return written;
}


// The same, or null for anything Markdown itself cannot write.
function inlineStrict(node: Node): string | null {

	if (node.nodeType === Node.TEXT_NODE) {
		return escapeText((node.textContent ?? "").replace(/\s+/g, " "));
	}
	if (node.nodeType !== Node.ELEMENT_NODE) {
		return "";
	}

	const element = node as Element;
	const inner = () => {
		let text = "";
		for (const child of Array.from(element.childNodes)) {
			const part = inline(child);
			if (part === null) return null;
			text += part;
		}
		return text;
	};

	switch (element.tagName) {
		case "STRONG":
		case "B": {
			const text = inner();
			return text === null || !plain(element) || element.tagName === "B" ? null : `**${text}**`;
		}
		case "EM":
		case "I": {
			const text = inner();
			return text === null || !plain(element) || element.tagName === "I" ? null : `*${text}*`;
		}
		case "DEL": {
			const text = inner();
			return text === null || !plain(element) ? null : `~~${text}~~`;
		}
		case "CODE": {
			if (!plain(element) || element.children.length > 0) return null;
			const text = element.textContent ?? "";
			return text.includes("`") ? null : `\`${text}\``;
		}
		case "A": {
			const text = inner();
			const href = element.getAttribute("href");
			if (text === null || !href || !plain(element, ["href", "title"]) || /[\s()<>]/.test(href)) return null;
			const title = element.getAttribute("title");
			if (title && title.includes('"')) return null;
			return `[${text}](${href}${title ? ` "${title}"` : ""})`;
		}
		case "IMG": {
			const src = element.getAttribute("src");
			const alt = element.getAttribute("alt") ?? "";
			if (!src || !plain(element, ["src", "alt", "title"]) || /[\s()<>]/.test(src) || /[[\]]/.test(alt)) return null;
			const title = element.getAttribute("title");
			if (title && title.includes('"')) return null;
			return `![${alt}](${src}${title ? ` "${title}"` : ""})`;
		}
		case "BR":
			return plain(element) ? "  \n" : null;
		default:
			problem(element);
			return null;
	}

}


// A run of inline nodes as one paragraph's worth of Markdown.
function inlineAll(nodes: Node[]): string | null {
	let text = "";
	for (const node of nodes) {
		const part = inline(node);
		if (part === null) return null;
		text += part;
	}
	return text.replace(/[ \t]+\n/g, (match) => (match.startsWith("  ") ? "  \n" : "\n")).trim();
}


function indent(value: string, by: string) {
	return value.split("\n").map((line, index) => (index === 0 || line === "" ? line : by + line)).join("\n");
}


// A list, with lists inside its items.
function list(element: Element): string | null {

	if (!plain(element, element.tagName === "OL" ? ["start"] : [])) return null;

	const ordered = element.tagName === "OL";
	let number = Number(element.getAttribute("start") ?? "1") || 1;
	const lines: string[] = [];

	for (const child of Array.from(element.childNodes)) {
		if (child.nodeType === Node.TEXT_NODE && !(child.textContent ?? "").trim()) continue;
		if (child.nodeType !== Node.ELEMENT_NODE || (child as Element).tagName !== "LI" || !plain(child as Element)) return null;

		const marker = ordered ? `${number}. ` : "- ";
		number += 1;

		// An item is its words, then any lists inside it.
		const words: Node[] = [];
		const nested: string[] = [];
		for (const part of Array.from(child.childNodes)) {
			const tag = part.nodeType === Node.ELEMENT_NODE ? (part as Element).tagName : "";
			if (tag === "UL" || tag === "OL") {
				const inner = list(part as Element);
				if (inner === null) return null;
				nested.push(inner);
			} else if (BLOCKS.has(tag) || nested.length > 0) {
				// A paragraph inside an item, or words after a nested list.
				if (part.nodeType === Node.TEXT_NODE && !(part.textContent ?? "").trim()) continue;
				return null;
			} else {
				words.push(part);
			}
		}

		const text = inlineAll(words);
		// An item with no words of its own (only a list inside it) has no
		// Markdown spelling: the whole list is kept as it is stored.
		if (text === null || !text || text.includes("\n")) return null;
		const pad = " ".repeat(marker.length);
		lines.push([marker + text, ...nested.map((inner) => pad + indent(inner, pad))].join("\n"));
	}

	return lines.join("\n");

}


// One block of the body. Returns null for anything Markdown cannot write.
function block(element: Element): string | null {

	switch (element.tagName) {
		case "P": {
			if (!plain(element)) return null;
			const text = inlineAll(Array.from(element.childNodes));
			// A paragraph that starts with a tag would be read back as a
			// block of HTML with no paragraph around it: kept whole instead
			// (the caller writes it as it is stored).
			// So is one with two line breaks in a row: the empty line between
			// them would be read back as the start of a new paragraph.
			return text !== null && (text.startsWith("<") || /\n[ \t]*\n/.test(text)) ? null : text;
		}
		case "H1":
		case "H2":
		case "H3":
		case "H4":
		case "H5":
		case "H6": {
			if (!plain(element)) return null;
			const text = inlineAll(Array.from(element.childNodes));
			return text === null || text.includes("\n") ? null : `${"#".repeat(Number(element.tagName[1]))} ${text}`;
		}
		case "UL":
		case "OL":
			return list(element);
		case "BLOCKQUOTE": {
			if (!plain(element)) return null;
			const inner = blocks(element);
			return inner === null ? null : inner.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
		}
		case "HR":
			return plain(element) ? "---" : null;
		case "PRE": {
			const code = element.children.length === 1 && element.children[0].tagName === "CODE" ? element.children[0] : null;
			if (!code || !plain(element) || !plain(code) || code.children.length > 0) return null;
			const text = (code.textContent ?? "").replace(/\n$/, "");
			return text.includes("```") ? null : `\`\`\`\n${text}\n\`\`\``;
		}
		default:
			// Tables, figures, embeds and the rest: left to the round-trip
			// check's verdict, which is "not editable here".
			problem(element);
			return null;
	}

}


// The blocks directly inside an element, one after another.
function blocks(parent: Element): string | null {

	const parts: string[] = [];

	for (const child of Array.from(parent.childNodes)) {
		if (child.nodeType === Node.TEXT_NODE) {
			if ((child.textContent ?? "").trim()) {
				problem(`words outside a paragraph: ${child.textContent}`);
				return null;
			}
			continue;
		}
		if (child.nodeType !== Node.ELEMENT_NODE) {
			problem(`a node of type ${child.nodeType}`);
			return null;
		}
		// A block Markdown cannot write (a figure, a table, a paragraph with
		// a class) is kept as the HTML it is stored as. A blank line inside
		// it would end the block early when it is read back, so that one
		// thing is refused.
		const element = child as Element;
		const part = block(element) ?? (/\n\s*\n/.test(element.outerHTML) ? null : element.outerHTML);
		if (part === null) {
			problem(`inside <${element.tagName.toLowerCase()}>: ${element.outerHTML}`);
			return null;
		}
		if (part) parts.push(part);
	}

	return parts.join("\n\n");

}




// A stored body as Markdown, or null when it holds something Markdown cannot
// write. Not to be used on its own: see editableBody.
export function htmlToMarkdown(html: string): string | null {
	const document = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
	return blocks(document.body);
}




// The body with the differences that change nothing taken out (line breaks
// and spaces between blocks, how a quote mark or an accent is spelled), so
// two bodies that show the same thing compare equal.
function canonical(html: string) {

	const document = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");

	const tidy = (element: Element) => {
		for (const child of Array.from(element.childNodes)) {
			if (child.nodeType === Node.TEXT_NODE) {
				const inPre = element.closest("pre") !== null;
				const text = child.textContent ?? "";
				const blockAround = BLOCKS.has(element.tagName) || element === document.body;
				if (!inPre && !text.trim() && blockAround && (!child.previousSibling || !child.nextSibling || isBlock(child.previousSibling) || isBlock(child.nextSibling))) {
					child.remove();
				} else if (!inPre) {
					child.textContent = text.replace(/\s+/g, " ");
				}
			} else if (child.nodeType === Node.ELEMENT_NODE) {
				tidy(child as Element);
			} else {
				child.remove();
			}
		}
		const inPre = element.closest("pre") !== null;
		// A space just before or just after a line break is never drawn.
		if (!inPre) {
			for (const child of Array.from(element.childNodes)) {
				if (child.nodeType !== Node.ELEMENT_NODE || (child as Element).tagName !== "BR") continue;
				const before = child.previousSibling;
				const after = child.nextSibling;
				if (before?.nodeType === Node.TEXT_NODE) before.textContent = (before.textContent ?? "").replace(/\s+$/, "");
				if (after?.nodeType === Node.TEXT_NODE) after.textContent = (after.textContent ?? "").replace(/^\s+/, "");
			}
		}
		// One line break that ends a block draws nothing either, and Markdown
		// has no way to write it. Only one: a second would add an empty line,
		// which does show, so a block ending in two keeps one here and the
		// body stays locked.
		if (BLOCKS.has(element.tagName) && !inPre) {
			let last = element.lastChild;
			while (last && last.nodeType === Node.TEXT_NODE && !(last.textContent ?? "").trim()) {
				last.remove();
				last = element.lastChild;
			}
			if (last?.nodeType === Node.ELEMENT_NODE && (last as Element).tagName === "BR") last.remove();
		}
		// The space a block starts or ends with shows nothing.
		if (BLOCKS.has(element.tagName) && element.tagName !== "PRE") {
			const first = element.firstChild;
			const last = element.lastChild;
			if (first?.nodeType === Node.TEXT_NODE) first.textContent = (first.textContent ?? "").replace(/^\s+/, "");
			if (last?.nodeType === Node.TEXT_NODE) last.textContent = (last.textContent ?? "").replace(/\s+$/, "");
		}
	};
	const isBlock = (node: Node) => node.nodeType === Node.ELEMENT_NODE && BLOCKS.has((node as Element).tagName);

	tidy(document.body);
	document.body.normalize();
	return document.body.innerHTML;

}




// Can this stored body be edited as Markdown without changing anything the
// user did not touch? Yes only when turning it into Markdown and back, as a
// save would, gives the same body again. `markdown` is then what goes in the
// content box.
export async function editableBody(html: string): Promise<{ editable: true; markdown: string } | { editable: false }> {

	try {
		firstProblem = null;
		// A save would take the video out (see the top of this file).
		if (/<iframe\b/i.test(html)) {
			return { editable: false };
		}
		const markdown = htmlToMarkdown(html);
		if (markdown === null || !markdown.trim()) {
			console.log("---------- Blog Body Not Editable (cannot be written as Markdown): ", firstProblem);
			return { editable: false };
		}
		const back = canonical(await markdownToStandardBody(markdown));
		const stored = canonical(html);
		if (back !== stored) {
			let at = 0;
			while (at < back.length && back[at] === stored[at]) at += 1;
			console.log("---------- Blog Body Not Editable (round trip differs; stored, back): ", stored.slice(Math.max(0, at - 60), at + 120), back.slice(Math.max(0, at - 60), at + 120));
			return { editable: false };
		}
		return { editable: true, markdown };
	} catch {
		return { editable: false };
	}

}




// What an excerpt's stored HTML shows, as plain words for its text box.
export function htmlToText(html: string) {
	const document = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
	return (document.body.textContent ?? "").replace(/\s+/g, " ").trim();
}
