// @/tests/unit/docker-proxy.test.ts
//
// The plain-Docker provider's model-key proxy (services/harness/providers/
// docker/proxy.ts) and the agent image (image.ts).
//
// The proxy's decision exists twice: `handle` in TypeScript, and `decide` in
// the script that runs in the proxy container (PROXY_SCRIPT, a String.raw
// string that can't import anything). Every case below runs against BOTH:
// the script's pure part is cut out between its markers and evaluated in a
// node:vm context (the CONNECT allow-list cases too). Then end-to-end tests
// start the real script with `node`: a streamed request through to a fake
// upstream; CONNECT tunnels to a fake TCP server standing in for an allowed
// host (PROXY_TEST_TUNNEL); and the forwarded ports to a fake agent.
// Nothing here runs Docker.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import vm from "node:vm";
import { APP_DIR, HOME_DIR, TOOL_SERVER_PATH_PREFIX, TOOLS_DIR } from "../../services/harness/config";
import { AGENT_DOCKERFILE, AGENT_IMAGE_TAG, AGENT_USER, CLAUDE_CODE_DEFAULT_VERSION, agentImageTag } from "../../services/harness/providers/docker/image";
import {
	ADMIN_CLIENT_SCRIPT,
	ADMIN_GITHUB_PATH,
	ADMIN_SECRET_HEADER,
	adminAllowed,
	adminClientScript,
	agentEnv,
	ANTHROPIC_ALLOWED_PATHS,
	EGRESS_ALLOWED_HOSTS,
	GITHUB_MAX_BODY_BYTES,
	githubResponse,
	githubStateView,
	type GithubState,
	handle,
	isLoopback,
	newAdminSecret,
	newSandboxToken,
	parseGithubState,
	PROXY_ADMIN_SECRET_ENV,
	PROXY_AGENT_ENV,
	PROXY_FORWARD_PORTS_ENV,
	PROXY_HOST_PORT_ENV,
	PROXY_KEY_ENV,
	PROXY_PORT,
	PROXY_SCRIPT,
	PROXY_TEST_GITHUB_ENV,
	PROXY_TEST_PORT_ENV,
	PROXY_TEST_TUNNEL_ENV,
	PROXY_TEST_UPSTREAM_ENV,
	PROXY_TOKEN_ENV,
	proxyEnvNames,
	PURE_BEGIN,
	PURE_END,
	responseHeaders,
	type ProxyDecision,
	type ProxyRequest,
	type ProxySettings,
} from "../../services/harness/providers/docker/proxy";






////////////////////////////////////////////////////////////////////////////
// Both implementations
////////////////////////////////////////////////////////////////////////////


const KEY = "sk-ant-api03-REAL-KEY-FOR-TESTS-ONLY";
const TOKEN = newSandboxToken();
const SETTINGS = { key: KEY, token: TOKEN };


// The script's pure part, evaluated on its own.
function scriptPure() {
	const begin = PROXY_SCRIPT.indexOf(PURE_BEGIN);
	const end = PROXY_SCRIPT.indexOf(PURE_END);
	assert.ok(begin !== -1 && end > begin, "the script has its pure-part markers");
	const pure = PROXY_SCRIPT.slice(begin, end);
	// Pure: no way to reach the process, files or the network.
	for (const word of ["process", "require", "import", "Buffer", "fetch", "globalThis"]) {
		assert.ok(!pure.includes(word), `the pure part mentions ${word}`);
	}
	return vm.runInNewContext(`${pure}\n;({ decide: decide, responseHeaders: responseHeaders, isLoopback: isLoopback, adminAllowed: adminAllowed, parseGithubState: parseGithubState, githubStateView: githubStateView, githubResponse: githubResponse });`) as {
		decide: (request: ProxyRequest, settings: ProxySettings) => ProxyDecision;
		responseHeaders: (headers: Record<string, unknown>) => Record<string, unknown>;
		isLoopback: typeof isLoopback;
		adminAllowed: typeof adminAllowed;
		parseGithubState: typeof parseGithubState;
		githubStateView: typeof githubStateView;
		githubResponse: typeof githubResponse;
	};
}

const SCRIPT = scriptPure();


// Runs one request through both and checks they agree (as JSON: the vm's
// objects come from another realm).
function both(request: ProxyRequest, settings: ProxySettings = SETTINGS): ProxyDecision {
	const fromTs = handle(request, settings);
	const fromScript = JSON.parse(JSON.stringify(SCRIPT.decide(request, settings)));
	assert.deepEqual(fromScript, JSON.parse(JSON.stringify(fromTs)), `script and handle disagree on ${request.method} ${request.url}`);
	return fromTs;
}

function req(method: string, url: string, headers: ProxyRequest["headers"] = {}): ProxyRequest {
	return { method, url, headers };
}

const withToken = { "x-api-key": TOKEN };

function status(decision: ProxyDecision): number {
	return decision.action === "respond" ? decision.status : 0;
}






////////////////////////////////////////////////////////////////////////////
// The decision
////////////////////////////////////////////////////////////////////////////


test("the allow table: only POST to the model endpoints, any query string", () => {
	const allowed = [
		"/v1/messages",
		"/v1/messages?beta=true",
		"/v1/messages/count_tokens",
		"/v1/messages/count_tokens?beta=true",
	];
	for (const url of allowed) {
		const decision = both(req("POST", url, { ...withToken, "anthropic-version": "2023-06-01" }));
		assert.equal(decision.action, "forward", url);
		assert.ok(decision.action === "forward" && decision.upstream === "anthropic" && decision.path === url);
	}
	assert.deepEqual(ANTHROPIC_ALLOWED_PATHS, ["/v1/messages", "/v1/messages/count_tokens"]);
});


test("other Anthropic paths and methods: 403 naming the path", () => {
	const blocked: [string, string][] = [
		["GET", "/v1/messages"],
		["POST", "/v1/models"],
		["GET", "/v1/models?limit=1000"],
		["POST", "/v1/messages/batches"],
		["POST", "/v1/complete"],
		["POST", "/v1/files"],
		["POST", "/v1/messages/"],
		["POST", "/V1/MESSAGES"],
		["POST", "/v1/messages/../models"],
		["DELETE", "/v1/messages"],
		["POST", "/"],
		["POST", "/host"],
	];
	for (const [method, url] of blocked) {
		const decision = both(req(method, url, withToken));
		assert.equal(status(decision), 403, `${method} ${url}`);
		assert.ok(decision.action === "respond" && decision.body.includes(url.split("?")[0]), `the message names ${url}`);
	}
});


test("a missing or wrong token: 401, before anything else is looked at", () => {
	const cases: ProxyRequest["headers"][] = [
		{},
		{ "x-api-key": "" },
		{ "x-api-key": `${TOKEN}x` },
		{ "x-api-key": TOKEN.slice(0, -1) },
		{ "x-api-key": KEY },
		{ authorization: `Basic ${TOKEN}` },
		{ authorization: `Bearer ${TOKEN} extra` },
		{ "x-api-key": [TOKEN, TOKEN] },
	];
	for (const headers of cases) {
		assert.equal(status(both(req("POST", "/v1/messages", headers))), 401, JSON.stringify(Object.keys(headers)));
		assert.equal(status(both(req("GET", "/host/api/compile", headers))), 401);
	}
	// An empty token in the settings never matches, even an empty header.
	assert.equal(status(both(req("POST", "/v1/messages", { "x-api-key": "" }), { key: KEY, token: "" })), 401);
});


test("the token is accepted as x-api-key or Authorization: Bearer, any header case", () => {
	for (const headers of [{ "x-api-key": TOKEN }, { "X-Api-Key": TOKEN }, { authorization: `Bearer ${TOKEN}` }, { Authorization: `bearer ${TOKEN}` }]) {
		assert.equal(both(req("POST", "/v1/messages", headers)).action, "forward");
	}
});


test("on the way to Anthropic: the real key in, the caller's credentials and hop-by-hop headers out", () => {
	const decision = both(req("POST", "/v1/messages?beta=true", {
		"x-api-key": TOKEN,
		authorization: "Bearer something-else",
		cookie: "a=b",
		host: "harness-proxy:8080",
		connection: "keep-alive, x-custom",
		"keep-alive": "timeout=5",
		"transfer-encoding": "chunked",
		"proxy-authorization": "Basic xyz",
		upgrade: "h2c",
		"x-custom": "1",
		"x-other": "1",
		"accept-encoding": "gzip",
		"anthropic-version": "2023-06-01",
		"anthropic-beta": "a,b",
		"anthropic-something-new": "1",
		"content-type": "application/json",
		"content-length": "12",
		accept: "text/event-stream",
		"user-agent": "claude-cli/2",
	}));
	assert.ok(decision.action === "forward");
	assert.deepEqual(decision.headers, {
		"anthropic-version": "2023-06-01",
		"anthropic-beta": "a,b",
		"anthropic-something-new": "1",
		"content-type": "application/json",
		"content-length": "12",
		accept: "text/event-stream",
		"user-agent": "claude-cli/2",
		"x-api-key": KEY,
	});
	assert.ok(!JSON.stringify(decision).includes(TOKEN));

	// Sent as a Bearer token: same result, the token gone.
	const bearer = both(req("POST", "/v1/messages", { authorization: `Bearer ${TOKEN}` }));
	assert.ok(bearer.action === "forward");
	assert.deepEqual(bearer.headers, { "x-api-key": KEY });
});


