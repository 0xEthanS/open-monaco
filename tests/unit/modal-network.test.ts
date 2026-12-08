// @/tests/unit/modal-network.test.ts
//
// The credentials added to a Modal sandbox's requests on the way out
// (services/dev-environment/providers/modal/network.ts), and the GitHub App
// token they rest on (services/ci-cd/lib/github-app.ts): the parts that can
// be checked without Modal or GitHub. The real thing is tried by
// scripts/modal-trial/network-trial.ts.
//
//   pnpm test:unit

import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";

import { appJwt, normalizePrivateKey } from "@/services/ci-cd/lib/github-app";
import {
	ANTHROPIC_DOMAIN,
	ANTHROPIC_SECRET_KEY,
	GITHUB_DOMAIN,
	GITHUB_SECRET_KEY,
	githubBasic,
	modalHeaderRules,
	modalSecretNames,
	needsNewGithubToken,
} from "@/services/dev-environment/providers/modal/network";






const MINUTE = 60 * 1000;
const NOW = 1_800_000_000_000;






describe("the credentials a Modal sandbox's requests are given", () => {


	const rules = modalHeaderRules("dev-my-site");


	it("are two: GitHub and the model API, each from a secret of its own", () => {
		assert.deepEqual(rules.map((rule) => rule.domain), [GITHUB_DOMAIN, ANTHROPIC_DOMAIN]);
		assert.notEqual(rules[0].secret, rules[1].secret);
	});


	it("name the secret's key in the header, never a value", () => {
		assert.deepEqual(rules[0].headers, { Authorization: `Basic $${GITHUB_SECRET_KEY}` });
		assert.deepEqual(rules[1].headers, { "x-api-key": `$${ANTHROPIC_SECRET_KEY}` });
	});


	it("keep each site's GitHub secret apart, and share the model key", () => {
		const one = modalSecretNames("dev-site-one");
		const two = modalSecretNames("dev-site-two");
		assert.notEqual(one.github, two.github);
		assert.equal(one.anthropic, two.anthropic);
		assert.equal(one.github, "harness-github-dev-site-one");
	});


	it("can be kept apart from the real ones by a prefix (the trial's)", () => {
		assert.deepEqual(modalSecretNames("dev-x", "harness-trial"), { anthropic: "harness-trial-anthropic", github: "harness-trial-github-dev-x" });
		assert.equal(modalHeaderRules("dev-x", "harness-trial")[0].secret, "harness-trial-github-dev-x");
	});


	it("send a token the way git does: Basic, user x-access-token", () => {
		assert.equal(Buffer.from(githubBasic("abc123"), "base64").toString("utf8"), "x-access-token:abc123");
	});


});






describe("when a site's GitHub token is replaced", () => {


	it("when there is none yet", () => {
		assert.equal(needsNewGithubToken(undefined, { write: false }, NOW), true);
	});


	it("when a Publish needs one that can write, and when it is over", () => {
		const read = { expiresAt: NOW + 50 * MINUTE, write: false };
		const write = { expiresAt: NOW + 50 * MINUTE, write: true };
		assert.equal(needsNewGithubToken(read, { write: true }, NOW), true);
		assert.equal(needsNewGithubToken(write, { write: false }, NOW), true);
	});


	it("when it has less than a quarter of an hour left", () => {
		assert.equal(needsNewGithubToken({ expiresAt: NOW + 14 * MINUTE, write: false }, { write: false }, NOW), true);
		assert.equal(needsNewGithubToken({ expiresAt: NOW - MINUTE, write: false }, { write: false }, NOW), true);
	});


	it("and otherwise not: an open does not make a token every time", () => {
		assert.equal(needsNewGithubToken({ expiresAt: NOW + 16 * MINUTE, write: false }, { write: false }, NOW), false);
		assert.equal(needsNewGithubToken({ expiresAt: NOW + 59 * MINUTE, write: true }, { write: true }, NOW), false);
	});


});






describe("the GitHub App's proof of who it is", () => {


	const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();


	const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));


	it("is a JWT GitHub can check with the App's public key", () => {
		const [header, payload, signature] = appJwt("123456", pem, NOW).split(".");
		assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" });
		assert.equal(createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, signature, "base64url"), true);
	});


	it("names the App, is dated a minute back and lasts nine minutes (GitHub allows ten)", () => {
		const payload = decode(appJwt("123456", pem, NOW).split(".")[1]);
		const seconds = Math.floor(NOW / 1000);
		assert.deepEqual(payload, { iat: seconds - 60, exp: seconds + 540, iss: "123456" });
	});


	it("reads the key however it was put in the environment", () => {
		const escaped = pem.replace(/\n/g, "\\n");
		const encoded = Buffer.from(pem).toString("base64");
		assert.equal(normalizePrivateKey(escaped).trim(), pem.trim());
		assert.equal(normalizePrivateKey(encoded).trim(), pem.trim());
		assert.equal(normalizePrivateKey(`"${escaped}"`).trim(), pem.trim());
		// Each of them signs.
		for (const form of [pem, escaped, encoded]) {
			assert.equal(appJwt("1", form, NOW).split(".").length, 3);
		}
	});


});
