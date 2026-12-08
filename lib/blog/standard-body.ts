// @/lib/blog/standard-body.ts
//
// Markdown -> the HTML a site stores a post's body in. Used on the server
// when a post is added or its body edited (app/dashboard/blog/actions.ts),
// and in the browser by the edit form to check that a stored body survives
// being turned into Markdown and back (lib/blog/html-to-markdown.ts).
//
// citrus-graft keeps a COPY of this file (see the note in html-to-markdown.ts):
// when this file changes, make the same change there.

import { marked } from "marked";




// Markdown comes out of the converter in almost the shape a site stores posts
// in (the standard body format; the blog helper refuses anything outside it).
// These are the three places it differs. None of them changes the words:
//   - a table column's alignment is an attribute; the format keeps it as a style
//   - a code block's language is a class the site has no rule for
//   - a task list's checkbox is a form field; it becomes the box character
export function toStandardBody(html: string): string {
	return html
		.replace(/ align="(left|center|right)"/g, ' style="text-align: $1"')
		.replace(/(<code)\s+class="language-[^"]*"/g, "$1")
		.replace(/<input\b[^>]*\bchecked\b[^>]*>\s*/g, "\u2611 ")
		.replace(/<input\b[^>]*type="checkbox"[^>]*>\s*/g, "\u2610 ");
}


export async function markdownToStandardBody(markdown: string): Promise<string> {
	return toStandardBody(await marked.parse(markdown, { gfm: true, breaks: false }));
}
