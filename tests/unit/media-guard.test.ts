// @/tests/unit/media-guard.test.ts
//
// The image rules for a site whose media is kept in the shared bucket
// (services/dev-environment/helpers/media-guard.ts): no image file in the
// site's folders, and an image is used by the site's own address. The helper
// is the script the sandbox runs; here it runs against a real git repository
// in a temporary folder, the way the sandbox's working copy is one.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MEDIA_GUARD_HELPER } from "@/services/dev-environment/helpers/media-guard";






// ============================================
// A site, published once, in a temporary folder
// ============================================
let root: string;
let site: string;


function git(...args: string[]) {
	return execFileSync("git", args, { cwd: site, encoding: "utf8" }).trim();
}


function write(file: string, content: unknown) {
	const full = path.join(site, file);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
}


function read(file: string) {
	return readFileSync(path.join(site, file), "utf8");
}


// biome-ignore lint/suspicious/noExplicitAny: the helper's answer
type Result = any;


// Run the helper the way runHelper runs it in the sandbox.
function check(payload: Record<string, unknown> = { fix: true }): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), MEDIA_GUARD_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify({ mediaHost: "media.example.com", ...payload }));
	const result = spawnSync("node", [path.join(dir, "helper.mjs"), "check", path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(result.stderr, "", "the helper must not crash");
	return JSON.parse(result.stdout);
}


const PAGE = [
	"export default function Page() {",
	"\treturn (",
	"\t\t<main>",
	"\t\t\t<h1>Kitchens</h1>",
	"\t\t\t<img src=\"/wp-content/uploads/kitchen.jpg\" alt=\"A kitchen\" />",
	"\t\t</main>",
	"\t);",
	"}",
	"",
].join("\n");


// What a bucket site's .gitignore refuses (citrus-graft writes the full list).
const IGNORE = ["node_modules/", ".next/", "/local-media/", "*.jpg", "*.jpeg", "*.png", "*.svg", "*.webp", "*.woff2", ""].join("\n");


function bucketSite() {
	write("content/media-stored.json", {
		base: "https://media.example.com/site",
		prefixes: ["wp-content"],
		files: ["/wp-content/uploads/kitchen.jpg", "/wp-content/uploads/deck.jpg"],
	});
}


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-media-guard-"));
	site = path.join(root, "site");
	mkdirSync(site, { recursive: true });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	write(".gitignore", IGNORE);
	write("harness.config.json", { version: 1, seo: { routesFile: "content/routes.json" } });
	write("content/routes.json", {});
	write("content/site.json", { name: "Example", origin: "https://example.com" });
	write("content/media.json", []);
	write("app/kitchens/page.tsx", PAGE);
	write("public/site/builder/common.css", ".a { color: red; }\n");
	bucketSite();
	git("add", "-A");
	git("commit", "-q", "-m", "Published");
});


afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