test("the host app: token removed, no key added, GET and POST only, the tool server's own Authorization passed on", () => {
	const decision = both(req("POST", "/host/api/projects/tools/site/mcp?x=1", {
		"x-api-key": TOKEN,
		authorization: "Bearer project-tool-token",
		cookie: "session=1",
		host: "proxy",
		connection: "close",
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": "2026-07-28",
		"mcp-session-id": "s-1",
		"x-harness-run": "7",
	}));
	assert.ok(decision.action === "forward");
	assert.equal(decision.upstream, "host");
	assert.equal(decision.path, "/api/projects/tools/site/mcp?x=1");
	assert.deepEqual(decision.headers, {
		authorization: "Bearer project-tool-token",
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": "2026-07-28",
		"mcp-session-id": "s-1",
		"x-harness-run": "7",
	});
	assert.ok(!JSON.stringify(decision).includes(TOKEN));
	assert.ok(!JSON.stringify(decision).includes(KEY));

	// The sandbox token sent as Bearer: accepted, and dropped on the way.
	const bearer = both(req("POST", "/host/api/projects/tools/site/mcp", { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }));
	assert.ok(bearer.action === "forward");
	assert.deepEqual(bearer.headers, { "content-type": "application/json" });
	// An Authorization the Connection header names is hop-by-hop: dropped.
	const named = both(req("POST", "/host/api/projects/tools/site/mcp", { ...withToken, authorization: "Bearer x", connection: "authorization" }));
	assert.ok(named.action === "forward" && !("authorization" in named.headers));

	assert.equal(both(req("GET", "/host/api/projects/tools/site/mcp", withToken)).action, "forward");
	for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"]) {
		assert.equal(status(both(req(method, "/host/api/projects/tools/site/mcp", withToken))), 405, method);
	}
});


test("the host app: only under the tool server prefix; the rest of the app is not reachable", () => {
	assert.equal(TOOL_SERVER_PATH_PREFIX, "/api/projects/tools/");
	for (const url of [
		"/host/",
		"/host/api/projects/run",
		"/host/api/projects/discard",
		"/host/api/projects/tools",
		"/host/api/projects/toolsX/a",
		"/host/API/projects/tools/a",
		"/host/api%2Fprojects/tools/a",
		"/host/dashboard",
		"/host/api/compile",
	]) {
		for (const method of ["GET", "POST"]) {
			const decision = both(req(method, url, withToken));
			assert.equal(status(decision), 403, `${method} ${url}`);
			assert.ok(decision.action === "respond" && decision.body.includes("/host/api/projects/tools/"), "the message names the one prefix");
		}
	}
	// The token is still checked first: 401, so nothing about the prefix is told without it.
	assert.equal(status(both(req("POST", "/host/api/projects/run", {}))), 401);
	// .. inside the prefix is still a 400.
	assert.equal(status(both(req("POST", "/host/api/projects/tools/../run", withToken))), 400);
	assert.equal(status(both(req("POST", "/host/api/projects/tools/%2e%2e/run", withToken))), 400);
});


test("path tricks are refused", () => {
	const refused: [string, string, number][] = [
		["POST", "/host/../v1/messages", 400],
		["GET", "/host/a/../../etc/passwd", 400],
		["GET", "/host/%2e%2e/v1/messages", 400],
		["GET", "/host/%2E%2E%2Fsecret", 400],
		["GET", "/host//evil.example/x", 400],
		["GET", "/host/%2Fevil.example", 400],
		["GET", "/host/a%5c..%5cb", 400],
		["GET", "/host/a%0d%0aX-Injected:1", 400],
		["GET", "/host/%zz", 400],
		["POST", "//evil.example/v1/messages", 400],
		["POST", "http://api.anthropic.com/v1/messages", 400],
		["GET", "https://evil.example/", 400],
		// A CONNECT with the token as x-api-key (not Proxy-Authorization): 407.
		["CONNECT", "api.anthropic.com:443", 407],
		["CONNECT", "/v1/messages", 407],
	];
	for (const [method, url, expected] of refused) {
		assert.equal(status(both(req(method, url, withToken))), expected, `${method} ${url}`);
	}
});


