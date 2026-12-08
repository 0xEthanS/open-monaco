// @/tests/unit/page-tools.test.ts
//
// The page tools' checks (lib/page-tools/*): what counts as a problem with
// a page's link preview, how accessibility findings are worded and grouped,
// and how a page's layout shift is scored and shared out among the elements
// that moved. The data comes from the preview, which runs the site's own
// scripts, so the readers are tested with things that are not what they
// should be.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { accessibilityWords, groupAccessibility, readAccessibility } from "@/lib/page-tools/accessibility";
import { layoutShiftRating, layoutShiftScore, readLayoutShift, shiftedElements, type ShiftEntry } from "@/lib/page-tools/layout-shift";
import { openGraphCard, openGraphFindings, readOpenGraph } from "@/lib/page-tools/open-graph";






// ============================================
// Open Graph
// ============================================


const goodPage = {
	path: "/",
	title: "Marlowe Street Dental",
	tags: {
		"description": "Same-day appointments and clear pricing.",
		"og:title": "Marlowe Street Dental",
		"og:description": "Same-day appointments and clear pricing.",
		"og:image": "https://example.com/og.jpg",
		"twitter:card": "summary_large_image",
	},
	canonical: "https://example.com/",
	image: { src: "https://example.com/og.jpg", url: "https://example.com/og.jpg", local: false, relative: false, ok: true, width: 1200, height: 630 },
};

const titles = (raw: unknown) => openGraphFindings(readOpenGraph(raw)!).map((finding) => finding.title);


describe("Open Graph: reading what the preview sent", () => {


	it("is nothing for what is not an answer", () => {
		assert.equal(readOpenGraph(null), null);
		assert.equal(readOpenGraph("tags"), null);
		assert.equal(readOpenGraph(undefined), null);
	});


	it("keeps only the tags a link preview uses, as text", () => {
		const data = readOpenGraph({ path: "/about", title: "About", tags: { "og:title": "  About   us ", "viewport": "width=device-width", "og:image": 12, "<script>": "x" } })!;
		assert.deepEqual(data.tags, { "og:title": "About us", "og:image": "" });
		assert.equal(data.path, "/about");
	});


	it("never keeps a picture address that is not a web address", () => {
		const data = readOpenGraph({ ...goodPage, image: { ...goodPage.image, url: "javascript:alert(1)" } })!;
		assert.equal(data.image?.url, "");
		assert.equal(readOpenGraph({ ...goodPage, path: "javascript:x" })!.path, "/");
	});


});


describe("Open Graph: the card", () => {


	it("shows the sharing title, description and picture", () => {
		const card = openGraphCard(readOpenGraph(goodPage)!);
		assert.deepEqual(card, { title: "Marlowe Street Dental", description: "Same-day appointments and clear pricing.", image: "https://example.com/og.jpg", large: true });
	});


	it("falls back to the page's own title and description, as apps do", () => {
		const card = openGraphCard(readOpenGraph({ path: "/", title: "Home", tags: { description: "Welcome." }, image: null })!);
		assert.equal(card.title, "Home");
		assert.equal(card.description, "Welcome.");
		assert.equal(card.image, "");
	});


	it("shows no picture that did not load", () => {
		assert.equal(openGraphCard(readOpenGraph({ ...goodPage, image: { ...goodPage.image, ok: false } })!).image, "");
	});


});


describe("Open Graph: what is wrong", () => {


	it("finds nothing on a page with everything in place", () => {
		assert.deepEqual(titles(goodPage), []);
	});


	it("says a page with no picture has none, as a problem", () => {
		const found = openGraphFindings(readOpenGraph({ ...goodPage, image: null, tags: { ...goodPage.tags, "og:image": "" } })!);
		assert.equal(found.length, 1);
		assert.equal(found[0].title, "No picture");
		assert.equal(found[0].level, "problem");
		assert.equal(found[0].fix, "assistant");
		assert.match(found[0].ask ?? "", /1200 by 630/);
	});


	it("tells a missing sharing title (fine) from no title at all (a problem)", () => {
		const { "og:title": _title, ...withoutTitle } = goodPage.tags;
		const some = openGraphFindings(readOpenGraph({ ...goodPage, tags: withoutTitle })!);
		assert.deepEqual(some.map((finding) => [finding.title, finding.level]), [["No title set for sharing", "improve"]]);
		const none = openGraphFindings(readOpenGraph({ ...goodPage, title: "", tags: withoutTitle })!);
		assert.deepEqual(none.map((finding) => [finding.title, finding.level, finding.fix]), [["This page has no title", "problem", "seo"]]);
	});


	it("says a picture written as localhost cannot be loaded by anyone", () => {
		const found = titles({ ...goodPage, image: { ...goodPage.image, local: true } });
		assert.deepEqual(found, ["The picture's address is not your website's"]);
	});


	it("says a picture that does not load does not", () => {
		assert.deepEqual(titles({ ...goodPage, image: { ...goodPage.image, ok: false, width: 0, height: 0 } }), ["The picture does not load"]);
	});


	it("says a small picture is small, and a square one will be cropped", () => {
		assert.deepEqual(titles({ ...goodPage, image: { ...goodPage.image, width: 300, height: 157 } }), ["The picture is small"]);
		assert.deepEqual(titles({ ...goodPage, image: { ...goodPage.image, width: 1200, height: 1200 } }), ["The picture will be cropped"]);
	});


	it("says a long title or description may be cut off, to be changed with the SEO button", () => {
		const found = openGraphFindings(readOpenGraph({ ...goodPage, tags: { ...goodPage.tags, "og:title": "T".repeat(80), "og:description": "D".repeat(260) } })!);
		assert.deepEqual(found.map((finding) => [finding.title, finding.fix]), [["The title may be cut off", "seo"], ["The description may be cut off", "seo"]]);
	});


	it("says a page address written as localhost is not the website's", () => {
		assert.deepEqual(titles({ ...goodPage, tags: { ...goodPage.tags, "og:url": "http://localhost:3000/" } }), ["The page's address is not your website's"]);
		assert.deepEqual(titles({ ...goodPage, canonical: "https://example.com/localhost" }), []);
	});


	it("asks for the X card type only when there is a picture to show large", () => {
		const { "twitter:card": _card, ...withoutCard } = goodPage.tags;
		assert.deepEqual(titles({ ...goodPage, tags: withoutCard }), ["No card type for X"]);
		assert.deepEqual(titles({ ...goodPage, tags: withoutCard, image: null }), ["No picture"]);
	});


});






