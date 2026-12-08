// @/tests/unit/tracking.test.ts
//
// Reading and changing the Google tags a site loads
// (services/dev-environment/helpers/tracking.ts). The helper is the script
// the sandbox runs; here it runs against a small site in a temporary folder.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { TRACKING_HELPER } from "@/services/dev-environment/helpers/tracking";






// ============================================
// A site in a temporary folder
// ============================================
let root: string;
let site: string;


function write(file: string, content: unknown) {
	const full = path.join(site, file);
	mkdirSync(path.dirname(full), { recursive: true });
	writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
}

function read(file: string) {
	return JSON.parse(readFileSync(path.join(site, file), "utf8"));
}


type Result = { ok: boolean; error?: string; googleTags?: string[]; tagManagers?: string[]; siteVerification?: string[] };


// Run the helper the way runHelper runs it in the sandbox.
function run(command: string, payload?: unknown): Result {
	const dir = path.join(root, `run-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "helper.mjs"), TRACKING_HELPER);
	writeFileSync(path.join(dir, "payload.json"), JSON.stringify(payload ?? {}));
	const result = spawnSync("node", [path.join(dir, "helper.mjs"), command, path.join(dir, "payload.json")], { cwd: site, encoding: "utf8" });
	rmSync(dir, { recursive: true, force: true });
	assert.equal(result.stderr, "", "the helper must not crash");
	return JSON.parse(result.stdout) as Result;
}


const CONFIG = { version: 1, tracking: { file: "content/tracking.json" } };


beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "harness-tracking-"));
	site = path.join(root, "app");
	mkdirSync(site);
	write("harness.config.json", CONFIG);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});






describe("reading a site's Google tags", () => {

	it("lists the IDs the site has", () => {
		write("content/tracking.json", { googleTags: ["G-ABC1234567", "AW-123456789"], tagManagers: ["GTM-AB12CD3"] });
		assert.deepEqual(run("info"), { ok: true, googleTags: ["G-ABC1234567", "AW-123456789"], tagManagers: ["GTM-AB12CD3"], siteVerification: [] });
	});

	it("reads a site with no file yet as having none", () => {
		assert.deepEqual(run("info"), { ok: true, googleTags: [], tagManagers: [], siteVerification: [] });
	});

	it("leaves out anything in the file that is not an ID", () => {
		write("content/tracking.json", { googleTags: ["G-ABC1234567", "<script>alert(1)</script>", 7, "GTM-AB12CD3"], tagManagers: "GTM-AB12CD3" });
		assert.deepEqual(run("info"), { ok: true, googleTags: ["G-ABC1234567"], tagManagers: [], siteVerification: [] });
	});

	it("says so when the site is not set up for tags", () => {
		write("harness.config.json", { version: 1, blog: { enabled: true } });
		const result = run("info");
		assert.equal(result.ok, false);
		assert.match(result.error ?? "", /not set up for Google tags/);
	});

	it("says so when the site has no settings file at all", () => {
		rmSync(path.join(site, "harness.config.json"));
		assert.equal(run("info").ok, false);
	});

});






describe("changing a site's Google tags", () => {

	it("writes the IDs it is given", () => {
		const result = run("set", { googleTags: ["G-ABC1234567"], tagManagers: ["GTM-AB12CD3"] });
		assert.deepEqual(result, { ok: true, googleTags: ["G-ABC1234567"], tagManagers: ["GTM-AB12CD3"], siteVerification: [] });
		assert.deepEqual(read("content/tracking.json"), { googleTags: ["G-ABC1234567"], tagManagers: ["GTM-AB12CD3"], siteVerification: [] });
	});

	it("tidies an ID typed in lower case or with spaces", () => {
		const result = run("set", { googleTags: ["  g-abc1234567 "], tagManagers: [] });
		assert.deepEqual(result.googleTags, ["G-ABC1234567"]);
	});

	it("removes every tag when given none", () => {
		write("content/tracking.json", { googleTags: ["G-ABC1234567"], tagManagers: [] });
		assert.equal(run("set", { googleTags: [], tagManagers: [] }).ok, true);
		assert.deepEqual(read("content/tracking.json"), { googleTags: [], tagManagers: [], siteVerification: [] });
	});

	// Nothing is written unless every entry is right.
	const refused: [string, unknown][] = [
		["a script", { googleTags: ["<script>alert(1)</script>"], tagManagers: [] }],
		["an ID with code after it", { googleTags: ["G-ABC1234567');alert(1);//"], tagManagers: [] }],
		["an address", { googleTags: ["https://evil.example/x.js"], tagManagers: [] }],
		["a retired Universal Analytics ID", { googleTags: ["UA-1234567-1"], tagManagers: [] }],
		["a Tag Manager ID in the wrong list", { googleTags: ["GTM-AB12CD3"], tagManagers: [] }],
		["a tag ID in the Tag Manager list", { googleTags: [], tagManagers: ["G-ABC1234567"] }],
		["the same ID twice", { googleTags: ["G-ABC1234567", "g-abc1234567"], tagManagers: [] }],
		["more than ten", { googleTags: Array.from({ length: 11 }, (_, i) => `G-ABCDEFGH${String(i).padStart(2, "0")}`), tagManagers: [] }],
		["something that is not a list", { googleTags: "G-ABC1234567", tagManagers: [] }],
		["a number", { googleTags: [42], tagManagers: [] }],
	];
	for (const [what, payload] of refused) {
		it(`refuses ${what}`, () => {
			write("content/tracking.json", { googleTags: ["G-KEEP123456"], tagManagers: [] });
			const result = run("set", payload);
			assert.equal(result.ok, false);
			assert.ok(result.error);
			assert.deepEqual(read("content/tracking.json"), { googleTags: ["G-KEEP123456"], tagManagers: [] });
		});
	}

	// The site's settings name the file, and are not trusted to name any file.
	const badFiles = ["../outside.json", "content/../package.json", "package.json", "app/layout.tsx", "content/tracking.js", "/etc/passwd", "content/a b.json"];
	for (const file of badFiles) {
		it(`will not write to ${file}`, () => {
			write("harness.config.json", { version: 1, tracking: { file } });
			const result = run("set", { googleTags: ["G-ABC1234567"], tagManagers: [] });
			assert.equal(result.ok, false);
			assert.equal(existsSync(path.resolve(site, file)) && !file.startsWith("/"), false);
			assert.equal(existsSync(path.join(root, "outside.json")), false);
		});
	}

	it("says so when the site is not set up for tags", () => {
		write("harness.config.json", { version: 1 });
		assert.equal(run("set", { googleTags: ["G-ABC1234567"], tagManagers: [] }).ok, false);
		assert.equal(existsSync(path.join(site, "content/tracking.json")), false);
	});

});






describe("a site's Search Console verification codes", () => {

	const CODE = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
	const OTHER = "zYxWvUtSrQpOnMlKjIhGfEdCbA9876543210-_ZYXWV";

	it("reads the codes the site has", () => {
		write("content/tracking.json", { googleTags: [], tagManagers: [], siteVerification: [CODE, "<meta>", 3] });
		assert.deepEqual(run("info").siteVerification, [CODE]);
	});

	it("writes a code exactly as given, case and all", () => {
		const result = run("set", { googleTags: [], tagManagers: [], siteVerification: [" " + CODE + " "] });
		assert.deepEqual(result.siteVerification, [CODE]);
		assert.deepEqual(read("content/tracking.json").siteVerification, [CODE]);
	});

	it("keeps the codes when a save does not mention them", () => {
		write("content/tracking.json", { googleTags: ["G-OLD1234567"], tagManagers: [], siteVerification: [CODE] });
		const result = run("set", { googleTags: ["G-ABC1234567"], tagManagers: [] });
		assert.deepEqual(result, { ok: true, googleTags: ["G-ABC1234567"], tagManagers: [], siteVerification: [CODE] });
	});

	it("keeps the tags when a save only changes the codes", () => {
		write("content/tracking.json", { googleTags: ["G-ABC1234567"], tagManagers: ["GTM-AB12CD3"], siteVerification: [] });
		const result = run("set", { siteVerification: [CODE, OTHER] });
		assert.deepEqual(result, { ok: true, googleTags: ["G-ABC1234567"], tagManagers: ["GTM-AB12CD3"], siteVerification: [CODE, OTHER] });
	});

	const refused: [string, unknown][] = [
		["a whole meta tag", ['<meta name="google-site-verification" content="' + CODE + '" />']],
		["a script", ["<script>alert(1)</script>aaaaaaaaaaaaaaaaaaaaaa"]],
		["a code with a quote in it", [CODE + '"']],
		["a code that is too short", ["abc123"]],
		["a code that is too long", ["a".repeat(101)]],
		["the same code twice", [CODE, CODE]],
		["more than ten", Array.from({ length: 11 }, (_, i) => CODE.slice(0, 40) + String(i).padStart(3, "0"))],
		["something that is not a list", CODE],
	];
	for (const [what, siteVerification] of refused) {
		it(`refuses ${what}`, () => {
			write("content/tracking.json", { googleTags: ["G-KEEP123456"], tagManagers: [], siteVerification: [OTHER] });
			const result = run("set", { googleTags: [], tagManagers: [], siteVerification });
			assert.equal(result.ok, false);
			assert.deepEqual(read("content/tracking.json"), { googleTags: ["G-KEEP123456"], tagManagers: [], siteVerification: [OTHER] });
		});
	}

});