// ==== CONNECT: outbound HTTPS to the allow-list ====
const basic = (user: string, secret: string) => `Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
const proxyAuth = { "proxy-authorization": basic("sandbox", TOKEN) };


test("the egress allow-list: exact lower-case names, no Anthropic, no wildcard, no IP", () => {
	// No GitHub host: git goes through the GitHub route, never a tunnel.
	assert.deepEqual([...EGRESS_ALLOWED_HOSTS], [
		"registry.npmjs.org",
		"registry.yarnpkg.com",
	]);
	for (const host of EGRESS_ALLOWED_HOSTS) {
		assert.match(host, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, host);
		assert.ok(!/anthropic|claude|opencode|models\.dev|fonts|github/.test(host), host);
	}
});


test("CONNECT to an allowed host on 443 with the token: a tunnel, Basic or Bearer, any header case", () => {
	for (const host of EGRESS_ALLOWED_HOSTS) {
		assert.deepEqual(both(req("CONNECT", `${host}:443`, proxyAuth)), { action: "tunnel", host, port: 443 });
	}
	for (const headers of [{ "Proxy-Authorization": basic("sandbox", TOKEN) }, { "proxy-authorization": `Bearer ${TOKEN}` }, { "proxy-authorization": `bearer ${TOKEN}` }, { "proxy-authorization": basic("sandbox", TOKEN).replace("Basic", "basic") }]) {
		assert.equal(both(req("CONNECT", "registry.npmjs.org:443", headers)).action, "tunnel", JSON.stringify(Object.keys(headers)));
	}
});


test("CONNECT without the right token: 407 with Proxy-Authenticate (RFC 9110 section 15.5.8), whatever the host", () => {
	const wrong: ProxyRequest["headers"][] = [
		{},
		{ "x-api-key": TOKEN },
		{ authorization: `Bearer ${TOKEN}` },
		{ "proxy-authorization": "" },
		{ "proxy-authorization": basic("sandbox", `${TOKEN}x`) },
		{ "proxy-authorization": basic("sandbox", TOKEN.slice(0, -1)) },
		{ "proxy-authorization": basic("other", TOKEN) },
		{ "proxy-authorization": basic("sandbox", KEY) },
		{ "proxy-authorization": basic("", TOKEN) },
		{ "proxy-authorization": `Basic ${TOKEN}` },
		{ "proxy-authorization": `Bearer ${TOKEN} extra` },
		{ "proxy-authorization": [basic("sandbox", TOKEN), basic("sandbox", TOKEN)] },
	];
	for (const headers of wrong) {
		for (const target of ["github.com:443", "evil.example:443", "api.anthropic.com:443"]) {
			const decision = both(req("CONNECT", target, headers));
			assert.equal(status(decision), 407, `${target} ${JSON.stringify(headers)}`);
			assert.ok(decision.action === "respond" && decision.headers?.["proxy-authenticate"] === 'Basic realm="harness-sandbox"');
			assert.ok(decision.action === "respond" && !decision.body.includes(TOKEN));
		}
	}
	// An empty token in the settings never matches, even "sandbox:".
	assert.equal(status(both(req("CONNECT", "github.com:443", { "proxy-authorization": basic("sandbox", "") }), { key: KEY, token: "" })), 407);
	assert.equal(status(both(req("CONNECT", "github.com:443", { "proxy-authorization": "Bearer " }), { key: KEY, token: "" })), 407);
});


test("CONNECT with the token to anything off the list: 403 naming the host", () => {
	const refused: [string, RegExp][] = [
		["evil.example:443", /evil\.example is not on its allow-list/],
		["github.com:443", /no tunnel to github\.com\. git reaches the site's own repository through the proxy's GitHub route \(http:\/\/<proxy>:8080\/github\/<org>\/<repo>\.git/],
		["codeload.github.com:443", /no tunnel to codeload\.github\.com\..*GitHub route/],
		["objects.githubusercontent.com:443", /not on its allow-list/],
		["release-assets.githubusercontent.com:443", /not on its allow-list/],
		["api.anthropic.com:443", /no tunnel to api\.anthropic\.com/],
		["raw.githubusercontent.com:443", /raw\.githubusercontent\.com is not on its allow-list/],
		["api.github.com:443", /api\.github\.com is not on its allow-list/],
		["fonts.googleapis.com:443", /not on its allow-list/],
		["models.dev:443", /not on its allow-list/],
		["sub.github.com:443", /sub\.github\.com is not on its allow-list/],
		["github.com.evil.example:443", /not on its allow-list/],
		["github.com:80", /port 80 is refused/],
		["github.com:22", /port 22 is refused/],
		["github.com:4430", /port 4430 is refused/],
		["registry.npmjs.org:8443", /port 8443 is refused/],
		["140.82.112.3:443", /IP address/],
		["127.0.0.1:443", /IP address/],
		["127.0.0.1:8080", /IP address/],
		["[::1]:443", /CONNECT \[::1\]:443 is not <host>:443/],
		["[2606:50c0::1]:443", /is not <host>:443/],
		["GitHub.com:443", /CONNECT GitHub\.com:443 is not <host>:443 with a lower-case host name/],
		["GITHUB.COM:443", /lower-case/],
		["API.ANTHROPIC.COM:443", /lower-case/],
		["github.com.:443", /github\.com\. is not on its allow-list/],
		["api.anthropic.com.:443", /not on its allow-list/],
		["github.com:443@evil.example", /is not <host>:443/],
		["sandbox:x@github.com:443", /is not <host>:443/],
		["github.com", /is not <host>:443/],
		["github.com:", /is not <host>:443/],
		["github.com:443/", /is not <host>:443/],
		["github.com :443", /is not <host>:443/],
		["*.github.com:443", /is not <host>:443/],
		["", /is not <host>:443/],
		["/v1/messages", /is not <host>:443/],
		["http://github.com:443", /is not <host>:443/],
	];
	for (const [target, message] of refused) {
		const decision = both(req("CONNECT", target, proxyAuth));
		assert.equal(status(decision), 403, target);
		assert.ok(decision.action === "respond" && message.test(decision.body), `${target}: ${decision.action === "respond" ? decision.body : ""}`);
	}
});


test("the token on CONNECT is not a key: a CONNECT never forwards, and the key is in no CONNECT decision", () => {
	for (const target of ["github.com:443", "api.anthropic.com:443", "evil.example:443"]) {
		for (const headers of [proxyAuth, {}]) {
			const text = JSON.stringify(both(req("CONNECT", target, headers)));
			assert.ok(!text.includes(KEY));
			assert.ok(!text.includes(TOKEN));
			assert.ok(!text.includes('"forward"'));
		}
	}
});


test("GET /healthz needs no token and says only ok", () => {
	assert.deepEqual(both(req("GET", "/healthz")), { action: "respond", status: 200, body: "ok" });
	assert.equal(status(both(req("POST", "/healthz"))), 405);
});


test("response headers: hop-by-hop and cookies dropped, the rest passed back", () => {
	const upstream = {
		"content-type": "text/event-stream",
		"request-id": "req_1",
		"anthropic-ratelimit-unified-status": "allowed",
		"x-should-retry": "false",
		"retry-after": "3",
		connection: "keep-alive, x-hop",
		"x-hop": "1",
		"transfer-encoding": "chunked",
		"keep-alive": "timeout=5",
		"set-cookie": ["a=b", "c=d"],
	};
	const expected = {
		"content-type": "text/event-stream",
		"request-id": "req_1",
		"anthropic-ratelimit-unified-status": "allowed",
		"x-should-retry": "false",
		"retry-after": "3",
	};
	assert.deepEqual(responseHeaders(upstream), expected);
	assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.responseHeaders(upstream))), expected);
});






// ==== The GitHub route ====
const GH_TOKEN = "ghs_FAKEinstallationTOKENforTests";
const GH_BASIC = Buffer.from(`x-access-token:${GH_TOKEN}`).toString("base64");
const NOW = Date.parse("2026-12-11T12:00:00Z");
const STATE: GithubState = { repo: "Test-Org/My-Site", basic: GH_BASIC, allowPush: false, expiresAt: NOW + 60 * 60 * 1000 };
const gh = (github: Partial<GithubState> | null = {}, now = NOW): ProxySettings => ({ key: KEY, token: TOKEN, github: github === null ? null : { ...STATE, ...github }, now });
const gitAuth = { authorization: basic("sandbox", TOKEN) };
const UPLOAD_REFS = "/github/Test-Org/My-Site.git/info/refs?service=git-upload-pack";
const UPLOAD = "/github/Test-Org/My-Site.git/git-upload-pack";
const RECEIVE_REFS = "/github/Test-Org/My-Site.git/info/refs?service=git-receive-pack";
const RECEIVE = "/github/Test-Org/My-Site.git/git-receive-pack";


function bodyOf(decision: ProxyDecision): string {
	return decision.action === "respond" ? decision.body : "";
}


test("GitHub route: the smart-HTTP endpoints of the one repository go to github.com, the credential added", () => {
	const allowed: [string, string, string][] = [
		["GET", UPLOAD_REFS, "/Test-Org/My-Site.git/info/refs?service=git-upload-pack"],
		["POST", UPLOAD, "/Test-Org/My-Site.git/git-upload-pack"],
		// Case variants of the name, and of ".git": the outbound name is the one the app gave.
		["POST", "/github/test-org/my-site.git/git-upload-pack", "/Test-Org/My-Site.git/git-upload-pack"],
		["GET", "/github/TEST-ORG/MY-SITE.GIT/info/refs?service=git-upload-pack", "/Test-Org/My-Site.git/info/refs?service=git-upload-pack"],
		["POST", "/github/Test-Org/My-Site.Git/git-upload-pack", "/Test-Org/My-Site.git/git-upload-pack"],
	];
	for (const [method, url, path] of allowed) {
		const decision = both(req(method, url, gitAuth), gh());
		assert.ok(decision.action === "forward", `${method} ${url}: ${bodyOf(decision)}`);
		assert.equal(decision.upstream, "github");
		assert.equal(decision.path, path);
		assert.equal(decision.headers.authorization, `Basic ${GH_BASIC}`);
	}
	// The token in the model path's forms works too.
	for (const headers of [{ "x-api-key": TOKEN }, { authorization: `Bearer ${TOKEN}` }, { Authorization: basic("sandbox", TOKEN).replace("Basic", "basic") }]) {
		assert.equal(both(req("POST", UPLOAD, headers), gh()).action, "forward", JSON.stringify(Object.keys(headers)));
	}
});


test("GitHub route: only git's headers go on; the caller's credentials never do", () => {
	const decision = both(req("POST", UPLOAD, {
		...gitAuth,
		"x-api-key": TOKEN,
		cookie: "a=b",
		host: "dev-site-proxy:8080",
		connection: "keep-alive",
		"transfer-encoding": "chunked",
		"proxy-authorization": "Basic xyz",
		"accept-encoding": "gzip",
		expect: "100-continue",
		"x-other": "1",
		"git-protocol": "version=2",
		"content-type": "application/x-git-upload-pack-request",
		accept: "application/x-git-upload-pack-result",
		"content-encoding": "gzip",
		"content-length": "1234",
		"user-agent": "git/2.47.0",
	}), gh());
	assert.ok(decision.action === "forward");
	assert.deepEqual(decision.headers, {
		"git-protocol": "version=2",
		"content-type": "application/x-git-upload-pack-request",
		accept: "application/x-git-upload-pack-result",
		"content-encoding": "gzip",
		"content-length": "1234",
		"user-agent": "git/2.47.0",
		authorization: `Basic ${GH_BASIC}`,
	});
	assert.ok(!JSON.stringify(decision).includes(TOKEN));
	assert.ok(!JSON.stringify(decision).includes(KEY));
});


test("GitHub route: push only while allowed, and only with a credential", () => {
	for (const [method, url] of [["GET", RECEIVE_REFS], ["POST", RECEIVE]]) {
		const off = both(req(method, url, gitAuth), gh());
		assert.equal(status(off), 403, url);
		assert.match(bodyOf(off), /push not allowed; the site's repository can only be pushed to during a Publish/);
		assert.ok(bodyOf(off).includes(url.split("?")[0]), "the message names the path");

		const on = both(req(method, url, gitAuth), gh({ allowPush: true }));
		assert.ok(on.action === "forward" && on.headers.authorization === `Basic ${GH_BASIC}`, url);

		// No credential in the app: read anonymously, never push.
		const anonymous = both(req(method, url, gitAuth), gh({ basic: "", allowPush: true }));
		assert.equal(status(anonymous), 403);
		assert.match(bodyOf(anonymous), /push refused; no GitHub credential is set in the app \(GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, or GITHUB_TOKEN_FOR_SANDBOXES\)/);
	}
	// Anonymous read of the one repository: forwarded with no authorization at all.
	for (const [method, url] of [["GET", UPLOAD_REFS], ["POST", UPLOAD]]) {
		const read = both(req(method, url, gitAuth), gh({ basic: "" }));
		assert.ok(read.action === "forward", url);
		assert.equal(read.headers.authorization, undefined);
	}
});


test("GitHub route: wrong repository, another organisation, nothing loaded, expired: 403 naming the path and the reason", () => {
	const cases: [string, ProxySettings, RegExp][] = [
		["/github/Test-Org/other-site.git/git-upload-pack", gh(), /wrong repository; only Test-Org\/My-Site is reachable/],
		["/github/Test-Org/My-Site-2.git/git-upload-pack", gh(), /wrong repository/],
		["/github/Test-Org/My.git/git-upload-pack", gh(), /wrong repository/],
		["/github/evil-org/My-Site.git/git-upload-pack", gh(), /wrong repository/],
		["/github/Test-Org-x/My-Site.git/git-upload-pack", gh(), /wrong repository/],
		[UPLOAD, gh(null), /no GitHub credential is loaded in the proxy yet/],
		[UPLOAD, { key: KEY, token: TOKEN }, /no GitHub credential is loaded in the proxy yet/],
		[UPLOAD, gh({}, STATE.expiresAt as number), /the GitHub credential expired/],
		[UPLOAD, gh({}, (STATE.expiresAt as number) + 1), /expired/],
	];
	for (const [url, settings, message] of cases) {
		const decision = both(req("POST", url, gitAuth), settings);
		assert.equal(status(decision), 403, url);
		assert.match(bodyOf(decision), message, url);
		assert.ok(bodyOf(decision).includes(url), `the message names ${url}`);
		assert.ok(!bodyOf(decision).includes(GH_BASIC));
	}
	// One millisecond before the end it still passes; a credential with no end never expires.
	assert.equal(both(req("POST", UPLOAD, gitAuth), gh({}, (STATE.expiresAt as number) - 1)).action, "forward");
	assert.equal(both(req("POST", UPLOAD, gitAuth), gh({ expiresAt: null }, NOW * 10)).action, "forward");
});


test("GitHub route: no API, no archive, no LFS, no other git path, no tricks", () => {
	const refused: [string, string][] = [
		["GET", "/github/repos/Test-Org/My-Site"],
		["GET", "/github/repos/Test-Org/My-Site/contents/README.md"],
		["POST", "/github/user/repos"],
		["GET", "/github/Test-Org/My-Site/archive/refs/heads/main.zip"],
		["GET", "/github/Test-Org/My-Site/releases/download/v1/x.tgz"],
		["POST", "/github/Test-Org/My-Site.git/info/lfs/objects/batch"],
		["GET", "/github/Test-Org/My-Site.git/info/lfs/locks"],
		["GET", "/github/Test-Org/My-Site.git/HEAD"],
		["GET", "/github/Test-Org/My-Site.git/objects/info/packs"],
		["GET", "/github/Test-Org/My-Site/info/refs?service=git-upload-pack"],
		["GET", "/github/Test-Org/My-Site.gitx/info/refs?service=git-upload-pack"],
		["GET", "/github/Test-Org/My-Site.got/info/refs?service=git-upload-pack"],
		["GET", "/github/Test-Org/My-Site.git/info/refs"],
		["GET", "/github/Test-Org/My-Site.git/info/refs?service=git-upload-archive"],
		["GET", "/github/Test-Org/My-Site.git/info/refs?service=git-upload-pack&x=1"],
		["GET", "/github/Test-Org/My-Site.git/INFO/REFS?service=git-upload-pack"],
		["POST", "/github/Test-Org/My-Site.git/info/refs?service=git-upload-pack"],
		["GET", "/github/Test-Org/My-Site.git/git-upload-pack"],
		["POST", "/github/Test-Org/My-Site.git/git-upload-pack?x=1"],
		["PUT", "/github/Test-Org/My-Site.git/git-receive-pack"],
		["DELETE", "/github/Test-Org/My-Site.git/git-upload-pack"],
		["GET", "/github/Test-Org/My-Site.git/../other.git/info/refs?service=git-upload-pack"],
		["POST", "/github/Test-Org/../Test-Org/My-Site.git/git-upload-pack"],
		["POST", "/github/../github/Test-Org/My-Site.git/git-upload-pack"],
		["POST", "/github//Test-Org/My-Site.git/git-upload-pack"],
		["POST", "/github/Test-Org//My-Site.git/git-upload-pack"],
		["POST", "/github/Test-Org%2fMy-Site.git/git-upload-pack"],
		["POST", "/github/Test-Org%2FMy-Site.git/git-upload-pack"],
		["POST", "/github/Test-Org/My-Site%2egit/git-upload-pack"],
		["POST", "/github/Test-Org/My-Site.git%2fgit-upload-pack"],
		["POST", "/github/Test-Org/My-Site.git/git-upload-pack%00"],
		["POST", "/github/Test-Org\\My-Site.git/git-upload-pack"],
		["POST", "/github/Test-Org/My-Site.git/git-upload-pack/"],
		["POST", "/github/"],
		["GET", "/github/Test-Org/My-Site.git"],
	];
	for (const [method, url] of refused) {
		const decision = both(req(method, url, gitAuth), gh({ allowPush: true }));
		assert.equal(status(decision), 403, `${method} ${url}: ${bodyOf(decision)}`);
		assert.match(bodyOf(decision), /is not a git endpoint it forwards/, url);
		assert.ok(bodyOf(decision).includes(url.split("?")[0]), `the message names ${url}`);
	}
});


test("GitHub route: a missing or wrong sandbox token is a 401 with a Basic challenge, before anything else", () => {
	const wrong: ProxyRequest["headers"][] = [
		{},
		{ authorization: basic("sandbox", "sbxtok_wrong") },
		{ authorization: basic("sandbox", `${TOKEN}x`) },
		{ authorization: basic("other", TOKEN) },
		{ authorization: basic("sandbox", KEY) },
		{ authorization: basic("x-access-token", GH_TOKEN) },
		{ authorization: `Basic ${TOKEN}` },
		{ authorization: `Basic ${GH_BASIC}` },
		{ "x-api-key": "wrong" },
		{ "proxy-authorization": basic("sandbox", TOKEN) },
	];
	for (const headers of wrong) {
		for (const url of [UPLOAD, RECEIVE, "/github/repos/x", "/github/Test-Org/other.git/git-upload-pack"]) {
			for (const settings of [gh({ allowPush: true }), gh(null)]) {
				const decision = both(req("POST", url, headers), settings);
				assert.equal(status(decision), 401, `${url} ${JSON.stringify(headers)}`);
				assert.ok(decision.action === "respond" && decision.headers?.["www-authenticate"] === 'Basic realm="harness-sandbox"');
				assert.ok(!bodyOf(decision).includes(TOKEN) && !bodyOf(decision).includes(GH_BASIC));
			}
		}
	}
	// An empty token in the settings never matches.
	assert.equal(status(both(req("POST", UPLOAD, { authorization: basic("sandbox", "") }), { ...gh(), token: "" })), 401);
});


test("admin: loopback only, as a pure check on the remote address", () => {
	for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
		assert.equal(isLoopback(address), true, address);
		assert.equal(SCRIPT.isLoopback(address), true, address);
	}
	// The agent's address on the internal network, the bridge's, any other.
	for (const address of ["172.18.0.3", "172.17.0.1", "10.0.0.2", "192.168.65.1", "::ffff:172.18.0.3", "127.0.0.2", "127.1", "0.0.0.0", "::", "fe80::1", "localhost", "", undefined]) {
		assert.equal(isLoopback(address), false, String(address));
		assert.equal(SCRIPT.isLoopback(address), false, String(address));
	}
	const secret = newAdminSecret();
	const withSecret = { [ADMIN_SECRET_HEADER]: secret };
	const cases: [string | undefined, ProxyRequest["headers"], string, boolean][] = [
		["127.0.0.1", withSecret, secret, true],
		["::1", { "X-Harness-Admin-Secret": secret }, secret, true],
		["127.0.0.1", {}, secret, false],
		["127.0.0.1", { [ADMIN_SECRET_HEADER]: `${secret}x` }, secret, false],
		["127.0.0.1", { [ADMIN_SECRET_HEADER]: TOKEN }, secret, false],
		["127.0.0.1", { "x-api-key": secret }, secret, false],
		["127.0.0.1", { [ADMIN_SECRET_HEADER]: "" }, "", false],
		["172.18.0.3", withSecret, secret, false],
		["::ffff:172.18.0.3", withSecret, secret, false],
		[undefined, withSecret, secret, false],
	];
	for (const [address, headers, expected, allowed] of cases) {
		assert.equal(adminAllowed(address, headers, expected), allowed, `${address} ${JSON.stringify(Object.keys(headers))}`);
		assert.equal(SCRIPT.adminAllowed(address, headers, expected), allowed);
	}
});


test("admin: the state body is checked, and errors never repeat the credential", () => {
	const good = { repo: "Test-Org/My-Site", basic: GH_BASIC, allowPush: false, expiresAt: "2026-12-11T13:00:00.000Z" };
	const parsed = parseGithubState(JSON.stringify(good));
	assert.deepEqual(parsed, { ok: true, state: { repo: "Test-Org/My-Site", basic: GH_BASIC, allowPush: false, expiresAt: Date.parse(good.expiresAt) } });
	assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.parseGithubState(JSON.stringify(good)))), JSON.parse(JSON.stringify(parsed)));
	assert.deepEqual(parseGithubState(JSON.stringify({ ...good, basic: "", expiresAt: null })), { ok: true, state: { repo: "Test-Org/My-Site", basic: "", allowPush: false, expiresAt: null } });

	const bad: unknown[] = [
		"not json",
		JSON.stringify([good]),
		JSON.stringify(null),
		JSON.stringify({ ...good, repo: "My-Site" }),
		JSON.stringify({ ...good, repo: "a/b/c" }),
		JSON.stringify({ ...good, repo: "../x" }),
		JSON.stringify({ ...good, repo: "a/.." }),
		JSON.stringify({ ...good, repo: "a b/c" }),
		JSON.stringify({ ...good, basic: `${GH_BASIC}!` }),
		JSON.stringify({ ...good, basic: `Basic ${GH_BASIC}` }),
		JSON.stringify({ ...good, basic: 7 }),
		JSON.stringify({ ...good, allowPush: "true" }),
		JSON.stringify({ ...good, expiresAt: "soon" }),
		JSON.stringify({ ...good, expiresAt: 12345 }),
	];
	for (const text of bad) {
		const result = parseGithubState(text as string);
		assert.equal(result.ok, false, text as string);
		assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.parseGithubState(text as string))), JSON.parse(JSON.stringify(result)));
		assert.ok(!result.ok && !result.error.includes(GH_BASIC));
	}

	// The view: never the credential.
	for (const view of [githubStateView(STATE), SCRIPT.githubStateView(STATE)]) {
		assert.deepEqual(JSON.parse(JSON.stringify(view)), { repo: "Test-Org/My-Site", allowPush: false, expiresAt: new Date(STATE.expiresAt as number).toISOString(), loaded: true });
		assert.ok(!JSON.stringify(view).includes(GH_BASIC));
	}
	assert.deepEqual(githubStateView(null), { repo: null, allowPush: false, expiresAt: null, loaded: false });
	assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.githubStateView(null))), { repo: null, allowPush: false, expiresAt: null, loaded: false });
});


test("GitHub's replies: challenges, cookies and redirects never reach git; a refused credential is a plain 502", () => {
	const cases: [number, Record<string, string | string[]>, GithubState | null, unknown][] = [
		[200, { "content-type": "application/x-git-upload-pack-result", "set-cookie": ["a=b"], "www-authenticate": "Basic", location: "https://github.com/x", connection: "close", "x-github-request-id": "1" }, STATE,
			{ action: "pass", status: 200, headers: { "content-type": "application/x-git-upload-pack-result", "x-github-request-id": "1" } }],
		[404, { "content-type": "text/plain" }, STATE, { action: "pass", status: 404, headers: { "content-type": "text/plain" } }],
	];
	for (const [code, headers, state, expected] of cases) {
		assert.deepEqual(githubResponse(code, headers, state), expected);
		assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.githubResponse(code, headers, state))), expected);
	}
	for (const code of [301, 302, 307, 308]) {
		const verdict = githubResponse(code, { location: "https://github.com/Test-Org/Renamed.git/info/refs" }, STATE);
		assert.equal(verdict.action, "respond");
		assert.ok(verdict.action === "respond" && verdict.status === 502 && /follows no redirects/.test(verdict.body) && !verdict.body.includes("Renamed"));
		assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.githubResponse(code, {}, STATE))), JSON.parse(JSON.stringify(githubResponse(code, {}, STATE))));
	}
	for (const code of [401, 403]) {
		const withCredential = githubResponse(code, { "www-authenticate": 'Basic realm="GitHub"' }, STATE);
		assert.ok(withCredential.action === "respond" && withCredential.status === 502);
		assert.match(withCredential.action === "respond" ? withCredential.body : "", new RegExp(`GitHub refused the app's GitHub credential for Test-Org/My-Site \\(HTTP ${code}\\)`));
		const anonymous = githubResponse(code, {}, { ...STATE, basic: "" });
		assert.match(anonymous.action === "respond" ? anonymous.body : "", /GitHub refused anonymous access to Test-Org\/My-Site .*no GitHub credential is set in the app \(GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY/);
		for (const state of [STATE, { ...STATE, basic: "" }]) {
			assert.deepEqual(JSON.parse(JSON.stringify(SCRIPT.githubResponse(code, {}, state))), JSON.parse(JSON.stringify(githubResponse(code, {}, state))));
		}
	}
});