// ============================================
// Accessibility Audit
// ============================================


const finding = (rule: string, impact: string, index: number = 0) => ({ rule, impact, help: "Images must have alternative text", index, tag: "img", label: "A image", html: "<img src=\"a.jpg\">" });


describe("Accessibility Audit: reading what the preview sent", () => {


	it("is nothing for what is not an answer, and not ready while the checker is being set up", () => {
		assert.equal(readAccessibility(null), null);
		assert.equal(readAccessibility({ ready: false })?.ready, false);
		assert.equal(readAccessibility({})?.ready, false);
	});


	it("keeps findings with a real rule name, and gives an unknown seriousness the least", () => {
		const result = readAccessibility({ ready: true, path: "/", total: 3, findings: [finding("image-alt", "critical"), finding("Not A Rule!", "serious"), finding("link-name", "enormous"), "nonsense"] })!;
		assert.deepEqual(result.findings.map((item) => [item.rule, item.impact]), [["image-alt", "critical"], ["link-name", "minor"]]);
		assert.equal(result.total, 3);
	});


	it("marks an element that could not be found again as not showable", () => {
		const result = readAccessibility({ ready: true, findings: [{ ...finding("image-alt", "critical"), index: -1 }, { ...finding("image-alt", "critical"), index: "2" }] })!;
		assert.deepEqual(result.findings.map((item) => item.index), [-1, -1]);
	});


	it("carries a failed run through", () => {
		assert.equal(readAccessibility({ ready: true, failed: true })?.failed, true);
	});


});


describe("Accessibility Audit: in words", () => {


	it("rewords the common rules and says how each is put right", () => {
		assert.equal(accessibilityWords({ rule: "image-alt", help: "" }).title, "Image with no description");
		assert.equal(accessibilityWords({ rule: "image-alt", help: "" }).fix, "alt");
		assert.equal(accessibilityWords({ rule: "color-contrast", help: "" }).fix, "colors");
		assert.equal(accessibilityWords({ rule: "link-name", help: "" }).fix, "assistant");
	});


	it("keeps axe's own sentence for a rule it has no words for, and names the check in the request", () => {
		const words = accessibilityWords({ rule: "aria-valid-attr", help: "ARIA attributes must conform to valid names" });
		assert.equal(words.title, "ARIA attributes must conform to valid names");
		assert.equal(words.fix, "assistant");
		assert.match(words.ask, /aria-valid-attr/);
	});


	it("groups by how serious, worst first, then by rule with the most findings first", () => {
		const result = readAccessibility({ ready: true, findings: [finding("link-name", "serious", 0), finding("image-alt", "critical", 1), finding("color-contrast", "serious", 2), finding("color-contrast", "serious", 3)] })!;
		const groups = groupAccessibility(result.findings);
		assert.deepEqual(groups.map((group) => [group.impact, group.count]), [["critical", 1], ["serious", 3]]);
		assert.deepEqual(groups[1].rules.map((rule) => [rule.rule, rule.findings.length]), [["color-contrast", 2], ["link-name", 1]]);
	});


	it("has no groups for a clean page", () => {
		assert.deepEqual(groupAccessibility([]), []);
	});


});






// ============================================
// Layout Shift
// ============================================


const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const entry = (value: number, time: number, sources: ShiftEntry["sources"] = [], input: boolean = false): ShiftEntry => ({ value, time, input, sources });
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);


