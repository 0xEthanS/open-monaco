// @/tests/unit/preview-errors.test.ts
//
// Which errors from a site's preview are the site's own (lib/preview-errors.ts).
// The messages below are React's, shaped as the six hydration warnings in the
// PreviewError table were on 2026-12-02: five were about attributes that a
// browser extension or the editor's picker had put on <html> or <body>, and
// the sixth was cut off before its diff.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addedFromOutsideTheSite } from "@/lib/preview-errors";






// React's warning, with the given lines as its diff.
const warning = (diff: string[]) => [
	"A tree hydrated but some attributes of the server rendered HTML didn't match the client properties. This won't be patched up. This can happen if a SSR-ed Client Component used:",
	"",
	"- A server/client branch `if (typeof window !== 'undefined')`.",
	"- Variable input such as `Date.now()` or `Math.random()` which changes each time it's called.",
	"- Date formatting in a user's locale which doesn't match the server.",
	"- External changing data without sending a snapshot of it along with the HTML.",
	"- Invalid HTML tag nesting.",
	"",
	"It can also happen if the client has a browser extension installed which messes with the HTML before React loaded.",
	"",
	"https://react.dev/link/hydration-mismatch",
	"",
	"  ...",
	"    <HotReload globalError={[...]} webSocket={WebSocket} staticIndicatorState={{pathname:null, ...}}>",
	"                      <RootLayout>",
	...diff,
	"                  ...",
	"",
].join("\n");


describe("a hydration warning about something outside the site", () => {


	it("is one about an attribute a browser extension put on <html>", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html",
			"                          lang=\"en\"",
			"                          className=\"inter_3b580775-module__zj7OgG__variable newsreader_471f7e9a-module__XbuEuq__varia...\"",
			"-                         data-scribe-recorder-ready=\"true\"",
			"                        >",
		])), true);
	});


	it("is one about the style the editor's picker puts on <body>", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html lang=\"en-US\" className=\"roboto_b5f...\">",
			"                          <body",
			"                            className=\"min-h-full\"",
			"-                           style={{touch-action:\"none\"}}",
			"                          >",
		])), true);
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html lang=\"en\">",
			"                          <body",
			"                            className=\"min-h-screen pokeball-bg\"",
			"-                           style={{}}",
			"                          >",
		])), true);
	});


	it("is one with several such attributes, on both", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html",
			"                          lang=\"en\"",
			"-                         data-gr-ext-installed=\"\"",
			"                        >",
			"                          <body",
			"-                           cz-shortcut-listen=\"true\"",
			"-                           data-new-gr-c-s-check-loaded=\"14.1100.0\"",
			"                          >",
		])), true);
	});


});


describe("a hydration warning that is the site's own", () => {


	it("is one where the site rendered a different value", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html",
			"                          lang=\"en\"",
			"+                         className=\"light\"",
			"-                         className=\"dark\"",
			"                        >",
		])), false);
	});


	it("is one deeper in the page than <html> and <body>", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html lang=\"en\">",
			"                          <body className=\"min-h-full\">",
			"                            <div",
			"                              className=\"hero\"",
			"-                             style={{opacity:\"0\"}}",
			"                            >",
		])), false);
	});


	it("is one about an attribute nothing outside the site would add", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html",
			"-                         lang=\"fr\"",
			"                        >",
		])), false);
	});


	it("is one where an outside attribute and a real mismatch come together", () => {
		assert.equal(addedFromOutsideTheSite(warning([
			"                        <html lang=\"en\">",
			"                          <body",
			"-                           style={{touch-action:\"none\"}}",
			"                          >",
			"                            <time",
			"+                             dateTime=\"2026-12-02T19:40:00Z\"",
			"-                             dateTime=\"2026-12-02T19:39:58Z\"",
			"                            >",
		])), false);
	});


});


describe("when it cannot tell", () => {


	it("says the error is the site's when the diff was cut off", () => {
		// The route keeps 2,000 characters; one of the six ended before its diff.
		assert.equal(addedFromOutsideTheSite(warning([
			"                      <html lang=\"en-US\" className=\"roboto_b5f...\">",
			"                        <body className=\"min-h-full\">",
		])), false);
		assert.equal(addedFromOutsideTheSite(warning([]).slice(0, 300)), false);
	});


	it("leaves every other kind of error alone", () => {
		assert.equal(addedFromOutsideTheSite("Button is not defined"), false);
		assert.equal(addedFromOutsideTheSite("Hydration failed because the server rendered text didn't match the client."), false);
		assert.equal(addedFromOutsideTheSite("ResizeObserver loop completed with undelivered notifications."), false);
		assert.equal(addedFromOutsideTheSite(""), false);
		assert.equal(addedFromOutsideTheSite(null), false);
		assert.equal(addedFromOutsideTheSite(undefined), false);
	});


});