////////////////////////////////////////////////////////////////////////////
// The token and the agent's environment
////////////////////////////////////////////////////////////////////////////


test("newSandboxToken: long, unique, URL-safe, never key-shaped", () => {
	const seen = new Set<string>();
	for (let i = 0; i < 500; i++) {
		const token = newSandboxToken();
		assert.match(token, /^sbxtok_[A-Za-z0-9_-]{43}$/);
		assert.doesNotMatch(token, /sk-ant-/);
		seen.add(token);
	}
	assert.equal(seen.size, 500);
});


test("agentEnv: the proxy as base URL, the token as key, no real key, nonessential traffic off", () => {
	const env = agentEnv("site-a-proxy", TOKEN);
	assert.equal(env.ANTHROPIC_BASE_URL, `http://site-a-proxy:${PROXY_PORT}`);
	assert.equal(env.ANTHROPIC_API_KEY, TOKEN);
	assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
	assert.equal(env.DISABLE_AUTOUPDATER, "1");
	assert.equal(env.DISABLE_TELEMETRY, "1");
	assert.equal(env.DISABLE_ERROR_REPORTING, "1");
	for (const [name, value] of Object.entries(env)) {
		assert.doesNotMatch(value, /sk-ant-/, name);
	}
	assert.ok(!("ANTHROPIC_AUTH_TOKEN" in env));

	// Outbound HTTPS through the proxy, the token as the password; never
	// through it for the proxy itself or this container; no plain-HTTP proxy.
	const httpsProxy = `http://sandbox:${TOKEN}@site-a-proxy:${PROXY_PORT}`;
	assert.equal(env.HTTPS_PROXY, httpsProxy);
	assert.equal(env.https_proxy, httpsProxy);
	assert.equal(env.npm_config_https_proxy, httpsProxy);
	assert.equal(env.YARN_HTTPS_PROXY, httpsProxy);
	assert.equal(new URL(env.HTTPS_PROXY).password, TOKEN, "the token needs no escaping in the URL");
	for (const name of ["NO_PROXY", "no_proxy", "npm_config_noproxy"]) {
		assert.deepEqual(env[name].split(","), ["site-a-proxy", "localhost", "127.0.0.1"], name);
	}
	assert.equal(env.NODE_USE_ENV_PROXY, "1");
	for (const name of Object.keys(env)) {
		assert.ok(!/^(http_proxy|all_proxy|npm_config_proxy|yarn_http_proxy)$/i.test(name), `${name} must not be set`);
	}
	// The token is the only secret, in exactly the places above.
	const withToken = Object.keys(env).filter((name) => env[name].includes(TOKEN)).sort();
	assert.deepEqual(withToken, ["ANTHROPIC_API_KEY", "GIT_CONFIG_KEY_0", "HTTPS_PROXY", "YARN_HTTPS_PROXY", "https_proxy", "npm_config_https_proxy"].sort());

	// git: every https://github.com/ URL goes to the proxy's GitHub route,
	// over plain HTTP on the internal network, the token as the password.
	assert.equal(env.GIT_CONFIG_COUNT, "1");
	assert.equal(env.GIT_CONFIG_KEY_0, `url.http://sandbox:${TOKEN}@site-a-proxy:${PROXY_PORT}/github/.insteadOf`);
	assert.equal(env.GIT_CONFIG_VALUE_0, "https://github.com/");
	assert.equal(env.GIT_TERMINAL_PROMPT, "0");
	const base = new URL(env.GIT_CONFIG_KEY_0.slice("url.".length, -".insteadOf".length));
	assert.equal(base.protocol, "http:");
	assert.equal(base.password, TOKEN);
	assert.equal(base.hostname, "site-a-proxy", "the proxy, which NO_PROXY names");
	// Nothing GitHub-token-shaped, and no GitHub variable at all.
	for (const [name, value] of Object.entries(env)) {
		assert.doesNotMatch(value, /gh[pousr]_|github_pat_/, name);
		assert.doesNotMatch(name, /^GITHUB_|^GH_/, name);
	}

	assert.throws(() => agentEnv("site-a-proxy", KEY), /not a sandbox token/);
	assert.throws(() => agentEnv("site-a-proxy", "sbxtok_short"), /not a sandbox token/);
	assert.throws(() => agentEnv("evil.example/x", TOKEN), /Not a container name/);
	assert.throws(() => agentEnv("a b", TOKEN), /Not a container name/);
});