describe("a site that keeps its media in the bucket", () => {


	it("says nothing about a site with no changes", () => {
		assert.deepEqual(check(), { ok: true, mode: "bucket", removed: [], rewritten: [], blocked: [], warnings: [] });
	});


	it("removes an image file put in the site's folders, ignored by git or not", () => {
		// Ignored by the site's .gitignore: git would never have published
		// it, and the page using it would have shown a broken picture.
		write("public/site/logo.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
		write("public/wp-content/uploads/new.jpg", "image");
		// Not in the ignore list at all.
		write("public/clip.mp4", "video");
		// A stylesheet is not media and stays.
		write("public/site/extra.css", ".b { color: blue; }\n");

		const result = check();
		assert.deepEqual([...result.removed].sort(), ["public/clip.mp4", "public/site/logo.svg", "public/wp-content/uploads/new.jpg"]);
		assert.deepEqual(result.blocked, []);
		assert.equal(existsSync(path.join(site, "public/site/logo.svg")), false);
		assert.equal(existsSync(path.join(site, "public/wp-content/uploads/new.jpg")), false);
		assert.equal(existsSync(path.join(site, "public/clip.mp4")), false);
		assert.equal(existsSync(path.join(site, "public/site/extra.css")), true);
	});


	it("takes out an image file that was forced into git's index", () => {
		write("public/site/hero.png", "image");
		git("add", "-f", "public/site/hero.png");

		const result = check();
		assert.deepEqual(result.removed, ["public/site/hero.png"]);
		assert.equal(existsSync(path.join(site, "public/site/hero.png")), false);
		assert.equal(git("diff", "--cached", "--name-only"), "");
	});


	it("does not look in installed packages, the build, or a working machine's copy of the media", () => {
		write("node_modules/pkg/icon.png", "image");
		write(".next/static/media/a.woff2", "font");
		write("local-media/wp-content/uploads/kitchen.jpg", "image");

		const result = check();
		assert.deepEqual(result.removed, []);
		assert.equal(existsSync(path.join(site, "node_modules/pkg/icon.png")), true);
		assert.equal(existsSync(path.join(site, "local-media/wp-content/uploads/kitchen.jpg")), true);
	});


	it("rewrites the storage's address to the site's own, in every form it is written", () => {
		write("app/kitchens/page.tsx", PAGE.replace(
			"<img src=\"/wp-content/uploads/kitchen.jpg\" alt=\"A kitchen\" />",
			[
				"<img src=\"https://media.example.com/site/wp-content/uploads/deck.jpg\" alt=\"A deck\" />",
				"\t\t\t<div style={{ backgroundImage: \"url(//media.example.com/site/wp-content/uploads/kitchen.jpg)\" }} />",
			].join("\n"),
		));

		const result = check();
		assert.deepEqual(result.rewritten, [{ file: "app/kitchens/page.tsx", count: 2 }]);
		assert.deepEqual(result.blocked, []);
		const page = read("app/kitchens/page.tsx");
		assert.equal(page.includes("media.example.com"), false);
		assert.equal(page.includes("src=\"/wp-content/uploads/deck.jpg\""), true);
		assert.equal(page.includes("url(/wp-content/uploads/kitchen.jpg)"), true);

		// Nothing left to say the second time.
		const again = check();
		assert.deepEqual(again.rewritten, []);
		assert.deepEqual(again.blocked, []);
	});


	it("also knows the storage by the host the server names, and blocks an address in another site's folder", () => {
		write("app/kitchens/page.tsx", PAGE.replace("/wp-content/uploads/kitchen.jpg", "https://media.example.com/other-site/wp-content/uploads/theirs.jpg"));

		const result = check();
		assert.deepEqual(result.rewritten, []);
		assert.equal(result.blocked.length, 1);
		assert.equal(result.blocked[0].file, "app/kitchens/page.tsx");
		assert.match(result.blocked[0].what, /not this site's/);
		// Left as written: there is no right address to turn it into.
		assert.equal(read("app/kitchens/page.tsx").includes("other-site"), true);
	});


	it("blocks an image pasted into a file as data, and leaves a short inline icon alone", () => {
		const pasted = `data:image/png;base64,${"A".repeat(3000)}`;
		write("components/hero.tsx", `export const Hero = () => <img src="${pasted}" alt="" />;\n`);
		write("components/icon.css", ".i { mask: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E\"); }\n");

		const result = check();
		assert.deepEqual(result.blocked.map((item: Result) => item.file), ["components/hero.tsx"]);
		assert.match(result.blocked[0].what, /pasted into the file as data/);
	});


	it("warns about an image the site does not have, and about one kept on another website", () => {
		write("app/kitchens/page.tsx", PAGE.replace(
			"<img src=\"/wp-content/uploads/kitchen.jpg\" alt=\"A kitchen\" />",
			[
				"<img src=\"/wp-content/uploads/not-there.jpg\" alt=\"\" />",
				"\t\t\t<img src=\"https://images.unsplash.com/photo-1.jpg\" alt=\"\" />",
				"\t\t\t<img src=\"/wp-content/uploads/deck.jpg\" alt=\"A deck\" />",
			].join("\n"),
		));

		const result = check();
		assert.deepEqual(result.blocked, []);
		assert.deepEqual(result.rewritten, []);
		assert.equal(result.warnings.length, 2);
		assert.match(result.warnings[0].what, /\/wp-content\/uploads\/not-there\.jpg, which is not one of the site's images/);
		assert.match(result.warnings[1].what, /another website \(images\.unsplash\.com\)/);
	});


	it("does not blame a change for an address the published site already used, or one only in removed lines", () => {
		// kitchen-small.jpg is not in the stored list, but the published
		// site already refers to it.
		write("app/old/page.tsx", "export default () => <img src=\"/wp-content/uploads/kitchen-small.jpg\" alt=\"\" />;\n");
		git("add", "-A");
		git("commit", "-q", "-m", "Published again");

		// A new page copies that reference; the old page drops it.
		write("app/new/page.tsx", "export default () => <img src=\"/wp-content/uploads/kitchen-small.jpg\" alt=\"\" />;\n");
		write("app/old/page.tsx", "export default () => <p>No picture</p>;\n");

		const result = check();
		assert.deepEqual(result.warnings, []);
		assert.deepEqual(result.blocked, []);
	});


	it("leaves the site's own record of its media alone", () => {
		// The record is addresses by design, and its `base` is the storage's.
		write("content/media-stored.json", {
			base: "https://media.example.com/site",
			prefixes: ["wp-content"],
			files: ["/wp-content/uploads/kitchen.jpg", "/wp-content/uploads/deck.jpg", "/wp-content/uploads/brand-new.jpg"],
		});
		write("content/media.json", [{ id: 1, path: "/wp-content/uploads/brand-new.jpg", sizes: { medium: "/wp-content/uploads/brand-new-300x225.jpg" } }]);

		const result = check();
		assert.deepEqual(result.warnings, []);
		assert.deepEqual(result.blocked, []);
		assert.deepEqual(result.rewritten, []);
	});


	it("with fix off, reports the same things and changes nothing", () => {
		write("public/site/logo.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
		const changed = PAGE.replace("/wp-content/uploads/kitchen.jpg", "https://media.example.com/site/wp-content/uploads/deck.jpg");
		write("app/kitchens/page.tsx", changed);

		const result = check({ fix: false });
		assert.deepEqual(result.removed, []);
		assert.deepEqual(result.rewritten, []);
		assert.deepEqual(result.blocked.map((item: Result) => item.file).sort(), ["app/kitchens/page.tsx", "public/site/logo.svg"]);
		assert.equal(existsSync(path.join(site, "public/site/logo.svg")), true);
		assert.equal(read("app/kitchens/page.tsx"), changed);
	});


});






describe("a site that keeps its images in its own folders", () => {


	it("is left completely alone", () => {
		rmSync(path.join(site, "content/media-stored.json"));
		git("add", "-A");
		git("commit", "-q", "-m", "A site with its images in the repository");

		write("public/wp-content/uploads/new.jpg", "image");
		write("app/kitchens/page.tsx", PAGE.replace("/wp-content/uploads/kitchen.jpg", "https://media.example.com/site/wp-content/uploads/deck.jpg"));

		assert.deepEqual(check(), { ok: true, mode: "repo" });
		assert.equal(existsSync(path.join(site, "public/wp-content/uploads/new.jpg")), true);
		assert.equal(read("app/kitchens/page.tsx").includes("media.example.com"), true);
	});


});
