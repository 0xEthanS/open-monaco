// @/tests/unit/blog-body-editable.test.ts
//
// Whether a stored post body can be edited in the content box
// (lib/blog/html-to-markdown.ts). The body is turned into Markdown and back,
// as a save would; it is editable only when that gives the same body again,
// apart from differences that show nothing on the page.
//
// The check reads HTML with the browser's own parser, so here it is given
// jsdom's.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { JSDOM } from "jsdom";






let editableBody: typeof import("@/lib/blog/html-to-markdown").editableBody;

before(async () => {
	const dom = new JSDOM("");
	Object.assign(globalThis, { DOMParser: dom.window.DOMParser, Node: dom.window.Node });
	({ editableBody } = await import("@/lib/blog/html-to-markdown"));
});




describe("a body with differences that show nothing", () => {

	it("is editable when a heading ends in a line break", async () => {
		const result = await editableBody('<h3>Watch live at <a href="https://example.com/live">https://example.com/live</a><br></h3><p>Agenda</p>');
		assert.equal(result.editable, true);
		assert.equal(result.editable && result.markdown, "### Watch live at [https://example.com/live](https://example.com/live)\n\nAgenda");
	});


	it("is editable when a paragraph ends in a line break", async () => {
		const result = await editableBody("<p>One line<br></p><p>Another</p>");
		assert.equal(result.editable, true);
	});


	it("is editable when a space sits before or after a line break", async () => {
		const result = await editableBody("<p>AGENDA <br>REGULAR MEETING<br> Tuesday</p>");
		assert.equal(result.editable, true);
	});

});




describe("a body a save would change", () => {

	it("stays locked when a heading ends in two line breaks", async () => {
		// The second break adds an empty line, which shows.
		const result = await editableBody("<h3>Title<br><br></h3><p>Words</p>");
		assert.equal(result.editable, false);
	});


	it("stays locked when it holds an embedded video", async () => {
		const result = await editableBody('<p>Words</p><iframe src="https://example.com/video"></iframe>');
		assert.equal(result.editable, false);
	});


	it("keeps spaces and line breaks inside a code block as they are", async () => {
		const result = await editableBody("<pre><code>one \ntwo\n</code></pre>");
		assert.equal(result.editable, true);
		assert.equal(result.editable && result.markdown, "```\none \ntwo\n```");
	});

});
