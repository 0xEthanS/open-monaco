// @/tests/unit/prepare-photo.test.ts
//
// The part of lib/media/prepare-photo.ts that needs no browser: the
// description an image attached in the chat starts with, from its file's
// name. (Sizing a photo down uses the browser's canvas and has no unit test.)
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { altFromFileName } from "@/lib/media/prepare-photo";






describe("a description from a file's name", () => {


	it("turns the name into words a person can read", () => {
		assert.equal(altFromFileName("kitchen_after-2.JPG"), "Kitchen after 2");
		assert.equal(altFromFileName("New.Deck.Photo.webp"), "New Deck Photo");
		assert.equal(altFromFileName("  front porch.png"), "Front porch");
	});


	it("falls back to plain words when the name says nothing", () => {
		assert.equal(altFromFileName("IMG_.jpg"), "IMG");
		assert.equal(altFromFileName("20261124_153000.jpg"), "Uploaded image");
		assert.equal(altFromFileName(".png"), "Uploaded image");
		assert.equal(altFromFileName(""), "Uploaded image");
	});


	it("is never longer than a description may be", () => {
		assert.equal(altFromFileName(`${"very long name ".repeat(40)}.jpg`).length <= 300, true);
	});


});
