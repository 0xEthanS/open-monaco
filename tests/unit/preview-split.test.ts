// @/tests/unit/preview-split.test.ts
//
// The draggable divider between the chat and the preview
// (components/chat/preview-resize-handle.tsx): how wide the chat is for a
// given drag, and when the preview snaps to phone or tablet width.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	CHAT_MIN_WIDTH,
	DEFAULT_PREVIEW_SPLIT,
	PREVIEW_MIN_WIDTH,
	PREVIEW_SNAP_POINTS,
	resolveChatWidth,
	snapSplit,
	splitFor,
} from "@/components/chat/preview-resize-handle";






// The preview's own width (the site's viewport) for a chat width: the row
// minus the chat minus the two 1px borders.
const previewWidth = (rowWidth: number, chatWidth: number) => rowWidth - chatWidth - 2;

const MOBILE = PREVIEW_SNAP_POINTS[0].width;
const TABLET = PREVIEW_SNAP_POINTS[1].width;






describe("the chat's width", () => {


	it("is its normal width before the row is measured and when nothing was dragged", () => {
		assert.equal(resolveChatWidth(DEFAULT_PREVIEW_SPLIT, 0), CHAT_MIN_WIDTH);
		assert.equal(resolveChatWidth(DEFAULT_PREVIEW_SPLIT, 1600), CHAT_MIN_WIDTH);
	});


	it("never goes below its normal width", () => {
		assert.equal(resolveChatWidth({ chatWidth: 120, snap: null }, 1600), CHAT_MIN_WIDTH);
		assert.equal(resolveChatWidth({ chatWidth: -50, snap: null }, 1600), CHAT_MIN_WIDTH);
	});


	it("never squeezes the preview below its minimum", () => {
		assert.equal(resolveChatWidth({ chatWidth: 5000, snap: null }, 1600), 1600 - PREVIEW_MIN_WIDTH);
	});


	it("stays at its normal width in a window too narrow to resize", () => {
		const narrow = CHAT_MIN_WIDTH + PREVIEW_MIN_WIDTH - 100;
		assert.equal(resolveChatWidth({ chatWidth: 900, snap: null }, narrow), CHAT_MIN_WIDTH);
		assert.equal(resolveChatWidth({ chatWidth: 900, snap: MOBILE }, narrow), CHAT_MIN_WIDTH);
	});


	it("is a whole number of pixels", () => {
		const width = resolveChatWidth({ chatWidth: 612.6, snap: null }, 1600.4);
		assert.equal(width, Math.round(width));
	});


});






describe("snapping the preview", () => {


	it("snaps to phone and tablet width when the drag comes close", () => {
		for (const point of PREVIEW_SNAP_POINTS) {
			const rowWidth = 1600;
			const exact = rowWidth - point.width - 2;
			for (const offset of [-20, 0, 20]) {
				const split = splitFor(exact + offset, rowWidth, true);
				assert.equal(split.snap, point.width, `${point.label} at ${offset}px`);
				assert.equal(previewWidth(rowWidth, resolveChatWidth(split, rowWidth)), point.width);
			}
		}
	});


	it("does not snap when the drag is not close", () => {
		const rowWidth = 1600;
		const between = rowWidth - (MOBILE + TABLET) / 2 - 2;
		assert.equal(splitFor(between, rowWidth, true).snap, null);
	});


	it("does not snap when asked not to (arrow keys)", () => {
		const rowWidth = 1600;
		const split = splitFor(rowWidth - MOBILE - 2, rowWidth, false);
		assert.equal(split.snap, null);
	});


	it("ignores a snap point that would leave the chat narrower than normal", () => {
		// Room for the chat beside a phone-width preview, but not a tablet one.
		const rowWidth = CHAT_MIN_WIDTH + TABLET - 50;
		assert.equal(splitFor(rowWidth - TABLET - 2, rowWidth, true).snap, null);
		assert.equal(splitFor(rowWidth - MOBILE - 2, rowWidth, true).snap, MOBILE);
	});


	it("keeps a snapped preview at its width when the window changes size", () => {
		const split = splitFor(1600 - MOBILE - 2, 1600, true);
		for (const rowWidth of [1200, 1600, 2200]) {
			assert.equal(previewWidth(rowWidth, resolveChatWidth(split, rowWidth)), MOBILE);
		}
	});


	it("a snap button puts the preview at exactly that width", () => {
		for (const rowWidth of [1200, 1600, 2200]) {
			for (const width of [MOBILE, TABLET]) {
				const split = snapSplit(width, rowWidth);
				assert.ok(split);
				assert.equal(split.snap, width);
				assert.equal(previewWidth(rowWidth, resolveChatWidth(split, rowWidth)), width);
			}
		}
	});


	it("a snap button is not offered when the chat would get narrower than normal", () => {
		const rowWidth = CHAT_MIN_WIDTH + TABLET - 50;
		assert.equal(snapSplit(TABLET, rowWidth), null);
		assert.ok(snapSplit(MOBILE, rowWidth));
	});



});
