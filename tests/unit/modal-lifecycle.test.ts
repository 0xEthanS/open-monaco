// @/tests/unit/modal-lifecycle.test.ts
//
// The decisions the Modal provider makes when finding or starting a site's
// sandbox goes wrong (services/dev-environment/providers/modal/lifecycle.ts).
// Each is the difference between bringing a site's unpublished work back
// and starting it from nothing, so the rule is: start fresh only when there
// is definitely nothing to restore, and fail on everything else.
//
// The error messages are the ones Modal really answered with
// (scripts/modal-trial/provider-trial.ts). No Modal, no network.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { exitSnapshotVerdict, isEnding, isMissing, openPlan, startCandidates } from "@/services/dev-environment/providers/modal/lifecycle";
import { startNoteMessage } from "@/services/renderer/start-note";






// Stand-ins for the SDK's error classes.
class NotFoundError extends Error {}
class AlreadyExistsError extends Error {}
class InvalidError extends Error {}
class SnapshotCreationError extends Error {}
class TimeoutError extends Error {}
class ClientError extends Error {}

const classes = { NotFoundError, AlreadyExistsError, InvalidError, SnapshotCreationError };


const SHUTTING_DOWN = new ClientError("/modal.task_command_router.TaskCommandRouter/TaskExecStart FAILED_PRECONDITION: Modal Sandbox is shutting down.");
const SHUT_DOWN = new ClientError("/modal.task_command_router.TaskCommandRouter/TaskExecStart NOT_FOUND: Modal Sandbox with container ID ta-01 not found. This means this Sandbox has already shut down. (Error code: EU3V68LI)");
const IMAGE_DELETED = new ClientError("/modal.client.ModalClient/SandboxCreateV2 NOT_FOUND: image im-01 not found");
const NETWORK = new Error("fetch failed: ECONNRESET");






describe("a sandbox that is on its way out", () => {


	it("is recognised while it is still shutting down, and once it has gone", () => {
		assert.equal(isEnding(SHUTTING_DOWN), true);
		assert.equal(isEnding(SHUT_DOWN), true);
	});


	it("is not confused with a failure that says nothing about the sandbox", () => {
		assert.equal(isEnding(NETWORK), false);
		assert.equal(isEnding(new Error("UNAVAILABLE: connection dropped")), false);
		assert.equal(isEnding(new TimeoutError("deadline exceeded")), false);
	});


});






describe("there is no such thing", () => {


	it("is the SDK's own class, or a client error that starts with the status", () => {
		assert.equal(isMissing(new NotFoundError("no sandbox of that name"), NotFoundError), true);
		assert.equal(isMissing(IMAGE_DELETED, NotFoundError), true);
	});


	it("is nothing else", () => {
		assert.equal(isMissing(NETWORK, NotFoundError), false);
		assert.equal(isMissing(SHUTTING_DOWN, NotFoundError), false);
		assert.equal(isMissing(new Error("the file was not found"), NotFoundError), false);
	});


});






describe("asking an ended sandbox for the files it saved", () => {


	it("starts fresh only when there is definitely nothing to restore", () => {
		// Made without the exit-snapshot option.
		assert.equal(exitSnapshotVerdict(new InvalidError("exit snapshots were not enabled"), classes), "none");
		// The save itself failed: the files are gone.
		assert.equal(exitSnapshotVerdict(new SnapshotCreationError("snapshot failed"), classes), "none");
		assert.equal(exitSnapshotVerdict(new NotFoundError("no such sandbox"), classes), "none");
	});


	it("fails on anything else, so unpublished work is never dropped by accident", () => {
		// Still being saved when the wait ran out: it may be there in a moment.
		assert.equal(exitSnapshotVerdict(new TimeoutError("snapshot still pending"), classes), "error");
		assert.equal(exitSnapshotVerdict(NETWORK, classes), "error");
		assert.equal(exitSnapshotVerdict(SHUTTING_DOWN, classes), "error");
		assert.equal(exitSnapshotVerdict("something odd", classes), "error");
	});


});






