// @/tests/unit/run-lock-owner.test.ts
//
// Who holds the run lock (services/harness/run-lock-owner.ts): what
// getRunStatus reports for each owner the flows write, and which owners are
// agent runs (the only ones steps/run-lock.ts may reclaim by asking the
// agent). Every owner name the flows pass to acquireRunLock is read from the
// source, so a new one that is not named in run-lock-owner.ts fails here
// instead of being taken for an agent run.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { isAgentLockOwner, runLockActivity } from "../../services/harness/run-lock-owner";






test("each named owner is reported as itself, and is not an agent run", () => {
	for (const owner of ["publish", "discard", "history", "version", "edit", "stop"] as const) {
		assert.equal(runLockActivity(owner), owner);
		assert.equal(isAgentLockOwner(owner), false, owner);
	}
});


test("loading or going back to a version is a version, not an agent change", () => {
	assert.equal(runLockActivity("version"), "version");
	assert.notEqual(runLockActivity("version"), "change");
});


test("a blog write is a blog, and a chat id is an agent change", () => {
	assert.equal(runLockActivity("blog:post-1"), "blog");
	assert.equal(isAgentLockOwner("blog:post-1"), false);
	for (const chat of ["3f0c6a1e-2b7d-4c55-9a0e-1d2b3c4d5e6f", "files-trial-chat", "versions", "Publish"]) {
		assert.equal(runLockActivity(chat), "change", chat);
		assert.equal(isAgentLockOwner(chat), true, chat);
	}
});


test("every fixed owner a flow takes the lock as is named (none falls through to an agent run)", () => {
	const root = path.resolve("services/harness");
	const files: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir)) {
			const full = path.join(dir, entry);
			if (statSync(full).isDirectory()) {
				walk(full);
			} else if (full.endsWith(".ts")) {
				files.push(full);
			}
		}
	};
	walk(root);
	const owners = new Set<string>();
	for (const file of files) {
		for (const match of readFileSync(file, "utf8").matchAll(/acquireRunLock\(\s*sandbox\s*,\s*"([^"]+)"\s*\)/g)) {
			owners.add(match[1]);
		}
	}
	assert.ok(owners.has("version") && owners.has("publish"), `found: ${[...owners].join(", ")}`);
	for (const owner of owners) {
		assert.notEqual(runLockActivity(owner), "change", `the flows take the lock as "${owner}", which run-lock-owner.ts does not name`);
	}
});
