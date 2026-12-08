// @/tests/unit/colors.test.ts
//
// The colour maths behind the editor's colour picker (lib/colors.ts): reading
// a colour however a page states it, the picker's own form, whether text can
// be read against a background, and the sentences a colour change is sent to
// the assistant as. Those sentences are what ai/tools/harness-prompt.ts looks
// for, so the two are held together here.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildHarnessPrompt, CHOSEN_COLOR_MARK, COLOR_CHANGE_MARK } from "@/ai/tools/harness-prompt";
import {
	chosenColorsSentence,
	colorChangeSentence,
	colorChangesShown,
	colorChangeSummary,
	colorLabel,
	colorName,
	colorRetrySentence,
	contrastRatio,
	hardToRead,
	hexToHsv,
	hsvToHex,
	parseColor,
	sameColor,
	toHex,
	withColors,
} from "@/lib/colors";






describe("reading a colour", () => {


	it("takes the forms a page and a person write", () => {
		assert.equal(toHex("#d2202f"), "#D2202F");
		assert.equal(toHex("#D2202F"), "#D2202F");
		assert.equal(toHex("#fff"), "#FFFFFF");
		assert.equal(toHex("#1a2"), "#11AA22");
		assert.equal(toHex("rgb(210, 32, 47)"), "#D2202F");
		assert.equal(toHex("rgb(210 32 47)"), "#D2202F");
		assert.equal(toHex("rgba(246, 187, 6, 1)"), "#F6BB06");
		assert.equal(toHex("rgb(100% 0% 0%)"), "#FF0000");
		assert.equal(toHex("  RGB(0, 0, 0)  "), "#000000");
	});


	it("drops transparency, and has no colour for one that is mostly see-through", () => {
		assert.equal(toHex("rgba(210, 32, 47, 0.8)"), "#D2202F");
		assert.equal(toHex("rgb(210 32 47 / 80%)"), "#D2202F");
		assert.equal(toHex("#d2202fcc"), "#D2202F");
		assert.equal(toHex("rgba(0, 0, 0, 0)"), null);
		assert.equal(toHex("rgba(210, 32, 47, 0.2)"), null);
		assert.equal(toHex("#d2202f10"), null);
	});


	it("has none for anything that is not a colour it knows", () => {
		for (const value of ["", "red", "transparent", "#12", "#12345", "#gggggg", "rgb(1, 2)", "hsl(0, 100%, 50%)", "url(x.png)", null, undefined]) {
			assert.equal(parseColor(value as string), null, String(value));
		}
	});


	it("keeps each part between 0 and 255", () => {
		assert.equal(toHex("rgb(300, -5, 128)"), "#FF0080");
	});


});






describe("the picker's own form", () => {


	it("comes back to the same colour", () => {
		for (const hex of ["#D2202F", "#F6BB06", "#2563EB", "#16A34A", "#000000", "#FFFFFF", "#808080", "#123456"]) {
			assert.equal(hsvToHex(hexToHsv(hex)), hex, hex);
		}
	});


	it("puts the pure colour in the square's top-right corner", () => {
		assert.equal(hsvToHex({ h: 0, s: 100, v: 100 }), "#FF0000");
		assert.equal(hsvToHex({ h: 120, s: 100, v: 100 }), "#00FF00");
		assert.equal(hsvToHex({ h: 240, s: 100, v: 100 }), "#0000FF");
		// Its left edge is white to black, its bottom edge black.
		assert.equal(hsvToHex({ h: 200, s: 0, v: 100 }), "#FFFFFF");
		assert.equal(hsvToHex({ h: 200, s: 100, v: 0 }), "#000000");
	});


	it("reads the hue of a colour", () => {
		assert.equal(Math.round(hexToHsv("#FF0000").h), 0);
		assert.equal(Math.round(hexToHsv("#00FF00").h), 120);
		assert.equal(Math.round(hexToHsv("#0000FF").h), 240);
		assert.equal(Math.round(hexToHsv("#FFFF00").h), 60);
	});


	it("takes a hue past the end of the slider as the same hue", () => {
		assert.equal(hsvToHex({ h: 360, s: 100, v: 100 }), "#FF0000");
		assert.equal(hsvToHex({ h: -120, s: 100, v: 100 }), "#0000FF");
	});


});