test("proxyEnvNames: names only", () => {
	assert.deepEqual(proxyEnvNames(), [PROXY_KEY_ENV, PROXY_TOKEN_ENV, PROXY_ADMIN_SECRET_ENV, PROXY_HOST_PORT_ENV, PROXY_AGENT_ENV, PROXY_FORWARD_PORTS_ENV]);
	assert.deepEqual(proxyEnvNames(), ["UPSTREAM_ANTHROPIC_KEY", "SANDBOX_TOKEN", "PROXY_ADMIN_SECRET", "HOST_APP_PORT", "AGENT_CONTAINER", "FORWARD_PORTS"]);
	const secret = newAdminSecret();
	assert.match(secret, /^sbxadm_[A-Za-z0-9_-]{43}$/);
	assert.notEqual(secret, newAdminSecret());
});






////////////////////////////////////////////////////////////////////////////
// The real script
////////////////////////////////////////////////////////////////////////////


const scratch = mkdtempSync(path.join(os.tmpdir(), "docker-proxy-test-"));
const scriptFile = path.join(scratch, "proxy.mjs");
writeFileSync(scriptFile, PROXY_SCRIPT);
after(() => rmSync(scratch, { recursive: true, force: true }));


test("the script parses (node --check) and has no backticks or dollar-brace", () => {
	const check = spawnSync(process.execPath, ["--check", scriptFile], { encoding: "utf8" });
	assert.equal(check.status, 0, check.stderr);
	assert.ok(!PROXY_SCRIPT.includes("`"));
	assert.ok(!PROXY_SCRIPT.includes("${"));
});


test("the admin client script parses (node --check) and has no backticks or dollar-brace", () => {
	const file = path.join(scratch, "admin-client.cjs");
	writeFileSync(file, ADMIN_CLIENT_SCRIPT);
	const check = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
	assert.equal(check.status, 0, check.stderr);
	assert.ok(!ADMIN_CLIENT_SCRIPT.includes("`"));
	assert.ok(!ADMIN_CLIENT_SCRIPT.includes("${"));
	assert.ok(ADMIN_CLIENT_SCRIPT.includes(`"port":${PROXY_PORT}`));
});


// Only what the script needs; nothing from this process's own environment.
function scriptEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
	return { PATH: process.env.PATH ?? "", ...extra } as unknown as NodeJS.ProcessEnv;
}


test("the script refuses to start without a key or a token, without printing either", () => {
	const noKey = spawnSync(process.execPath, [scriptFile], { encoding: "utf8", env: scriptEnv({ [PROXY_KEY_ENV]: "", [PROXY_TOKEN_ENV]: TOKEN, [PROXY_TEST_PORT_ENV]: "0" }), timeout: 10_000 });
	assert.equal(noKey.status, 1);
	assert.match(noKey.stderr, /UPSTREAM_ANTHROPIC_KEY is empty/);
	assert.ok(!(noKey.stdout + noKey.stderr).includes(TOKEN));

	const noToken = spawnSync(process.execPath, [scriptFile], { encoding: "utf8", env: scriptEnv({ [PROXY_KEY_ENV]: KEY, [PROXY_TEST_PORT_ENV]: "0" }), timeout: 10_000 });
	assert.equal(noToken.status, 1);
	assert.match(noToken.stderr, /SANDBOX_TOKEN is empty/);
	assert.ok(!(noToken.stdout + noToken.stderr).includes(KEY));
});


