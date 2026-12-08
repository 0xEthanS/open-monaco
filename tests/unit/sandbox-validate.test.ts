// @/tests/unit/sandbox-validate.test.ts
//
// The check a new site's files go through before it is deployed
// (services/ci-cd/lib/sandbox-validate.ts): the parts that can be checked
// without a sandbox. Where a file is put, which pnpm it is installed with,
// and the script that writes the files out (run here against a temporary
// folder, the way the sandbox runs it). The check itself is run for real by
// scripts/modal-trial/validate-trial.ts.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { DEFAULT_PNPM, pnpmFor, sitePathFor, UNPACK_SCRIPT, VALIDATE_DIR } from "@/services/ci-cd/lib/sandbox-validate";






describe("where a new site's file is put", () => {


	it("is under the site's folder, at the path it was given", () => {
		assert.equal(sitePathFor("package.json"), `${VALIDATE_DIR}/package.json`);
		assert.equal(sitePathFor("app/components/Card.tsx"), `${VALIDATE_DIR}/app/components/Card.tsx`);
		assert.equal(sitePathFor("./app/page.tsx"), `${VALIDATE_DIR}/app/page.tsx`);
		assert.equal(sitePathFor(".gitignore"), `${VALIDATE_DIR}/.gitignore`);
		assert.equal(sitePathFor("app/[...slug]/page.tsx"), `${VALIDATE_DIR}/app/[...slug]/page.tsx`);
	});


	it("is nowhere when the path would land outside it", () => {
		assert.equal(sitePathFor("../outside.txt"), null);
		assert.equal(sitePathFor("app/../../etc/passwd"), null);
		assert.equal(sitePathFor("/etc/passwd"), null);
		assert.equal(sitePathFor("app\\..\\..\\secret"), null);
	});


	it("is nowhere for a path that is not a file's", () => {
		assert.equal(sitePathFor(""), null);
		assert.equal(sitePathFor("app//page.tsx"), null);
		assert.equal(sitePathFor("app/"), null);
		assert.equal(sitePathFor("app/./page.tsx"), null);
		assert.equal(sitePathFor("a\0b"), null);
		assert.equal(sitePathFor("x".repeat(401)), null);
		assert.equal(sitePathFor(undefined as unknown as string), null);
	});


});






describe("which pnpm a new site is installed with", () => {


	const manifest = (extra: object) => [{ path: "package.json", content: JSON.stringify({ name: "site", ...extra }) }];


	it("is the pinned one when the site names none (the template does not)", () => {
		assert.deepEqual(pnpmFor(manifest({})), ["corepack", `pnpm@${DEFAULT_PNPM}`]);
		assert.deepEqual(pnpmFor([]), ["corepack", `pnpm@${DEFAULT_PNPM}`]);
	});


	it("is the site's own when its package.json names a pnpm", () => {
		assert.deepEqual(pnpmFor(manifest({ packageManager: "pnpm@10.4.1" })), ["pnpm"]);
		assert.deepEqual(pnpmFor([{ path: "./package.json", content: JSON.stringify({ packageManager: "pnpm@9.0.0+sha512.abc" }) }]), ["pnpm"]);
	});


	it("is the pinned one for another package manager or a package.json that cannot be read", () => {
		assert.deepEqual(pnpmFor(manifest({ packageManager: "yarn@4.1.0" })), ["corepack", `pnpm@${DEFAULT_PNPM}`]);
		assert.deepEqual(pnpmFor(manifest({ packageManager: "pnpm" })), ["corepack", `pnpm@${DEFAULT_PNPM}`]);
		assert.deepEqual(pnpmFor([{ path: "package.json", content: "{ not json" }]), ["corepack", `pnpm@${DEFAULT_PNPM}`]);
	});


	it("is a full version, so the check means the same from one month to the next", () => {
		assert.match(DEFAULT_PNPM, /^\d+\.\d+\.\d+$/);
	});


});






describe("the script that writes the files out in the sandbox", () => {


	it("has nothing a String.raw template cannot hold", () => {
		assert.equal(UNPACK_SCRIPT.includes("`"), false);
		assert.equal(UNPACK_SCRIPT.includes("${"), false);
	});


	it("writes every file of the bundle, making the folders, when run the way the sandbox runs it", () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "harness-validate-"));
		try {
			const bundle = {
				[path.join(dir, "site/package.json")]: "{\"name\":\"site\"}",
				[path.join(dir, "site/app/deep/nested/page.tsx")]: "export default function Page() { return null; }\n",
				[path.join(dir, "site/notes.txt")]: "line one\nline two with `backticks` and ${dollars}\n",
			};
			const bundleFile = path.join(dir, "files.json");
			writeFileSync(bundleFile, JSON.stringify(bundle));

			// node -e <script> <bundle>: the bundle's path is the last argument.
			const result = spawnSync("node", ["-e", UNPACK_SCRIPT, bundleFile], { encoding: "utf8" });

			assert.equal(result.status, 0, result.stderr);
			assert.match(result.stdout, /wrote 3 files/);
			for (const [file, content] of Object.entries(bundle)) {
				assert.equal(readFileSync(file, "utf8"), content);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});


	it("fails, and says so, when there is no bundle", () => {
		const result = spawnSync("node", ["-e", UNPACK_SCRIPT, "/nonexistent/files.json"], { encoding: "utf8" });
		assert.notEqual(result.status, 0);
	});


});