describe("whether text can be read", () => {


	it("measures black on white as the most there is, and a colour on itself as none", () => {
		assert.equal(Math.round(contrastRatio("#000000", "#FFFFFF") as number), 21);
		assert.equal(contrastRatio("#D2202F", "#D2202F"), 1);
		// The same either way round.
		assert.equal(contrastRatio("#FFFFFF", "#000000"), contrastRatio("#000000", "#FFFFFF"));
	});


	it("says so when text and background are too close", () => {
		assert.equal(hardToRead("#FFFFFF", "#F6BB06"), true);
		assert.equal(hardToRead("#777777", "#888888"), true);
		assert.equal(hardToRead("#FFFFFF", "#D2202F"), false);
		assert.equal(hardToRead("#111827", "#FFFFFF"), false);
	});


	it("says nothing when one of the two is missing", () => {
		assert.equal(hardToRead(null, "#FFFFFF"), false);
		assert.equal(hardToRead("#FFFFFF", null), false);
		assert.equal(hardToRead("not a colour", "#FFFFFF"), false);
	});


});






describe("a colour's everyday name", () => {


	it("names the plain colours", () => {
		assert.equal(colorName("#DC2626"), "Red");
		assert.equal(colorName("#EA580C"), "Orange");
		assert.equal(colorName("#F6BB06"), "Yellow");
		assert.equal(colorName("#16A34A"), "Green");
		assert.equal(colorName("#4CC9B4"), "Teal");
		assert.equal(colorName("#2563EB"), "Blue");
		assert.equal(colorName("#7C3AED"), "Purple");
		assert.equal(colorName("#DB2777"), "Pink");
	});


	it("names white, black and the greys", () => {
		assert.equal(colorName("#FFFFFF"), "White");
		assert.equal(colorName("#FAFAFA"), "White");
		assert.equal(colorName("#000000"), "Black");
		assert.equal(colorName("#111111"), "Black");
		assert.equal(colorName("#808080"), "Grey");
		assert.equal(colorName("#D6D6D6"), "Light grey");
		assert.equal(colorName("#444444"), "Dark grey");
	});


	it("says dark, light and brown where people would", () => {
		assert.equal(colorName("#06201C"), "Dark teal");
		assert.equal(colorName("#1E3A8A"), "Blue");
		assert.equal(colorName("#0B1F4D"), "Dark blue");
		assert.equal(colorName("#BFDBFE"), "Light blue");
		assert.equal(colorName("#8B5A2B"), "Brown");
		assert.equal(colorName("#3B2414"), "Dark brown");
	});


	it("puts the name before the code, and is empty for what is not a colour", () => {
		assert.equal(colorLabel("#2563eb"), "Blue #2563EB");
		assert.equal(colorLabel("rgb(76, 201, 180)"), "Teal #4CC9B4");
		assert.equal(colorLabel("nonsense"), "");
		assert.equal(colorName(null), "");
	});


});






describe("whether the page shows what was asked for", () => {


	const change = { property: "background" as const, from: "#4CC9B4", to: "#2563EB" };


	it("takes a channel a step or two out as the same colour, and no more", () => {
		assert.equal(sameColor("#2563EB", "#2563EB"), true);
		assert.equal(sameColor("#2563EB", "rgb(38, 98, 236)"), true);
		assert.equal(sameColor("#2563EB", "#2A63EB"), false);
		assert.equal(sameColor("#2563EB", "#4CC9B4"), false);
		assert.equal(sameColor("#2563EB", null), false);
		assert.equal(sameColor("nonsense", "nonsense"), false);
	});


	it("is yes when every change asked for is showing", () => {
		assert.equal(colorChangesShown([change], { background: "#2563EB", text: "#06201C" }), true);
		assert.equal(colorChangesShown([change, { property: "text", from: "#06201C", to: "#FFFFFF" }], { background: "#2563EB", text: "#FFFFFF" }), true);
	});


	it("is no when one of them is not", () => {
		assert.equal(colorChangesShown([change], { background: "#4CC9B4" }), false);
		assert.equal(colorChangesShown([change, { property: "text", from: "#06201C", to: "#FFFFFF" }], { background: "#2563EB", text: "#06201C" }), false);
		assert.equal(colorChangesShown([change], { background: null }), false);
	});


	it("is unknown when the colours could not be read back", () => {
		assert.equal(colorChangesShown([change], null), null);
		assert.equal(colorChangesShown([change], undefined), null);
	});


});