test("end to end: a streamed request through the real script to a fake upstream", async () => {


	// ==== The fake upstream ====
	// It sends one event, then waits until the client has SEEN that event
	// before sending the second. A proxy that buffered the reply would never
	// let the first through, and the test would time out.
	let clientSawFirst!: () => void;
	const firstSeen = new Promise<void>((resolve) => {
		clientSawFirst = resolve;
	});
	const seenByUpstream: { url?: string; headers?: http.IncomingHttpHeaders; body?: string }[] = [];
	const upstream = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", async () => {
			seenByUpstream.push({ url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
			response.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_test", "set-cookie": "x=y" });
			response.write("event: message_start\ndata: {}\n\n");
			await Promise.race([firstSeen, new Promise((resolve) => setTimeout(resolve, 5_000))]);
			response.end("event: message_stop\ndata: {}\n\n");
		});
	});
	await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
	const upstreamPort = (upstream.address() as AddressInfo).port;


	// ==== The script ====
	const child = spawn(process.execPath, [scriptFile], {
		env: scriptEnv({
			[PROXY_KEY_ENV]: KEY,
			[PROXY_TOKEN_ENV]: TOKEN,
			[PROXY_HOST_PORT_ENV]: "1",
			[PROXY_TEST_UPSTREAM_ENV]: `http://127.0.0.1:${upstreamPort}`,
			[PROXY_TEST_PORT_ENV]: "0",
		}),
	});
	let output = "";
	child.stdout.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	child.stderr.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));

	try {

		const proxyPort = await new Promise<number>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`the script did not start:\n${output}`)), 10_000);
			const look = () => {
				const found = /listening on 127\.0\.0\.1:(\d+)/.exec(output);
				if (found) {
					clearTimeout(timer);
					resolve(Number(found[1]));
				}
			};
			child.stdout.on("data", look);
			look();
		});


		// ==== A streamed model request, body sent in two pieces ====
		const result = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string; chunksBeforeEnd: number }>((resolve, reject) => {
			const request = http.request({
				host: "127.0.0.1",
				port: proxyPort,
				method: "POST",
				path: "/v1/messages?beta=true",
				headers: {
					"x-api-key": TOKEN,
					cookie: "session=secret",
					"anthropic-version": "2023-06-01",
					"content-type": "application/json",
					accept: "text/event-stream",
				},
			}, (response) => {
				let body = "";
				let chunks = 0;
				response.on("data", (chunk: Buffer) => {
					body += chunk.toString("utf8");
					chunks += 1;
					if (body.includes("message_start")) {
						clientSawFirst();
					}
				});
				response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body, chunksBeforeEnd: chunks }));
				response.on("error", reject);
			});
			request.on("error", reject);
			request.write('{"model":"claude-test",');
			setTimeout(() => request.end('"stream":true}'), 20);
		});

		assert.equal(result.status, 200);
		assert.ok(result.body.includes("message_start") && result.body.includes("message_stop"), result.body);
		assert.ok(result.chunksBeforeEnd >= 2, "the reply arrived in pieces, as it was sent");
		assert.equal(result.headers["request-id"], "req_test");
		assert.equal(result.headers["set-cookie"], undefined);

		assert.equal(seenByUpstream.length, 1);
		const seen = seenByUpstream[0];
		assert.equal(seen.url, "/v1/messages?beta=true");
		assert.equal(seen.body, '{"model":"claude-test","stream":true}');
		assert.equal(seen.headers?.["x-api-key"], KEY);
		assert.equal(seen.headers?.authorization, undefined);
		assert.equal(seen.headers?.cookie, undefined);
		assert.equal(seen.headers?.["anthropic-version"], "2023-06-01");
		assert.ok(!JSON.stringify(seen.headers).includes(TOKEN));


		// ==== Refusals never reach the upstream ====
		const plain = (method: string, url: string, headers: Record<string, string> = {}) =>
			new Promise<{ status: number; body: string }>((resolve, reject) => {
				const request = http.request({ host: "127.0.0.1", port: proxyPort, method, path: url, headers }, (response) => {
					let body = "";
					response.on("data", (chunk: Buffer) => {
						body += chunk.toString("utf8");
					});
					response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
				});
				request.on("error", reject);
				request.end();
			});
		assert.deepEqual(await plain("GET", "/healthz"), { status: 200, body: "ok" });
		assert.equal((await plain("POST", "/v1/messages", { "x-api-key": "wrong" })).status, 401);
		const blocked = await plain("GET", "/v1/models", { "x-api-key": TOKEN });
		assert.equal(blocked.status, 403);
		assert.match(blocked.body, /\/v1\/models/);
		assert.equal((await plain("GET", "/host/../v1/messages", { "x-api-key": TOKEN })).status, 400);
		assert.equal(seenByUpstream.length, 1);

	} finally {
		child.kill();
		await exited;
		await new Promise((resolve) => upstream.close(resolve));
	}


	// ==== The log: one line per request, never the key or the token ====
	assert.match(output, /POST \/v1\/messages 200 \d+ms/);
	assert.match(output, /GET \/v1\/models 403 \d+ms/);
	assert.ok(!output.includes(KEY), "the key is not in the script's output");
	assert.ok(!output.includes(TOKEN), "the token is not in the script's output");
	assert.ok(!output.includes("beta=true"), "query strings are not logged");


});





test("the script refuses a forwarded port that is its own port, a bad port, or no agent name", () => {
	const run = (extra: Record<string, string>) => spawnSync(process.execPath, [scriptFile], { encoding: "utf8", env: scriptEnv({ [PROXY_KEY_ENV]: KEY, [PROXY_TOKEN_ENV]: TOKEN, [PROXY_TEST_PORT_ENV]: "0", ...extra }), timeout: 10_000 });
	const own = run({ [PROXY_AGENT_ENV]: "dev-site", [PROXY_FORWARD_PORTS_ENV]: `3000,${PROXY_PORT}` });
	assert.equal(own.status, 1);
	assert.match(own.stderr, new RegExp(`FORWARD_PORTS names ${PROXY_PORT}, the proxy's own port`));
	assert.equal(run({ [PROXY_AGENT_ENV]: "dev-site", [PROXY_FORWARD_PORTS_ENV]: "3000,abc" }).status, 1);
	assert.equal(run({ [PROXY_AGENT_ENV]: "dev-site", [PROXY_FORWARD_PORTS_ENV]: "70000" }).status, 1);
	assert.equal(run({ [PROXY_AGENT_ENV]: "dev-site", [PROXY_FORWARD_PORTS_ENV]: "3000,3000" }).status, 1);
	const noAgent = run({ [PROXY_FORWARD_PORTS_ENV]: "3000" });
	assert.equal(noAgent.status, 1);
	assert.match(noAgent.stderr, /AGENT_CONTAINER is not a container name/);
	for (const result of [own, noAgent]) {
		assert.ok(!(result.stdout + result.stderr).includes(TOKEN));
		assert.ok(!(result.stdout + result.stderr).includes(KEY));
	}
});


// A TCP server on a free 127.0.0.1 port; `onSocket` handles each connection.
async function tcpServer(onSocket: (socket: net.Socket) => void) {
	const server = net.createServer({ allowHalfOpen: true }, onSocket);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { server, port: (server.address() as AddressInfo).port };
}


// A port nothing listens on (taken, then let go).
async function freePort(): Promise<number> {
	const { server, port } = await tcpServer((socket) => socket.destroy());
	await new Promise((resolve) => server.close(resolve));
	return port;
}


// Sends `first`, then reads until `until` matches what has come back.
function exchange(port: number, first: string, until: RegExp, timeoutMs = 5_000): Promise<{ socket: net.Socket; text: string }> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: "127.0.0.1", port, allowHalfOpen: true });
		let text = "";
		const timer = setTimeout(() => reject(new Error(`no answer matching ${until} (had ${JSON.stringify(text)})`)), timeoutMs);
		socket.on("data", (chunk: Buffer) => {
			text += chunk.toString("utf8");
			if (until.test(text)) {
				clearTimeout(timer);
				socket.removeAllListeners("data");
				resolve({ socket, text });
			}
		});
		socket.on("error", reject);
		socket.write(first);
	});
}


// Everything that comes until the other side ends, and whether it ended or closed.
function rest(socket: net.Socket, timeoutMs = 5_000): Promise<string> {
	return new Promise((resolve, reject) => {
		let text = "";
		const timer = setTimeout(() => reject(new Error(`the socket did not end (had ${JSON.stringify(text)})`)), timeoutMs);
		socket.on("data", (chunk: Buffer) => {
			text += chunk.toString("utf8");
		});
		socket.on("end", () => {
			clearTimeout(timer);
			resolve(text);
		});
		socket.on("close", () => {
			clearTimeout(timer);
			resolve(text);
		});
	});
}


