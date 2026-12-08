// @/tests/unit/sandbox-scripts.test.ts
//
// The code that is written into the sandbox lives in String.raw template
// strings (the bridge, the proxy and the injected helpers), so the
// type-checker never reads it. A stray backtick or a typo only shows up
// when a sandbox next opens. This parses each one with Node (the house
// rule's `node --check`).
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { BRIDGE_SCRIPT } from "@/services/dev-environment/bridge-script";
import { FRESH_STYLES_FILE, FRESH_STYLES_SCRIPT } from "@/services/dev-environment/fresh-styles-script";
import { BLOG_POST_HELPER } from "@/services/dev-environment/helpers/blog-post";
import { PAGE_SEO_HELPER } from "@/services/dev-environment/helpers/page-seo";
import { ROBOTS_TXT_HELPER } from "@/services/dev-environment/helpers/robots-txt";
import { RUN_GUARD_HELPER } from "@/services/dev-environment/helpers/run-guard";
import { TEXT_EDIT_HELPER } from "@/services/dev-environment/helpers/text-edit";
import { TRACKING_HELPER } from "@/services/dev-environment/helpers/tracking";
import { PROXY_SCRIPT } from "@/services/dev-environment/proxy-script";
import { SUPERVISOR_SCRIPT } from "@/services/dev-environment/providers/modal/supervisor-script";






function check(source: string, fileName: string) {
	const dir = mkdtempSync(path.join(os.tmpdir(), "harness-scripts-"));
	try {
		const file = path.join(dir, fileName);
		writeFileSync(file, source);
		const result = spawnSync("node", ["--check", file], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr.split(dir).join(""));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}






describe("code written into the sandbox parses", () => {


	// Served to the browser as a plain script.
	it("bridge script (selection, SEO cards)", () => check(BRIDGE_SCRIPT, "bridge.js"));

	// Run by Node as modules.
	it("proxy script", () => check(PROXY_SCRIPT, "proxy.mjs"));
	it("run guard helper (also restores undo steps)", () => check(RUN_GUARD_HELPER, "helper.mjs"));
	it("blog post helper", () => check(BLOG_POST_HELPER, "helper.mjs"));
	it("text edit helper (alt text from the SEO card)", () => check(TEXT_EDIT_HELPER, "helper.mjs"));
	it("tracking helper (Google tags)", () => check(TRACKING_HELPER, "helper.mjs"));
	it("page SEO helper (title and description)", () => check(PAGE_SEO_HELPER, "helper.mjs"));
	it("robots.txt helper", () => check(ROBOTS_TXT_HELPER, "helper.mjs"));

	// Written into the Modal image and run as the sandbox's main command.
	it("supervisor (starts the servers on Modal)", () => check(SUPERVISOR_SCRIPT.trimStart(), "supervisor.mjs"));

	// Loaded into the site's dev server with --require.
	it("fresh styles (a stylesheet change always shows)", () => check(FRESH_STYLES_SCRIPT, FRESH_STYLES_FILE));


});






// fresh-styles-script.ts: Tailwind's plugin must never read the same modified
// time twice for a stylesheet (it would keep a stale compile), and nobody
// else's reads may change. Run the way the dev server runs it: --require.
describe("fresh styles, loaded into a node process", () => {


	const sameTwice = "const fs = require('fs'); const f = process.argv[2]; const a = fs.statSync(f).mtimeMs; const b = fs.statSync(f).mtimeMs; console.log(a === b, Math.floor(a) === Math.floor(b));";

	function run(caller: string, target: string) {
		const dir = mkdtempSync(path.join(os.tmpdir(), "harness-fresh-"));
		try {
			const preload = path.join(dir, FRESH_STYLES_FILE);
			writeFileSync(preload, FRESH_STYLES_SCRIPT);
			const callerFile = path.join(dir, caller);
			mkdirSync(path.dirname(callerFile), { recursive: true });
			writeFileSync(callerFile, sameTwice);
			const targetFile = path.join(dir, target);
			writeFileSync(targetFile, "a{}");
			const result = spawnSync("node", ["--require", preload, callerFile, targetFile], { encoding: "utf8" });
			assert.equal(result.status, 0, result.stderr);
			return result.stdout.trim();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}


	it("gives Tailwind's plugin a different time on each read of a stylesheet, within the same millisecond", () => {
		assert.equal(run("node_modules/@tailwindcss/postcss/dist/index.js", "globals.css"), "false true");
	});


	it("leaves Tailwind's reads of other files alone", () => {
		assert.equal(run("node_modules/@tailwindcss/postcss/dist/index.js", "page.tsx"), "true true");
	});


	it("leaves everyone else's reads of a stylesheet alone", () => {
		assert.equal(run("node_modules/other/index.js", "globals.css"), "true true");
	});


});






describe("the bridge still speaks the page's language", () => {


	// The chat page and the bridge only meet through these message names
	// (ARCHITECTURE.md §3). Renaming one side alone fails silently.
	for (const name of ["HARNESS_BRIDGE_READY", "HARNESS_SEO_MODE", "PLAIN_TEXT_CONTENT", "HARNESS_PAGE_REQUEST", "HARNESS_SECTIONS_MODE", "HARNESS_SECTIONS_STATE", "HARNESS_SECTION_BUILDING", "HARNESS_SECTION_SHOW", "HARNESS_PAGE_CHANGED", "HARNESS_ACTIVITY", "HARNESS_COLOR_PREVIEW", "HARNESS_COLOR_CHECK", "HARNESS_COLOR_COLORS", "HARNESS_TOOL_RUN", "HARNESS_TOOL_RESULT", "HARNESS_TOOL_SHOW", "HARNESS_TOOL_SELECT", "HARNESS_TOOL_REPLAY", "HARNESS_TOOL_GONE"]) {
		it(`knows ${name}`, () => assert.ok(BRIDGE_SCRIPT.includes(name), `${name} is missing from the bridge script`));
	}


	// The watchdog: the bridge says the preview is on screen, at the address
	// the proxy listens for it on, and the proxy ends the main command whose
	// process id file it is given.
	it("the bridge tells the proxy the preview is on screen", () => {
		assert.ok(BRIDGE_SCRIPT.includes("\"/__harness/beat\""));
		assert.ok(PROXY_SCRIPT.includes("\"/__harness/beat\""));
		assert.ok(PROXY_SCRIPT.includes("HARNESS_WATCHDOG_PID_FILE"));
		assert.ok(PROXY_SCRIPT.includes("HARNESS_WATCHDOG_LIMIT_MS"));
	});


	// The Accessibility Audit's checker is asked for by this name (the
	// bridge) and served under it (the proxy).
	it("asks for the audit's checker where the proxy serves it", () => {
		assert.ok(BRIDGE_SCRIPT.includes("/__harness/axe.js"));
		assert.ok(PROXY_SCRIPT.includes("\"axe.js\""));
	});


});