describe("a colour change, in words", () => {


	it("is summed up by name for the bar above the message box", () => {
		assert.equal(colorChangeSummary({ property: "background", from: "#4CC9B4", to: "#2563EB" }), "Background: Teal → Blue");
		assert.equal(colorChangeSummary({ property: "border", from: null, to: "#111827" }), "Border: Dark blue");
	});


	it("can be asked for again by what the element says, once the selection is gone", () => {
		assert.equal(
			colorRetrySentence({ property: "background", from: "#4CC9B4", to: "#2563EB" }, "\"Book a visit\" (button)"),
			"That did not show: the background colour of \"Book a visit\" (button) is still #4CC9B4 in the preview. Change it so that it shows #2563EB."
		);
		assert.ok(colorRetrySentence({ property: "text", from: null, to: "#FFFFFF" }, "").includes("the element I selected before"));
	});




	it("is one sentence for each colour changed", () => {
		assert.equal(
			colorChangeSentence({ property: "background", from: "#D2202F", to: "#1D4ED8" }),
			"Change the background colour of the selected element from #D2202F to #1D4ED8."
		);
		assert.equal(
			colorChangeSentence({ property: "text", from: null, to: "#FFFFFF" }),
			"Change the text colour of the selected element to #FFFFFF."
		);
	});


	it("names the colours picked to mention", () => {
		assert.equal(chosenColorsSentence([]), "");
		assert.equal(chosenColorsSentence(["#1D4ED8"]), "Use this colour: #1D4ED8.");
		assert.equal(chosenColorsSentence(["#1D4ED8", "#F6BB06"]), "Use these colours: #1D4ED8, #F6BB06.");
	});


	it("follows what the user typed, each on its own paragraph", () => {
		assert.equal(
			withColors("  Make the button stand out  ", [{ property: "background", from: "#D2202F", to: "#1D4ED8" }, { property: "text", from: "#FFFFFF", to: "#F6BB06" }], ["#111827"]),
			[
				"Make the button stand out",
				"Change the background colour of the selected element from #D2202F to #1D4ED8.",
				"Change the text colour of the selected element from #FFFFFF to #F6BB06.",
				"Use this colour: #111827.",
			].join("\n\n")
		);
	});


	it("is a message by itself when nothing was typed, and is the typed words alone when no colour was picked", () => {
		assert.equal(withColors("", [{ property: "border", from: "#D6D6D6", to: "#111827" }], []), "Change the border colour of the selected element from #D6D6D6 to #111827.");
		assert.equal(withColors("Make the heading bigger", [], []), "Make the heading bigger");
		assert.equal(withColors("", [], []), "");
	});


});






describe("what the assistant is told about a picked colour", () => {


	const message = (text: string) => ({ parts: [{ type: "text", text }] });
	const prompt = (text: string, snippet?: string) => buildHarnessPrompt({ message: message(text), selectedCodeSnippet: snippet, selectedSourceLocation: null });


	it("recognises the sentences the message box writes", () => {
		for (const property of ["text", "background", "border"] as const) {
			assert.match(colorChangeSentence({ property, from: "#D2202F", to: "#1D4ED8" }), COLOR_CHANGE_MARK);
			assert.match(colorChangeSentence({ property, from: null, to: "#1D4ED8" }), COLOR_CHANGE_MARK);
		}
		assert.match(chosenColorsSentence(["#1D4ED8"]), CHOSEN_COLOR_MARK);
		assert.match(chosenColorsSentence(["#1D4ED8", "#F6BB06"]), CHOSEN_COLOR_MARK);
	});


	it("does not take ordinary words about colour for one", () => {
		for (const text of ["Change the background colour to something warmer", "Make the text colour of the selected element blue", "Use this colour scheme", "Change the heading"]) {
			assert.doesNotMatch(text, COLOR_CHANGE_MARK, text);
			assert.doesNotMatch(text, CHOSEN_COLOR_MARK, text);
		}
	});


	it("is told to use the colour exactly, to change this element only and to say what else changed", () => {
		const text = prompt(withColors("", [{ property: "background", from: "#D2202F", to: "#1D4ED8" }], []), "<button class=\"cta\">Book a visit</button>");
		assert.ok(text.includes("Change the background colour of the selected element from #D2202F to #1D4ED8."));
		assert.ok(text.includes("Use the colour exactly as written"));
		assert.ok(text.includes("Change this element only"));
		assert.ok(text.includes("name anything else on the site that changed colour"));
		// The selection is still there beside it.
		assert.ok(text.includes("<selected_code_snippet>"));
	});


	it("is told to use a chosen colour exactly, without the rest", () => {
		const text = prompt(withColors("Make the header this colour", [], ["#1D4ED8"]));
		assert.ok(text.includes("Use this colour: #1D4ED8."));
		assert.ok(text.includes("exactly as written"));
		assert.equal(text.includes("Change this element only"), false);
	});


	it("is told nothing extra for a request with no picked colour", () => {
		const text = prompt("Make the heading bigger");
		assert.equal(text.includes("colour picker"), false);
	});


});