test("end to end: CONNECT tunnels to the allow-list only, and forwarded ports pipe to the agent", async () => {


	// ==== A fake allowed host (plain TCP, TLS is end to end in real life) ====
	// It answers each line with "pong:<line>", and when the client half-closes
	// it still sends "bye" before closing its own side.
	let upstreamConnections = 0;
	const upstreamSaw: string[] = [];
	const upstream = await tcpServer((socket) => {
		upstreamConnections += 1;
		let seen = "";
		socket.on("data", (chunk: Buffer) => {
			seen += chunk.toString("utf8");
			socket.write(`pong:${chunk.toString("utf8")}`);
		});
		socket.on("end", () => {
			upstreamSaw.push(seen);
			socket.end("bye");
		});
	});


	// ==== A fake agent: echoes, and also says "bye" after the client's end ====
	const agent = await tcpServer((socket) => {
		socket.on("data", (chunk: Buffer) => socket.write(`echo:${chunk.toString("utf8")}`));
		socket.on("end", () => socket.end("bye"));
	});
	const deadPort = await freePort();


	// ==== The script ====
	const child = spawn(process.execPath, [scriptFile], {
		env: scriptEnv({
			[PROXY_KEY_ENV]: KEY,
			[PROXY_TOKEN_ENV]: TOKEN,
			[PROXY_HOST_PORT_ENV]: "1",
			[PROXY_TEST_PORT_ENV]: "0",
			[PROXY_TEST_TUNNEL_ENV]: `127.0.0.1:${upstream.port}`,
			[PROXY_AGENT_ENV]: "127.0.0.1",
			[PROXY_FORWARD_PORTS_ENV]: `${agent.port},${deadPort}`,
		}),
	});
	let output = "";
	child.stdout.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	child.stderr.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	let exitedEarly = false;
	const exited = new Promise<void>((resolve) => child.on("exit", () => {
		exitedEarly = true;
		resolve();
	}));
	const waitFor = (pattern: RegExp) => new Promise<RegExpExecArray>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`not seen: ${pattern}\n${output}`)), 10_000);
		const look = () => {
			const found = pattern.exec(output);
			if (found) {
				clearTimeout(timer);
				resolve(found);
			}
		};
		child.stdout.on("data", look);
		look();
	});


	try {

		const proxyPort = Number((await waitFor(/listening on 127\.0\.0\.1:(\d+)/))[1]);
		const agentForward = Number((await waitFor(new RegExp(`forwarding 127\\.0\\.0\\.1:(\\d+) -> 127\\.0\\.0\\.1:${agent.port}`)))[1]);
		const deadForward = Number((await waitFor(new RegExp(`forwarding 127\\.0\\.0\\.1:(\\d+) -> 127\\.0\\.0\\.1:${deadPort}`)))[1]);
		const connect = (target: string, auth: string | null) =>
			`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth === null ? "" : `Proxy-Authorization: ${auth}\r\n`}\r\n`;


		// ==== An allowed tunnel carries bytes both ways, half-close included ====
		const opened = await exchange(proxyPort, connect("registry.npmjs.org:443", basic("sandbox", TOKEN)), /\r\n\r\n/);
		assert.match(opened.text, /^HTTP\/1\.1 200 /);
		const tunnel = opened.socket;
		const reply = await new Promise<string>((resolve) => {
			tunnel.once("data", (chunk: Buffer) => resolve(chunk.toString("utf8")));
			tunnel.write("ping");
		});
		assert.equal(reply, "pong:ping");
		const afterEnd = rest(tunnel);
		tunnel.end();
		assert.equal(await afterEnd, "bye", "the upstream's reply after the client's half-close arrives");
		assert.equal(upstreamConnections, 1);
		await waitFor(/CONNECT registry\.npmjs\.org allowed up=4 down=12 \d+ms/);
		assert.deepEqual(upstreamSaw, ["ping"]);


		// ==== Denied: no upstream connection is made ====
		const denied = await exchange(proxyPort, connect("evil.example:443", basic("sandbox", TOKEN)), /\r\n\r\n[\s\S]*\n$/);
		assert.match(denied.text, /^HTTP\/1\.1 403 Forbidden\r\n/);
		assert.match(denied.text, /evil\.example is not on its allow-list/);
		denied.socket.destroy();

		const anthropic = await exchange(proxyPort, connect("api.anthropic.com:443", basic("sandbox", TOKEN)), /\r\n\r\n[\s\S]*\n$/);
		assert.match(anthropic.text, /^HTTP\/1\.1 403 /);
		anthropic.socket.destroy();

		const noToken = await exchange(proxyPort, connect("github.com:443", null), /\r\n\r\n[\s\S]*\n$/);
		assert.match(noToken.text, /^HTTP\/1\.1 407 Proxy Authentication Required\r\n/);
		assert.match(noToken.text, /\r\nproxy-authenticate: Basic realm="harness-sandbox"\r\n/i);
		noToken.socket.destroy();

		const wrongToken = await exchange(proxyPort, connect("github.com:443", basic("sandbox", "sbxtok_wrong")), /\r\n\r\n[\s\S]*\n$/);
		assert.match(wrongToken.text, /^HTTP\/1\.1 407 /);
		wrongToken.socket.destroy();

		await waitFor(/CONNECT evil\.example denied 403 up=0 down=0 \d+ms/);
		await waitFor(/CONNECT github\.com denied 407 /);
		assert.equal(upstreamConnections, 1, "no upstream connection for a refused CONNECT");


		// ==== A forwarded port pipes to the agent, both ways ====
		const forwarded = await exchange(agentForward, "hello", /echo:hello/);
		const forwardedRest = rest(forwarded.socket);
		forwarded.socket.end();
		assert.equal(await forwardedRest, "bye");


		// ==== An agent port nothing listens on: the client is closed, the proxy lives ====
		const refused = net.connect({ host: "127.0.0.1", port: deadForward });
		refused.on("error", () => undefined);
		refused.write("anyone?");
		assert.equal(await rest(refused), "");
		assert.equal(exitedEarly, false, "the proxy is still running");
		const health = await exchange(proxyPort, "GET /healthz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n", /\r\n\r\nok/);
		health.socket.destroy();
		const again = await exchange(agentForward, "again", /echo:again/);
		again.socket.destroy();

	} finally {
		child.kill();
		await exited;
		await new Promise((resolve) => upstream.server.close(resolve));
		await new Promise((resolve) => agent.server.close(resolve));
	}


	// ==== The log: host, verdict, byte counts, time; never the token or the key or the bytes ====
	assert.ok(!output.includes(TOKEN), "the token is not in the script's output");
	assert.ok(!output.includes(KEY), "the key is not in the script's output");
	assert.ok(!output.includes(basic("sandbox", TOKEN).slice(6)), "nor the token as base64");
	for (const payload of ["ping", "pong", "hello", "echo:", "anyone?"]) {
		assert.ok(!output.includes(payload), `the payload ${payload} is not logged`);
	}


});





test("end to end: the GitHub route and the admin endpoint, through the real script to a fake GitHub", async () => {


	// ==== A fake GitHub ====
	// Records each request (headers, byte count, when the first body byte
	// came); answers by path, or with `forceStatus` when set.
	type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; bytes: number; firstByteAt: number };
	const seen: Seen[] = [];
	let forceStatus = 0;
	let firstUploadByte!: () => void;
	const uploadStarted = new Promise<void>((resolve) => {
		firstUploadByte = resolve;
	});
	const github = http.createServer((request, response) => {
		const entry: Seen = { method: request.method ?? "", url: request.url ?? "", headers: request.headers, bytes: 0, firstByteAt: 0 };
		seen.push(entry);
		request.on("data", (chunk: Buffer) => {
			if (entry.bytes === 0) {
				entry.firstByteAt = Date.now();
				firstUploadByte();
			}
			entry.bytes += chunk.length;
		});
		request.on("end", () => {
			if (forceStatus) {
				response.writeHead(forceStatus, { "www-authenticate": 'Basic realm="GitHub"', "content-type": "text/plain" });
				response.end("Invalid username or token.");
				return;
			}
			response.writeHead(200, { "content-type": "application/x-git-result", "set-cookie": "_gh_sess=1", "x-github-request-id": "R1" });
			response.end(`ok:${entry.bytes}`);
		});
	});
	await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
	const githubPort = (github.address() as AddressInfo).port;


	// ==== The script ====
	const ADMIN = newAdminSecret();
	const child = spawn(process.execPath, [scriptFile], {
		env: scriptEnv({
			[PROXY_KEY_ENV]: KEY,
			[PROXY_TOKEN_ENV]: TOKEN,
			[PROXY_ADMIN_SECRET_ENV]: ADMIN,
			[PROXY_TEST_PORT_ENV]: "0",
			[PROXY_TEST_GITHUB_ENV]: `http://127.0.0.1:${githubPort}`,
		}),
	});
	let output = "";
	child.stdout.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	child.stderr.on("data", (chunk: Buffer) => {
		output += chunk.toString("utf8");
	});
	const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
	let clientOutput = "";


	try {

		const proxyPort = await new Promise<number>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`the script did not start:\n${output}`)), 10_000);
			const look = () => {
				const found = /listening on 127\.0\.0\.1:(\d+)/.exec(output);
				if (found) {
					clearTimeout(timer);
					resolve(Number(found[1]));
				}
			};
			child.stdout.on("data", look);
			look();
		});

		const call = (method: string, url: string, headers: Record<string, string> = {}, body?: string) =>
			new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
				const request = http.request({ host: "127.0.0.1", port: proxyPort, method, path: url, headers }, (response) => {
					let text = "";
					response.on("data", (chunk: Buffer) => {
						text += chunk.toString("utf8");
					});
					response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
				});
				request.on("error", reject);
				request.end(body);
			});
		const admin = (method: "GET" | "POST", body?: object, secret: string | null = ADMIN) =>
			call(method, ADMIN_GITHUB_PATH, { ...(secret === null ? {} : { [ADMIN_SECRET_HEADER]: secret }), ...(body ? { "content-type": "application/json" } : {}) }, body ? JSON.stringify(body) : undefined);
		const state = (extra: object = {}) => ({ repo: "Test-Org/My-Site", basic: GH_BASIC, allowPush: false, expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), ...extra });


		// ==== Nothing loaded yet: refused, GitHub never asked ====
		const early = await call("GET", UPLOAD_REFS, gitAuth);
		assert.equal(early.status, 403);
		assert.match(early.body, /no GitHub credential is loaded/);


		// ==== The admin endpoint: the secret is needed (the test is on loopback) ====
		assert.equal((await admin("POST", state(), null)).status, 403);
		assert.equal((await admin("POST", state(), "sbxadm_wrong")).status, 403);
		assert.equal((await admin("POST", state(), TOKEN)).status, 403, "the agent's token is not the admin secret");
		assert.equal((await admin("GET", undefined, null)).status, 403);
		assert.deepEqual(JSON.parse((await admin("GET")).body), { repo: null, allowPush: false, expiresAt: null, loaded: false });
		const badBody = await admin("POST", { ...state(), basic: "not base64!" });
		assert.equal(badBody.status, 400);
		assert.ok(!badBody.body.includes("not base64!"));
		const loaded = await admin("POST", state());
		assert.equal(loaded.status, 200);
		assert.ok(!loaded.body.includes(GH_BASIC));
		const view = JSON.parse((await admin("GET")).body);
		assert.deepEqual(Object.keys(view).sort(), ["allowPush", "expiresAt", "loaded", "repo"]);
		assert.deepEqual([view.repo, view.allowPush, view.loaded], ["Test-Org/My-Site", false, true]);
		assert.equal(seen.length, 0);


		// ==== Without the sandbox token: 401 with a Basic challenge ====
		const noToken = await call("GET", UPLOAD_REFS);
		assert.equal(noToken.status, 401);
		assert.equal(noToken.headers["www-authenticate"], 'Basic realm="harness-sandbox"');


		// ==== info/refs: the GitHub credential upstream, never the sandbox token ====
		const refs = await call("GET", "/github/test-org/my-site.git/info/refs?service=git-upload-pack", { ...gitAuth, "git-protocol": "version=2", cookie: "c=1" });
		assert.equal(refs.status, 200);
		assert.equal(refs.body, "ok:0");
		assert.equal(refs.headers["set-cookie"], undefined);
		assert.equal(refs.headers["x-github-request-id"], "R1");
		assert.equal(seen.length, 1);
		assert.equal(seen[0].url, "/Test-Org/My-Site.git/info/refs?service=git-upload-pack");
		assert.equal(seen[0].headers.authorization, `Basic ${GH_BASIC}`);
		assert.equal(seen[0].headers["git-protocol"], "version=2");
		assert.equal(seen[0].headers.cookie, undefined);
		assert.ok(!JSON.stringify(seen[0].headers).includes(TOKEN));


		// ==== A large streamed upload-pack body: ~40 MB, past the model path's 32 MB cap ====
		// The second part is only sent once GitHub has seen the first byte:
		// a proxy that held the body before sending it on would never pass.
		const MB = 1024 * 1024;
		const total = 40 * MB;
		const streamed = await new Promise<{ status: number; body: string }>((resolve, reject) => {
			const request = http.request({ host: "127.0.0.1", port: proxyPort, method: "POST", path: UPLOAD, headers: { ...gitAuth, "content-type": "application/x-git-upload-pack-request", "content-encoding": "gzip" } }, (response) => {
				let text = "";
				response.on("data", (chunk: Buffer) => {
					text += chunk.toString("utf8");
				});
				response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
			});
			request.on("error", reject);
			const piece = Buffer.alloc(MB, 7);
			request.write(piece);
			const timer = setTimeout(() => reject(new Error("GitHub saw nothing of the body before it was all sent: the proxy buffers")), 5_000);
			uploadStarted.then(async () => {
				clearTimeout(timer);
				for (let sent = MB; sent < total; sent += MB) {
					if (!request.write(piece)) {
						await new Promise((done) => request.once("drain", done));
					}
				}
				request.end();
			});
		});
		assert.equal(streamed.status, 200);
		assert.equal(streamed.body, `ok:${total}`);
		assert.ok(total > 32 * MB && total < GITHUB_MAX_BODY_BYTES);
		const upload = seen[seen.length - 1];
		assert.equal(upload.bytes, total);
		assert.equal(upload.headers["content-encoding"], "gzip");
		assert.equal(upload.headers.authorization, `Basic ${GH_BASIC}`);


		// ==== Push: refused until allowed, allowed, refused again ====
		const before = seen.length;
		const pushOff = await call("POST", RECEIVE, gitAuth, "pack");
		assert.equal(pushOff.status, 403);
		assert.match(pushOff.body, /push not allowed/);
		assert.equal((await admin("POST", state({ allowPush: true }))).status, 200);
		assert.equal((await call("GET", RECEIVE_REFS, gitAuth)).status, 200);
		const pushOn = await call("POST", RECEIVE, gitAuth, "pack");
		assert.equal(pushOn.status, 200);
		assert.equal(pushOn.body, "ok:4");
		assert.equal((await admin("POST", state({ allowPush: false }))).status, 200);
		assert.equal((await call("POST", RECEIVE, gitAuth, "pack")).status, 403);
		assert.equal(seen.length, before + 2, "GitHub saw only the allowed push");


		// ==== Another repository: refused, GitHub never asked ====
		const other = await call("POST", "/github/Test-Org/other.git/git-upload-pack", gitAuth, "x");
		assert.equal(other.status, 403);
		assert.match(other.body, /wrong repository/);
		assert.equal(seen.length, before + 2);


		// ==== GitHub refuses the credential: a plain 502, no challenge ====
		forceStatus = 401;
		const refused = await call("GET", UPLOAD_REFS, gitAuth);
		assert.equal(refused.status, 502);
		assert.match(refused.body, /GitHub refused the app's GitHub credential for Test-Org\/My-Site \(HTTP 401\)/);
		assert.equal(refused.headers["www-authenticate"], undefined);
		forceStatus = 0;


		// ==== No credential in the app: the one repository read anonymously ====
		assert.equal((await admin("POST", state({ basic: "", expiresAt: null }))).status, 200);
		assert.equal((await call("GET", UPLOAD_REFS, gitAuth)).status, 200);
		assert.equal(seen[seen.length - 1].headers.authorization, undefined);


		// ==== Expiry: refused once expiresAt has passed ====
		assert.equal((await admin("POST", state({ expiresAt: new Date(Date.now() + 300).toISOString() }))).status, 200);
		assert.equal((await call("GET", UPLOAD_REFS, gitAuth)).status, 200);
		await new Promise((resolve) => setTimeout(resolve, 400));
		const expired = await call("GET", UPLOAD_REFS, gitAuth);
		assert.equal(expired.status, 403);
		assert.match(expired.body, /the GitHub credential expired/);


		// ==== The admin client the provider runs (docker exec ... node -e ...) ====
		const client = adminClientScript(proxyPort);
		const runClient = (mode: string, stdin: string | undefined, env: Record<string, string>) => {
			const result = spawnSync(process.execPath, ["-e", client, mode], { input: stdin, encoding: "utf8", env: scriptEnv(env), timeout: 10_000 });
			clientOutput += result.stdout + result.stderr;
			return result;
		};
		const posted = runClient("post", JSON.stringify(state()), { [PROXY_ADMIN_SECRET_ENV]: ADMIN });
		assert.equal(posted.status, 0, posted.stderr);
		assert.equal(posted.stdout, "200", "only the status code");
		assert.equal((await call("GET", UPLOAD_REFS, gitAuth)).status, 200);
		const got = runClient("get", undefined, { [PROXY_ADMIN_SECRET_ENV]: ADMIN });
		assert.equal(got.status, 0);
		const [code, ...rest] = got.stdout.split("\n");
		assert.equal(code, "200");
		assert.equal(JSON.parse(rest.join("\n")).loaded, true);
		assert.ok(!got.stdout.includes(GH_BASIC));
		const wrongSecret = runClient("post", JSON.stringify(state()), { [PROXY_ADMIN_SECRET_ENV]: "sbxadm_wrong" });
		assert.equal(wrongSecret.status, 1);
		assert.equal(wrongSecret.stdout, "403");
		const noSecret = runClient("post", JSON.stringify(state()), {});
		assert.equal(noSecret.status, 2);
		assert.equal(noSecret.stdout, "no-admin-secret");

	} finally {
		child.kill();
		await exited;
		await new Promise((resolve) => github.close(resolve));
	}


	// ==== The logs: never a secret, in any form ====
	for (const [what, secret] of [["sandbox token", TOKEN], ["sandbox token as Basic", basic("sandbox", TOKEN).slice(6)], ["admin secret", ADMIN], ["GitHub credential", GH_BASIC], ["GitHub token", GH_TOKEN], ["model key", KEY]] as const) {
		assert.ok(!output.includes(secret), `the ${what} is not in the script's output`);
		assert.ok(!clientOutput.includes(secret), `the ${what} is not in the admin client's output`);
	}
	assert.match(output, /POST \/admin\/github 200 \d+ms/);
	assert.match(output, /POST \/github\/Test-Org\/My-Site\.git\/git-upload-pack 200 \d+ms/);
	assert.ok(!output.includes("service="), "query strings are not logged");


});