describe("Layout Shift: the score", () => {


	it("is nothing for a page where nothing moved", () => {
		assert.equal(layoutShiftScore([]), 0);
	});


	it("adds up shifts less than a second apart", () => {
		near(layoutShiftScore([entry(0.05, 100), entry(0.03, 600), entry(0.02, 1400)]), 0.1);
	});


	it("is the worst burst, not the total, when shifts are far apart", () => {
		near(layoutShiftScore([entry(0.05, 100), entry(0.2, 5000), entry(0.01, 5500), entry(0.04, 12000)]), 0.21);
	});


	it("ends a burst after five seconds even when the shifts keep coming", () => {
		const steady = Array.from({ length: 8 }, (_, i) => entry(0.01, i * 900));
		// Shifts at 0, 900 ... 4500 are one burst (six of them); the one at 5400 starts another.
		near(layoutShiftScore(steady), 0.06);
	});


	it("leaves out a shift right after a click or a key", () => {
		near(layoutShiftScore([entry(0.3, 100, [], true), entry(0.02, 200)]), 0.02);
	});


	it("is rated by Google's lines", () => {
		assert.equal(layoutShiftRating(0), "good");
		assert.equal(layoutShiftRating(0.1), "good");
		assert.equal(layoutShiftRating(0.2), "needs-improvement");
		assert.equal(layoutShiftRating(0.26), "poor");
	});


});


describe("Layout Shift: what moved", () => {


	const elements = [
		{ tag: "img", label: "A image", html: "<img>", image: true, sized: false },
		{ tag: "p", label: "\"Welcome\" (text)", html: "<p>", image: false, sized: true },
		{ tag: "div", label: "A part of the page", html: "<div>", image: false, sized: true },
		{ tag: "h1", label: "\"Hello\" (heading)", html: "<h1>", image: false, sized: true },
	];


	it("is nothing for what is not an answer, and says when the browser does not report shifts", () => {
		assert.equal(readLayoutShift(null), null);
		assert.equal(readLayoutShift({})?.supported, false);
		assert.equal(readLayoutShift({ supported: true })?.supported, true);
	});


	it("drops a source that points at no element", () => {
		const result = readLayoutShift({ supported: true, elements, entries: [{ value: 0.1, time: 10, sources: [{ index: 9, from: box(0, 0, 1, 1), to: box(0, 5, 1, 1) }, { index: 1, from: box(0, 0, 10, 10), to: box(0, 20, 10, 10) }] }] })!;
		assert.deepEqual(result.entries[0].sources.map((source) => source.index), [1]);
	});


	it("shares a shift's score among its elements, the larger and further-moved getting more, most first", () => {
		const result = readLayoutShift({ supported: true, elements, entries: [{
			value: 0.2, time: 10, sources: [
				{ index: 1, from: box(0, 100, 100, 20), to: box(0, 300, 100, 20) },
				{ index: 2, from: box(0, 200, 100, 20), to: box(0, 300, 100, 20) },
			],
		}] })!;
		const moved = shiftedElements(result);
		assert.deepEqual(moved.map((element) => element.index), [1, 2]);
		near(moved[0].score + moved[1].score, 0.2);
		near(moved[0].share, 2 / 3);
		near(moved[1].share, 1 / 3);
	});


	it("adds an element's shifts together and keeps its largest move for the replay", () => {
		const result = readLayoutShift({ supported: true, elements, entries: [
			{ value: 0.1, time: 10, sources: [{ index: 1, from: box(0, 100, 100, 20), to: box(0, 110, 100, 20) }] },
			{ value: 0.05, time: 400, sources: [{ index: 1, from: box(0, 110, 100, 20), to: box(0, 400, 100, 20) }] },
		] })!;
		const moved = shiftedElements(result);
		assert.equal(moved.length, 1);
		near(moved[0].score, 0.15);
		assert.deepEqual([moved[0].from.y, moved[0].to.y], [110, 400]);
	});


	it("leaves out what moved right after a click or a key", () => {
		const result = readLayoutShift({ supported: true, elements, entries: [{ value: 0.4, time: 10, input: true, sources: [{ index: 1, from: box(0, 0, 10, 10), to: box(0, 50, 10, 10) }] }] })!;
		assert.deepEqual(shiftedElements(result), []);
	});


	it("guesses why from how it moved", () => {
		const one = (index: number, from: ReturnType<typeof box>, to: ReturnType<typeof box>) =>
			shiftedElements(readLayoutShift({ supported: true, elements, entries: [{ value: 0.1, time: 10, sources: [{ index, from, to }] }] })!)[0].cause;
		// An image with no size set, however it moved.
		assert.equal(one(0, box(0, 0, 100, 0), box(0, 0, 100, 300)), "image-size");
		// Not there, then there.
		assert.equal(one(2, box(0, 0, 0, 0), box(0, 0, 300, 80)), "appeared");
		// Same place, another size: text redrawn.
		assert.equal(one(3, box(0, 50, 300, 40), box(0, 50, 300, 48)), "resized");
		// Moved without changing: pushed by something above.
		assert.equal(one(1, box(0, 100, 300, 40), box(0, 380, 300, 40)), "pushed");
	});


});