describe("making the sandbox failed", () => {


	it("looks again when the name is taken (another open, or the last one still ending)", () => {
		assert.equal(openPlan(new AlreadyExistsError("name in use"), classes, true), "retry");
		assert.equal(openPlan(new AlreadyExistsError("name in use"), classes, false), "retry");
	});


	it("starts from the base image when the saved files have been deleted", () => {
		assert.equal(openPlan(IMAGE_DELETED, classes, true), "fresh");
		assert.equal(openPlan(new NotFoundError("image not found"), classes, true), "fresh");
	});


	it("does not when it was already starting from the base image: that is a real error", () => {
		assert.equal(openPlan(IMAGE_DELETED, classes, false), "fail");
	});


	it("fails on anything else", () => {
		assert.equal(openPlan(NETWORK, classes, true), "fail");
		assert.equal(openPlan(new Error("RESOURCE_EXHAUSTED: no capacity"), classes, true), "fail");
		assert.equal(openPlan(SHUTTING_DOWN, classes, true), "fail");
	});


});






describe("what a new sandbox is started from", () => {


	it("is the last sandbox's own files first, then the recorded copy, and says so if both fail", () => {
		assert.deepEqual(
			startCandidates({ hadSandbox: true, exitSnapshot: true, hasCheckpoint: true, expectFresh: false }),
			["restored", "checkpoint", "lost"]
		);
	});


	it("falls back on the recorded copy when the last sandbox saved nothing", () => {
		assert.deepEqual(
			startCandidates({ hadSandbox: true, exitSnapshot: false, hasCheckpoint: true, expectFresh: false }),
			["checkpoint", "lost"]
		);
	});


	it("uses the recorded copy even when the sandbox service no longer knows the site", () => {
		assert.deepEqual(
			startCandidates({ hadSandbox: false, exitSnapshot: false, hasCheckpoint: true, expectFresh: false }),
			["checkpoint", "lost"]
		);
	});


	it("reports lost work when a site had a sandbox and nothing of it is left", () => {
		assert.deepEqual(
			startCandidates({ hadSandbox: true, exitSnapshot: false, hasCheckpoint: false, expectFresh: false }),
			["lost"]
		);
	});


	it("does not report lost work on a site's first open, or after a Rebuild", () => {
		assert.deepEqual(
			startCandidates({ hadSandbox: false, exitSnapshot: false, hasCheckpoint: false, expectFresh: false }),
			["fresh"]
		);
		assert.deepEqual(
			startCandidates({ hadSandbox: true, exitSnapshot: false, hasCheckpoint: false, expectFresh: true }),
			["fresh"]
		);
	});


	it("always ends with the base image, exactly once", () => {
		for (const hadSandbox of [true, false]) {
			for (const exitSnapshot of [true, false]) {
				for (const hasCheckpoint of [true, false]) {
					for (const expectFresh of [true, false]) {
						const list = startCandidates({ hadSandbox, exitSnapshot, hasCheckpoint, expectFresh });
						const base = list.filter((source) => source === "fresh" || source === "lost");
						assert.equal(base.length, 1);
						assert.equal(list.at(-1), base[0]);
					}
				}
			}
		}
	});


});






describe("what the owner is told when a site did not come back as it was left", () => {


	it("says nothing when it did", () => {
		assert.equal(startNoteMessage(undefined), null);
		assert.equal(startNoteMessage(null), null);
	});


	it("says unpublished changes are gone when it started from the published site", () => {
		assert.match(startNoteMessage({ kind: "lost", savedAt: null }) ?? "", /not been published are gone/);
	});


	it("names when the earlier copy was saved", () => {
		const message = startNoteMessage({ kind: "checkpoint", savedAt: "2026-11-20T12:00:00.000Z" }, "en-GB") ?? "";
		assert.match(message, /earlier saved copy from 20 Nov 2026/);
		assert.match(message, /may be missing/);
	});


	it("still speaks when the copy's time is unknown or unreadable", () => {
		assert.match(startNoteMessage({ kind: "checkpoint", savedAt: null }) ?? "", /earlier saved copy\. /);
		assert.match(startNoteMessage({ kind: "checkpoint", savedAt: "not a date" }) ?? "", /earlier saved copy\. /);
	});


});