////////////////////////////////////////////////////////////////////////////
// The agent image
////////////////////////////////////////////////////////////////////////////


test("the agent image runs as a non-root user", () => {
	const users = AGENT_DOCKERFILE.split("\n").filter((line) => /^USER\s/.test(line)).map((line) => line.replace(/^USER\s+/, "").trim());
	assert.ok(users.length > 0, "a USER line");
	const last = users[users.length - 1];
	assert.equal(last, AGENT_USER);
	assert.notEqual(last, "root");
	assert.notEqual(last, "0");
	assert.match(AGENT_DOCKERFILE, /useradd --uid 1000 .* agent$/m);
	assert.match(AGENT_DOCKERFILE, /^CMD \["sleep", "infinity"\]$/m);
});


test("the agent image has no ENV or ARG that could carry a secret", () => {
	const names = AGENT_DOCKERFILE.split("\n")
		.filter((line) => /^(ENV|ARG)\s/.test(line))
		.map((line) => line.replace(/^(ENV|ARG)\s+/, "").split(/[=\s]/)[0]);
	assert.ok(names.length > 0);
	for (const name of names) {
		assert.doesNotMatch(name, /KEY|TOKEN|SECRET/i, name);
	}
	assert.doesNotMatch(AGENT_DOCKERFILE, /sk-ant-/);
	assert.ok(!AGENT_DOCKERFILE.includes("`") && !AGENT_DOCKERFILE.includes("${"));
});


test("the agent image does not pre-install react-grab (setup installs it through the proxy)", () => {
	assert.doesNotMatch(AGENT_DOCKERFILE, /npm install[^\n]*react-grab/);
});


test("the agent image: pinned Claude Code, the harness's folders", () => {
	assert.match(AGENT_DOCKERFILE, /^FROM node:\d+-slim$/m);
	assert.ok(AGENT_DOCKERFILE.includes(`ARG CLAUDE_CODE_VERSION=${CLAUDE_CODE_DEFAULT_VERSION}\n`));
	assert.match(AGENT_DOCKERFILE, /npm install -g .*@anthropic-ai\/claude-code@\$CLAUDE_CODE_VERSION/);
	assert.match(AGENT_DOCKERFILE, /^ENV DISABLE_AUTOUPDATER=1$/m);
	// The paths written out in the Dockerfile are still config.ts's.
	assert.ok(AGENT_DOCKERFILE.includes(APP_DIR.slice(0, APP_DIR.lastIndexOf("/"))));
	assert.ok(AGENT_DOCKERFILE.includes(TOOLS_DIR));
	assert.ok(AGENT_DOCKERFILE.includes(`ENV HOME=${HOME_DIR}\n`));
});


test("the agent image has pdftoppm (poppler-utils) for long PDFs, installed without recommends", () => {
	const install = AGENT_DOCKERFILE.split("\n").find((line) => line.includes("apt-get install"));
	assert.ok(install, "one apt-get install line");
	assert.match(install, /--no-install-recommends/);
	assert.match(install, /\bpoppler-utils\b/);
});


test("the image tag follows the Dockerfile text and the build ARGs", () => {
	assert.match(AGENT_IMAGE_TAG, /^harness-agent:[0-9a-f]{12}$/);
	assert.equal(agentImageTag(AGENT_DOCKERFILE), AGENT_IMAGE_TAG);
	assert.notEqual(agentImageTag(`${AGENT_DOCKERFILE}\n`), AGENT_IMAGE_TAG);
	assert.notEqual(agentImageTag(AGENT_DOCKERFILE.replace("node:24-slim", "node:26-slim")), AGENT_IMAGE_TAG);
	assert.notEqual(agentImageTag(AGENT_DOCKERFILE, { CLAUDE_CODE_VERSION: "2.1.999" }), AGENT_IMAGE_TAG);
	assert.equal(agentImageTag(AGENT_DOCKERFILE, { B: "2", A: "1" }), agentImageTag(AGENT_DOCKERFILE, { A: "1", B: "2" }));
});
