// @/tests/unit/harness-prompt.test.ts
//
// What the assistant that edits a site is told with a request
// (ai/tools/harness-prompt.ts): the user's words, what they selected in the
// preview (an element, a whole section, a place for a new section), the
// images they attached, and its scope.
//
// The preview describes a selection in words that start a known way
// ("Page section", "New section position"); the instructions the assistant
// gets depend on those first words. These tests hold the two ends together.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildHarnessPrompt, HARNESS_SCOPE } from "@/ai/tools/harness-prompt";






function message(text: string, files: { name: string }[] = []) {
	return {
		role: "user",
		parts: [
			...files.map((file) => ({ type: "file", url: `https://preview.example${file.name}`, mediaType: "image/jpeg", name: file.name })),
			{ type: "text", text },
		],
	};
}


const ELEMENT = '<h2 class="font-display">Why homeowners trust us</h2>';

const SECTION = [
	'Page section 3 of 12 on /: "Our process"',
	'Its outermost element: <div class="et_pb_section et_pb_section_2">',
	"Headings in it:",
	"  h2: Our process",
].join("\n");

const PLACE = [
	"New section position on /: between section 2 and section 3 of 12",
	'The section before it (section 2 of 12): <div class="et_pb_section et_pb_section_1">. Its text starts: BBB ACCREDITED',
	'The section after it (section 3 of 12): <div class="et_pb_section et_pb_section_2">, headed "Our process"',
].join("\n");






describe("what the assistant is told", () => {


	it("always starts with the user's words and ends with its scope", () => {
		const prompt = buildHarnessPrompt({ message: message("Make the heading blue"), selectedCodeSnippet: undefined, selectedSourceLocation: null });
		assert.equal(prompt.startsWith("Make the heading blue"), true);
		assert.equal(prompt.endsWith(HARNESS_SCOPE), true);
		// Nothing was selected or attached, so nothing is said about either.
		assert.equal(prompt.includes("<selected_"), false);
		assert.equal(prompt.includes("<new_section_position>"), false);
		assert.equal(prompt.includes("<attached_images>"), false);
	});


	it("a picked element is given as code to find", () => {
		const prompt = buildHarnessPrompt({
			message: message("Make this bigger"),
			selectedCodeSnippet: ELEMENT,
			selectedSourceLocation: { fileName: "app/faq/page.tsx", lineNumber: 31, columnNumber: 9, componentName: "FaqPage" },
		});
		assert.equal(prompt.includes(`<selected_code_snippet>\n${ELEMENT}\n</selected_code_snippet>`), true);
		assert.equal(prompt.includes("`app/faq/page.tsx:31:9` (component `FaqPage`)"), true);
		assert.equal(prompt.includes("<selected_section>"), false);
	});


	it("a whole section is given as a description, not as code", () => {
		const prompt = buildHarnessPrompt({ message: message("Darken the background"), selectedCodeSnippet: SECTION, selectedSourceLocation: null });
		assert.equal(prompt.includes(`<selected_section>\n${SECTION}\n</selected_section>`), true);
		assert.equal(prompt.includes("not its code"), true);
		assert.equal(prompt.includes("<selected_code_snippet>"), false);
		assert.equal(prompt.includes("<new_section_position>"), false);
	});


	it("a place for a new section comes with how to add one", () => {
		const prompt = buildHarnessPrompt({ message: message("Add a testimonials section here"), selectedCodeSnippet: PLACE, selectedSourceLocation: null });
		assert.equal(prompt.includes(`<new_section_position>\n${PLACE}\n</new_section_position>`), true);
		// The four things a new section must do, and the one it must not.
		assert.match(prompt, /Find how this page is built/);
		assert.match(prompt, /neighbouring sections/);
		assert.match(prompt, /work on phones/);
		assert.match(prompt, /Leave every other section of the page exactly as it is/);
		assert.match(prompt, /Do not invent facts about the business/);
		assert.match(prompt, /placeholder in square brackets/);
		assert.equal(prompt.includes("<selected_section>"), false);
		assert.equal(prompt.includes("<selected_code_snippet>"), false);
	});


	it("attached images are given by their address on the site", () => {
		const prompt = buildHarnessPrompt({
			message: message("Put these in a gallery", [{ name: "/wp-content/uploads/deck.jpg" }, { name: "/wp-content/uploads/porch.jpg" }]),
			selectedCodeSnippet: undefined,
			selectedSourceLocation: null,
		});
		assert.equal(prompt.includes("<attached_images>\n/wp-content/uploads/deck.jpg\n/wp-content/uploads/porch.jpg\n</attached_images>"), true);
		assert.match(prompt, /Do not move, rename, copy or re-create the files/);
		assert.match(prompt, /Put the image where the user asked/);
	});


	it("says an image is used by its address, and may have no file in the site's folders", () => {
		const prompt = buildHarnessPrompt({
			message: message("Use this one", [{ name: "/wp-content/uploads/deck.jpg" }]),
			selectedCodeSnippet: undefined,
			selectedSourceLocation: null,
		});
		// A site's images can be kept in separate storage: the assistant must
		// not go looking for a file under public/, or make one.
		assert.equal(prompt.includes("lives under public/"), false);
		assert.match(prompt, /There may be no file for it in the site's folders/);
		assert.match(prompt, /never create, copy, move, rename or delete one/);
		assert.match(prompt, /Never write the address of a storage or file-hosting service into a page/);
	});


	it("with an element selected, an attached image is to replace its picture", () => {
		const prompt = buildHarnessPrompt({
			message: message("Use this photo here", [{ name: "/wp-content/uploads/deck.jpg" }]),
			selectedCodeSnippet: '<img src="/old.jpg" alt="Old">',
			selectedSourceLocation: null,
		});
		assert.match(prompt, /in place of the one it shows now/);
	});


	it("a file part that is not an address on the site is left out", () => {
		const prompt = buildHarnessPrompt({
			message: message("Use this", [{ name: "https://elsewhere.example/x.jpg" }, { name: "/uploads/../../secrets.env" }, { name: "photo.jpg" }]),
			selectedCodeSnippet: undefined,
			selectedSourceLocation: null,
		});
		assert.equal(prompt.includes("<attached_images>"), false);
		assert.equal(prompt.includes("secrets.env"), false);
	});


	it("the scope names what may and may not be changed", () => {
		assert.match(HARNESS_SCOPE, /^<scope>/);
		assert.match(HARNESS_SCOPE, /<\/scope>$/);
		assert.match(HARNESS_SCOPE, /Do not change the site's backend/);
	});

	it("says how a background photo is given alt text, and where the words come from", () => {
		assert.match(HARNESS_SCOPE, /CSS background/);
		assert.match(HARNESS_SCOPE, /make it a real <img>/);
		assert.match(HARNESS_SCOPE, /content\/media\.json/);
		assert.match(HARNESS_SCOPE, /ask for it rather than writing a description yourself/);
	});

	it("says where robots.txt and a page's search visibility live", () => {
		assert.match(HARNESS_SCOPE, /\"robotsTxt\" text in content\/site\.json/);
		assert.match(HARNESS_SCOPE, /noindex, follow/);
	});


});
