// @/services/harness/providers/docker/proxy.ts
//
// The model-key proxy for the plain-Docker provider: one small container per
// project that is the agent container's only way out. The Docker counterpart
// of providers/modal/network.ts and providers/docker-sandboxes/network.ts.
//
// The rule it exists for: the Anthropic model key is never readable inside
// the container the coding agent runs in. So:
//
//   - the agent container sits on a Docker network made with `--internal`
//     (no route to the internet or the host); this proxy is attached to that
//     network and to a normal one;
//   - the agent is given ANTHROPIC_BASE_URL=http://<proxy>:8080 and, as
//     ANTHROPIC_API_KEY, a random per-sandbox token (newSandboxToken) that is
//     worthless anywhere else (agentEnv);
//   - the proxy holds the real key in its own environment, checks the token,
//     drops the caller's credentials, adds the real key and forwards ONLY the
//     model endpoints to api.anthropic.com. It also forwards one path prefix
//     (HOST_PATH_PREFIX) to the app on the host, for the run's extra tool
//     servers, and there only to paths under config.ts's
//     TOOL_SERVER_PATH_PREFIX (the token as x-api-key; the caller's own
//     Authorization, the tool server's credential, is passed on);
//   - it opens HTTPS tunnels (CONNECT host:443) for the agent, with the same
//     token, to the few hosts in EGRESS_ALLOWED_HOSTS only (the npm and yarn
//     registries), so setup's installs work. TLS runs end to end inside a
//     tunnel: the proxy sees the host name and byte counts, never the
//     content, and adds nothing to it;
//   - git reaches GitHub through it too, but NOT through a tunnel: the
//     agent's git rewrites every https://github.com/ URL to plain HTTP to
//     this proxy's GITHUB_PATH_PREFIX (agentEnv, GIT_CONFIG_*), and the proxy
//     speaks HTTPS to github.com itself, adding the repository credential.
//     Only the smart-HTTP endpoints of the ONE repository it was told about
//     pass (decideGithub), push only while the app allows it (a Publish). The
//     credential reaches the proxy, never the agent, through a loopback-only
//     admin endpoint (ADMIN_GITHUB_PATH) that the provider calls with
//     `docker exec -i <proxy> node -e ADMIN_CLIENT_SCRIPT`, the credential on
//     stdin. It is held in memory only and never logged;
//   - it forwards the preview and opencode ports (PROXY_FORWARD_PORTS_ENV)
//     from its own published ports to the agent container, because Docker
//     does not publish ports of a container that is only on an internal
//     network. That path is raw TCP with no token: it carries inbound
//     traffic from this machine's loopback only (the provider publishes it
//     on 127.0.0.1), the same as a port published from the agent would.
//
// Nothing else goes out: no plain-HTTP forward proxying, no other host.
//
// The decision (which requests go where, with which headers) is `handle`
// below, plain data in and out, no process or env access, so it can be
// tested (tests/unit/docker-proxy.test.ts). The script that runs in the
// proxy container (PROXY_SCRIPT) has to be a String.raw string with no
// backticks and no dollar-brace, so it cannot import `handle`: the same
// logic is written a second time in plain JS, right next to it, between the
// PURE_BEGIN and PURE_END markers. The test cuts that part out of the script
// text, runs it in a node:vm context and checks BOTH against the same table
// of cases, so the two cannot drift. The data they share (allowed paths,
// header lists, names) is written once, in SCRIPT_CONFIG, and put into the
// script as JSON.
//
// The script uses only node:http, node:https and node:net (and the admin
// client script only the global fetch), and runs from the stock
// node:22-alpine image as `node /proxy/proxy.mjs`. Run `node --check` on it
// after editing (the test does).
//
// What this does NOT protect against (see also the provider's own header):
//
//   Spending. The agent cannot read the key, but it can send as many model
//   requests through the proxy as it likes. Give the key its own spend limit
//   (as SANDBOX_ANTHROPIC_API_KEY is on Modal), never the main key.
//
//   The host. Anyone who can run `docker inspect` on the proxy container (or
//   read the provider's process environment) can read the key. Containers
//   share the host's kernel, so a kernel or Docker escape from the agent
//   container reaches it too.
//
//   The tool servers. Whatever the host app serves under
//   TOOL_SERVER_PATH_PREFIX is reachable from the agent with GET and POST
//   (nothing else on the app is: before, every path was); it must check its
//   own caller and input.
//
//   The allowed hosts. A tunnel to a registry is opaque, so the agent can
//   send anything there that the registry accepts: read any public package,
//   and publish one with credentials it brought itself. The list keeps it to
//   those services, not to harmless requests on them. GitHub is NOT on the
//   list any more (see EGRESS_ALLOWED_HOSTS): only the one repository,
//   through the GitHub route.
//
//   The GitHub credential, while a Publish has push allowed: the agent can
//   push anything to the site's repository then (it can always read it).
//   The same as on Modal.

import { randomBytes } from "node:crypto";

import { TOOL_SERVER_PATH_PREFIX } from "../../config";






////////////////////////////////////////////////////////////////////////////
// Names the provider codes against
////////////////////////////////////////////////////////////////////////////


// The proxy container's image: stock Node, nothing added.
export const PROXY_IMAGE = "node:22-alpine";


// The port the proxy listens on inside its container (on 0.0.0.0).
export const PROXY_PORT = 8080;


// Where the provider puts PROXY_SCRIPT in the proxy container. Run as
// `node /proxy/proxy.mjs`.
export const PROXY_SCRIPT_PATH = "/proxy/proxy.mjs";


// The real key. Proxy container only.
export const PROXY_KEY_ENV = "UPSTREAM_ANTHROPIC_KEY";


// The per-sandbox token the agent presents in place of a key.
export const PROXY_TOKEN_ENV = "SANDBOX_TOKEN";


// The app's port on the host (the run's tool servers are on it).
export const PROXY_HOST_PORT_ENV = "HOST_APP_PORT";


// http://<proxy>:8080/host/<rest> -> http://host.docker.internal:<HOST_APP_PORT>/<rest>,
// for <rest> under TOOL_SERVER_PATH_PREFIX only.
export const HOST_PATH_PREFIX = "/host/";


// The variable in the agent container that holds its token (agentEnv sets
// it). The provider reads it back from there for hostApp().
export const AGENT_TOKEN_ENV = "ANTHROPIC_API_KEY";


// How a container reaches the host machine. Docker Desktop provides the name;
// on Linux the provider must add it (`--add-host=host.docker.internal:host-gateway`).
// https://docs.docker.com/desktop/features/networking/#i-want-to-connect-from-a-container-to-a-service-on-the-host
export const HOST_FROM_PROXY = "host.docker.internal";


export const ANTHROPIC_ORIGIN = "https://api.anthropic.com";


// The only Anthropic endpoints forwarded, each POST only, with any query
// string (Claude Code posts to "/v1/messages?beta=true").
//
// https://code.claude.com/docs/en/llm-gateway-protocol ("API formats"): the
// Anthropic Messages format is served at "/v1/messages" and
// "/v1/messages/count_tokens (optional)"; without count_tokens Claude Code
// falls back to an estimate ("Token counting" row of "Feature pass-through").
//
// Left out on purpose:
//   GET /v1/models: model discovery. Off unless
//   CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1, and a failure is silent
//   (https://code.claude.com/docs/en/llm-gateway-connect, "Add gateway
//   models to the model picker"; llm-gateway-protocol, "Model discovery").
//   Anything else under /v1/messages/. network-config says a proxy that
//   matches model requests by path should match the "/v1/messages" prefix,
//   "because Claude Code can also send them to paths under /v1/messages/"
//   (https://code.claude.com/docs/en/network-config, "Network access
//   requirements"), without naming them.
//   UNCONFIRMED: which sub-paths those are. If a run shows a 403 for one in
//   the proxy's log, add it here with its doc URL. The 403 names the path.
export const ANTHROPIC_ALLOWED_PATHS = ["/v1/messages", "/v1/messages/count_tokens"];


// The agent container's name, as the proxy resolves it on the internal
// network: where the forwarded ports go.
export const PROXY_AGENT_ENV = "AGENT_CONTAINER";


// The agent's ports the proxy forwards, as a comma list ("3000,4096"). The
// proxy listens on each inside its own container and pipes raw TCP to
// <AGENT_CONTAINER>:<port>; the provider publishes each on 127.0.0.1 of this
// machine. None may be PROXY_PORT: the script refuses to start if one is.
export const PROXY_FORWARD_PORTS_ENV = "FORWARD_PORTS";


// The most connections each forwarded port holds at once. A dev server's
// page opens a few dozen (scripts, styles, the HMR socket).
export const MAX_FORWARD_CONNECTIONS = 256;


// The most CONNECT tunnels open at once. A package install opens a few dozen.
export const MAX_TUNNELS = 128;


// ==== The GitHub route ====
// http://<proxy>:8080/github/<org>/<repo>.git/<endpoint> ->
// https://github.com/<org>/<repo>.git/<endpoint>, the credential added.
export const GITHUB_PATH_PREFIX = "/github/";
export const GITHUB_ORIGIN = "https://github.com";


// The only GitHub endpoints forwarded: git's "smart HTTP" protocol. A clone
// or fetch is GET info/refs?service=git-upload-pack then POST
// git-upload-pack; a push is GET info/refs?service=git-receive-pack then
// POST git-receive-pack.
// https://git-scm.com/docs/http-protocol ("Smart Clients", "Smart Service
// git-upload-pack", "Smart Service git-receive-pack").
export const GIT_INFO_REFS = "info/refs";
export const GIT_UPLOAD_PACK = "git-upload-pack";
export const GIT_RECEIVE_PACK = "git-receive-pack";


// The most bytes one git request body may carry. Packs are streamed, never
// held, so this is only a ceiling: GitHub refuses a push over 2 GiB anyway
// (https://docs.github.com/en/get-started/using-git/troubleshooting-the-2-gb-push-limit).
// The model path's 32 MB cap does not apply here.
export const GITHUB_MAX_BODY_BYTES = 2 * 1024 * 1024 * 1024;


// The admin endpoint, loopback inside the proxy container only, with the
// admin secret: how the provider hands the proxy its GitHub credential.
export const ADMIN_GITHUB_PATH = "/admin/github";
export const ADMIN_SECRET_HEADER = "x-harness-admin-secret";


// The admin secret (a second random value per proxy, never given to the
// agent). Proxy container only, like the sandbox token.
export const PROXY_ADMIN_SECRET_ENV = "PROXY_ADMIN_SECRET";


// Test-only variables of the script. THE PROVIDER MUST NEVER SET THEM.
//   PROXY_TEST_UPSTREAM  an origin (http://127.0.0.1:PORT) used instead of
//                        api.anthropic.com, for a fake upstream in the test
//   PROXY_TEST_PORT      listen on 127.0.0.1:<this> instead of
//                        0.0.0.0:PROXY_PORT (0 = any free port; the script
//                        prints the one it got). The forwarded ports then
//                        listen on 127.0.0.1 too, each on any free port
//                        (printed as "forwarding 127.0.0.1:<got> -> ...").
//   PROXY_TEST_TUNNEL    "127.0.0.1:PORT": every ALLOWED tunnel goes there
//                        instead of <host>:443, for a fake server standing
//                        in for an allowed host. The decision is unchanged.
//   PROXY_TEST_GITHUB    an origin (http://127.0.0.1:PORT) used instead of
//                        https://github.com for the GitHub route, for a
//                        fake GitHub in the test. The decision is unchanged.
export const PROXY_TEST_UPSTREAM_ENV = "PROXY_TEST_UPSTREAM";
export const PROXY_TEST_PORT_ENV = "PROXY_TEST_PORT";
export const PROXY_TEST_TUNNEL_ENV = "PROXY_TEST_TUNNEL";
export const PROXY_TEST_GITHUB_ENV = "PROXY_TEST_GITHUB";






////////////////////////////////////////////////////////////////////////////
// Outbound HTTPS: the allow-list
////////////////////////////////////////////////////////////////////////////
// What the agent may open a CONNECT tunnel to, on port 443 only, each name
// exact and lower-case (no wildcards, no IP addresses). The starting point
// was the `allow` keys of the retired Vercel provider's list
// (legacy/dev-environment-vercel/network-policy.ts, deleted in commit
// 35613f9; `git show 35613f9^:legacy/dev-environment-vercel/network-policy.ts`),
// kept to what steps/setup.ts needs with HARNESS_AGENT=claude-code: git
// config (no network), the dependency install (npm, or pnpm / yarn through
// corepack), `npm install react-grab` and `claude --version` (no network).
// `git clone`, fetch and push go through the GitHub route, not a tunnel.
//
// GitHub is NOT on the list, on purpose. The legacy list had github.com,
// codeload.github.com and *.githubusercontent.com (this list had the two
// release-file names in its place until the GitHub route came). With the
// route, git needs none of them, and a tunnel to github.com would let the
// agent talk to GitHub with no check at all: read any public repository,
// and push to ANY repository with a token it was handed (by a prompt
// injection, say) — a way to send the site's code out. What leaving them
// out costs, and only for a site that needs it:
//   - a dependency given as "github:owner/repo" or a git URL in
//     package.json. npm resolves it with git (https://github.com/..., which
//     the rewrite sends to the route, where any repository but the site's own
//     is refused) and fetches a tarball from codeload.github.com;
//     https://docs.npmjs.com/cli/v11/configuring-npm/package-json#git-urls-as-dependencies
//     and #github-urls. Such an install fails, with the route's 403 naming
//     the repository in npm's error.
//   - a package's install script that downloads a binary from a GitHub
//     release (github.com/<o>/<r>/releases/download/..., redirected to
//     release-assets.githubusercontent.com). It fails with this proxy's 403
//     for github.com. Most such packages now ship their binaries on npm
//     (esbuild, sharp, @swc/core, next's own @next/swc-*).
// A CONNECT to github.com or codeload.github.com gets a 403 that says to use
// the GitHub route.
//
// Left out, on purpose (each was in the legacy list unless said):
//   github.com, codeload.github.com, objects.githubusercontent.com,
//   release-assets.githubusercontent.com   see above.
//   api.anthropic.com           never tunnelled: model calls go only through
//                               the key-adding path (ANTHROPIC_BASE_URL); a
//                               tunnel there would carry no key, and is
//                               refused by name so the token cannot probe it.
//   api.github.com              opencode's installer only (not setup with
//                               Claude Code).
//   opencode.ai, *.opencode.ai, models.dev   opencode only.
//   fonts.googleapis.com, fonts.gstatic.com  next/font/google at dev time:
//                               a site using it shows fallback fonts.
//   raw.githubusercontent.com   not in the legacy list (only its wildcard),
//                               and setup does not fetch it.
//   *.githubusercontent.com     the wildcard is replaced by the two exact
//                               names below; LFS (github-cloud.*) and the
//                               rest stay out.
//   repo.yarnpkg.com            not in the legacy list; corepack fetches
//                               yarn from the npm registry (see below).
//   Plain HTTP to anything      HTTP_PROXY is never set and the proxy
//                               refuses absolute-URL requests.
export const EGRESS_PORT = 443;


export const EGRESS_ALLOWED_HOSTS: readonly string[] = [

	// npm installs, `npm install react-grab`, and corepack's download of pnpm
	// and yarn. Legacy list: "registry.npmjs.org".
	// https://docs.npmjs.com/cli/v11/using-npm/config#registry (default
	// https://registry.npmjs.org/) and https://github.com/nodejs/corepack
	// (COREPACK_NPM_REGISTRY: "Default value is https://registry.npmjs.org").
	"registry.npmjs.org",

	// Yarn's own registry: the default for Yarn 2+ and what a yarn.lock's
	// "resolved" URLs name. NOT in the legacy list; added because setup runs
	// `corepack yarn install` for a site with a yarn.lock.
	// https://yarnpkg.com/configuration/yarnrc#npmRegistryServer (default
	// "https://registry.yarnpkg.com").
	"registry.yarnpkg.com",

];


// The user name in the proxy URL the agent is given (agentEnv). Any fixed
// name would do; the token is the password.
export const EGRESS_PROXY_USER = "sandbox";






////////////////////////////////////////////////////////////////////////////
// The sandbox token and the agent's environment
////////////////////////////////////////////////////////////////////////////


const TOKEN_PREFIX = "sbxtok_";
const TOKEN_SHAPE = /^sbxtok_[A-Za-z0-9_-]{40,}$/;
const KEY_SHAPE = /sk-ant-/;


// 32 random bytes, URL-safe, with a prefix that can never be mistaken for a
// real key (those start "sk-ant-").
export function newSandboxToken(): string {
	for (;;) {
		const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
		// 1 in ~10^11, but cheap to rule out.
		if (!KEY_SHAPE.test(token)) {
			return token;
		}
	}
}


export function isSandboxToken(value: string): boolean {
	return TOKEN_SHAPE.test(value) && !KEY_SHAPE.test(value);
}


// The proxy's admin secret: another 32 random bytes, made with each proxy
// and given to it only (PROXY_ADMIN_SECRET_ENV). A different prefix, so it
// can never be taken for the agent's token.
export function newAdminSecret(): string {
	return `sbxadm_${randomBytes(32).toString("base64url")}`;
}


// A Docker container name, as the agent resolves it on the internal network.
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;


// What the agent container is given. Nothing here is a secret worth anything
// outside the project's network.
//
// The agent is Claude Code (steps/claude-code-args.ts). Every value comes from
// its documentation (Dec 2026); the page is named above each.
export function agentEnv(proxyName: string, token: string): Record<string, string> {


	if (!CONTAINER_NAME.test(proxyName)) {
		throw new Error(`Not a container name: ${JSON.stringify(proxyName)}`);
	}
	// Never let a real key through by mistake: only a token from
	// newSandboxToken is accepted. The value itself is not printed.
	if (!isSandboxToken(token)) {
		throw new Error("agentEnv was given something that is not a sandbox token (newSandboxToken).");
	}


	// The tunnel proxy: the proxy container, with the token as the password.
	// The token is base64url, so it needs no escaping in a URL.
	const httpsProxy = `http://${EGRESS_PROXY_USER}:${token}@${proxyName}:${PROXY_PORT}`;
	// Never through the tunnel proxy: the proxy itself (ANTHROPIC_BASE_URL and
	// the GitHub route are plain HTTP to it) and this container's own servers.
	const noProxy = `${proxyName},localhost,127.0.0.1`;
	// Where git's https://github.com/ URLs go instead: the GitHub route, with
	// the token as the password (base64url needs no escaping in a URL).
	const gitBase = `http://${EGRESS_PROXY_USER}:${token}@${proxyName}:${PROXY_PORT}${GITHUB_PATH_PREFIX}`;


	return {

		// ==== Outbound HTTPS, through the proxy's allow-list ====
		// HTTP_PROXY / http_proxy are NOT set, on purpose: plain-HTTP egress
		// stays closed (the proxy would refuse an absolute-URL request anyway).
		// Each tool and the page that says it reads these:
		//   git (libcurl): http_proxy, https_proxy and all_proxy "(see curl(1))",
		//     with [user[:password]@] in the URL.
		//     https://git-scm.com/docs/git-config#Documentation/git-config.txt-httpproxy
		//     NO_PROXY / no_proxy: https://curl.se/docs/manpage.html#ENVIRONMENT
		//     UNCONFIRMED: git's default http.proxyAuthMethod is "anyauth", so
		//     libcurl first asks without credentials and answers the proxy's
		//     407 + Proxy-Authenticate: Basic; the proxy sends both.
		//   npm: https-proxy is honoured from HTTPS_PROXY / https_proxy, and
		//     noproxy defaults to NO_PROXY; npm_config_https_proxy and
		//     npm_config_noproxy set the same explicitly (and are read by
		//     anything that reads npm's config the same way).
		//     https://docs.npmjs.com/cli/v11/using-npm/config (https-proxy,
		//     noproxy, "Environment Variables").
		//   pnpm: "the HTTPS_PROXY or https_proxy environment variable", and
		//     "the NO_PROXY or no_proxy environment variable".
		//     https://pnpm.io/settings/network
		//   yarn 2+: httpsProxy, set by YARN_HTTPS_PROXY ("most settings can
		//     also be defined through environment variables"); the page names
		//     no HTTPS_PROXY. https://yarnpkg.com/configuration/yarnrc
		//     UNCONFIRMED: yarn 1 (classic). Its docs name no proxy variable;
		//     it is expected to read npm_config_https_proxy as npm's config.
		//   corepack (downloads pnpm / yarn): "HTTP_PROXY, HTTPS_PROXY, and
		//     NO_PROXY are supported through" NODE_USE_ENV_PROXY=1.
		//     https://github.com/nodejs/corepack#environment-variables and
		//     https://nodejs.org/api/http.html#built-in-proxy-support (Node
		//     24, the image's: fetch and http(s).request; user:password in
		//     the URL; NO_PROXY comma list). It applies to every Node program
		//     in the container that uses the global agent or fetch, so a dev
		//     server's own outbound calls meet the same allow-list.
		//   Claude Code: "respects standard proxy environment variables",
		//     the first set of https_proxy, HTTPS_PROXY, http_proxy,
		//     HTTP_PROXY, with user:password in the URL, and NO_PROXY.
		//     https://code.claude.com/docs/en/network-config ("Proxy
		//     configuration"). UNCONFIRMED: that the page's NO_PROXY bypass
		//     covers the requests to ANTHROPIC_BASE_URL (it does not say so
		//     for the base URL in particular). If it did not, Claude Code
		//     would send model calls to the proxy as proxy requests, which
		//     the proxy refuses (400 for an absolute URL, 403 for CONNECT to
		//     the proxy's own name): a first run would fail at once.
		HTTPS_PROXY: httpsProxy,
		https_proxy: httpsProxy,
		NO_PROXY: noProxy,
		no_proxy: noProxy,
		npm_config_https_proxy: httpsProxy,
		npm_config_noproxy: noProxy,
		YARN_HTTPS_PROXY: httpsProxy,
		NODE_USE_ENV_PROXY: "1",


		// ==== git to GitHub: through the proxy's GitHub route ====
		// One url.<base>.insteadOf, set by environment only, so no config file
		// in the working copy or the image holds it:
		//   https://git-scm.com/docs/git-config#ENVIRONMENT: "If
		//   GIT_CONFIG_COUNT is set to a positive number, all environment pairs
		//   GIT_CONFIG_KEY_<n> and GIT_CONFIG_VALUE_<n> up to that number will
		//   be added to the process's runtime configuration."
		//   https://git-scm.com/docs/git-config#Documentation/git-config.txt-urlbaseinsteadOf:
		//   "Any URL that starts with this value will be rewritten to start,
		//   instead, with <base>". It is the general rewrite (pushInsteadOf is
		//   the push-only one), and git-clone's page says such a URL "will be
		//   rewritten in any context that takes a URL", so clone, fetch and
		//   push (steps/setup.ts, steps/git.ts, flows/publish.ts) all go to the
		//   route and none of those steps changes.
		// The rewritten URL is plain HTTP to the proxy. HTTP_PROXY / http_proxy
		// are never set (above), and git's proxy for an http:// URL comes only
		// from http_proxy or all_proxy (git-config, http.proxy: "normally
		// configured using the http_proxy, https_proxy, and all_proxy
		// environment variables (see curl(1))"), so it goes straight to the
		// proxy; NO_PROXY names the proxy as well, for good measure.
		// The token is the password in the rewritten URL. UNCONFIRMED by a doc
		// page: that git (libcurl) sends user:password from the URL as Basic
		// auth after a 401 that offers Basic (the route sends one,
		// WWW-Authenticate: Basic, when it is missing). git's own manual pages
		// do not describe this; it is how git's http.c behaves.
		// UNCONFIRMED by a doc page: that `git clone` stores the URL it was
		// given (https://github.com/<org>/<repo>.git) as remote.origin.url,
		// not the rewritten one, so the token is not written to .git/config.
		// By-hand check: `git config --get remote.origin.url` after the clone.
		GIT_CONFIG_COUNT: "1",
		GIT_CONFIG_KEY_0: `url.${gitBase}.insteadOf`,
		GIT_CONFIG_VALUE_0: "https://github.com/",
		// git never waits for a password at a prompt nobody can answer.
		// https://git-scm.com/docs/git#Documentation/git.txt-codeGITTERMINALPROMPTcode
		GIT_TERMINAL_PROMPT: "0",


		// ==== Where the model is, and the credential ====
		// https://code.claude.com/docs/en/llm-gateway-connect ("Set the base URL
		// and credential", "How the credential variable maps to a header":
		// "ANTHROPIC_API_KEY in x-api-key"). The proxy accepts the token in
		// x-api-key or as Authorization: Bearer, so either way works.
		// UNCONFIRMED: the same page says an ANTHROPIC_API_KEY needs a one-time
		// approval "in interactive mode". The harness runs `claude -p`, where
		// no prompt can be answered; check the first real run is not refused
		// for that (its result names the cause), and that /status-like output
		// shows the base URL.
		ANTHROPIC_BASE_URL: `http://${proxyName}:${PROXY_PORT}`,
		ANTHROPIC_API_KEY: token,

		// ==== Nothing but model calls ====
		// https://code.claude.com/docs/en/env-vars: "disable nonessential network
		// traffic: auto-updates, telemetry, error reporting, the /feedback
		// command, Claude-drafted feedback, release notes, the PR and MR status
		// badge checks, and availability checks such as the fast mode check",
		// and feature-flag fetching. Also
		// https://code.claude.com/docs/en/llm-gateway-connect ("Turn off traffic
		// outside the gateway path").
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",

		// The same things one by one, so a release that narrows the variable
		// above still keeps them off.
		// https://code.claude.com/docs/en/data-usage ("Telemetry services") and
		// https://code.claude.com/docs/en/env-vars (DISABLE_TELEMETRY,
		// DISABLE_ERROR_REPORTING, DISABLE_FEEDBACK_COMMAND,
		// CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY, CLAUDE_CODE_DISABLE_FEATURE_FLAGS).
		DISABLE_TELEMETRY: "1",
		DISABLE_ERROR_REPORTING: "1",
		DISABLE_FEEDBACK_COMMAND: "1",
		CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
		CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",

		// Updates: the image pins a version (image.ts).
		// https://code.claude.com/docs/en/setup ("Disable auto-updates") and
		// https://code.claude.com/docs/en/env-vars (DISABLE_UPDATES: "block all
		// updates including manual claude update and claude install").
		DISABLE_AUTOUPDATER: "1",
		DISABLE_UPDATES: "1",

		// Not covered by the nonessential-traffic variable: "Official plugin
		// marketplace auto-install isn't covered; disable it with
		// CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL".
		// https://code.claude.com/docs/en/env-vars
		CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",

		// claude.ai MCP connectors (mcp-proxy.anthropic.com) and the Artifact
		// tool (publishes to claude.ai). Neither has a sign-in here, but both
		// are off so nothing tries.
		// https://code.claude.com/docs/en/network-config ("Network access
		// requirements") and https://code.claude.com/docs/en/env-vars.
		ENABLE_CLAUDEAI_MCP_SERVERS: "false",
		CLAUDE_CODE_DISABLE_ARTIFACT: "1",

		// Not set here: the WebFetch domain check, which calls api.anthropic.com
		// directly whatever the base URL, has only a settings key
		// (skipWebFetchPreflight, https://code.claude.com/docs/en/data-usage).
		// WebFetch and WebSearch are removed from the agent's tools
		// (claudeCodeToolRules in steps/claude-code-args.ts), and the proxy
		// refuses a tunnel to api.anthropic.com anyway.

	};


}


// The env var NAMES the proxy container reads. The key is passed by
// inheritance (`docker run --env NAME` with the value in the docker
// process's own environment), never on a command line; the rest as
// NAME=value. None of them may be set by a command run in the agent.
export function proxyEnvNames(): string[] {
	return [PROXY_KEY_ENV, PROXY_TOKEN_ENV, PROXY_ADMIN_SECRET_ENV, PROXY_HOST_PORT_ENV, PROXY_AGENT_ENV, PROXY_FORWARD_PORTS_ENV];
}






////////////////////////////////////////////////////////////////////////////
// What the TS decision and the script share
////////////////////////////////////////////////////////////////////////////


// Headers kept on the way to Anthropic, besides every "anthropic-*" one.
// https://code.claude.com/docs/en/llm-gateway-protocol ("Request headers":
// "Forward anthropic-version and anthropic-beta unchanged"; "pass anthropic-*
// request headers ... through unchanged rather than allowlisting").
// accept-encoding is not kept, so replies come back uncompressed and each
// server-sent event (pings included) reaches Claude Code as it is sent
// (llm-gateway-protocol, "Streaming").
const KEEP_HEADERS = ["content-type", "content-length", "accept", "user-agent"];


// Never sent on: credentials and the target.
const DROP_HEADERS = ["x-api-key", "authorization", "cookie", "host", "proxy-authorization"];


// Hop-by-hop (RFC 9110 section 7.6.1), plus the ones named in Connection.
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];


// Never passed back to the agent.
const DROP_RESPONSE_HEADERS = ["set-cookie", "x-api-key", "authorization"];


// Headers kept on the way to GitHub; everything else (the caller's
// authorization, cookies, host, hop-by-hop, accept-encoding) is dropped.
// git-protocol carries "version=2" (https://git-scm.com/docs/gitprotocol-v2,
// "HTTP Transport"); content-encoding says a request body is gzip'd (git
// compresses large upload-pack requests), and the body is passed on as it
// came; content-length is kept so a body that had one keeps it.
const GITHUB_KEEP_HEADERS = ["git-protocol", "content-type", "accept", "content-encoding", "content-length", "user-agent"];


// Dropped from GitHub's replies as well as DROP_RESPONSE_HEADERS: a
// challenge would make git inside ask for a password, and a Location would
// send it past the route (redirects are not passed: githubResponse).
const GITHUB_DROP_RESPONSE_HEADERS = ["www-authenticate", "location"];


const SCRIPT_CONFIG = {
	port: PROXY_PORT,
	keyEnv: PROXY_KEY_ENV,
	tokenEnv: PROXY_TOKEN_ENV,
	hostPortEnv: PROXY_HOST_PORT_ENV,
	agentEnv: PROXY_AGENT_ENV,
	forwardPortsEnv: PROXY_FORWARD_PORTS_ENV,
	testUpstreamEnv: PROXY_TEST_UPSTREAM_ENV,
	testPortEnv: PROXY_TEST_PORT_ENV,
	testTunnelEnv: PROXY_TEST_TUNNEL_ENV,
	testGithubEnv: PROXY_TEST_GITHUB_ENV,
	adminSecretEnv: PROXY_ADMIN_SECRET_ENV,
	adminPath: ADMIN_GITHUB_PATH,
	adminSecretHeader: ADMIN_SECRET_HEADER,
	// An admin body is a few hundred bytes.
	adminMaxBodyBytes: 64 * 1024,
	githubPrefix: GITHUB_PATH_PREFIX,
	githubOrigin: GITHUB_ORIGIN,
	githubHost: new URL(GITHUB_ORIGIN).hostname,
	gitInfoRefs: GIT_INFO_REFS,
	gitUploadPack: GIT_UPLOAD_PACK,
	gitReceivePack: GIT_RECEIVE_PACK,
	githubKeepHeaders: GITHUB_KEEP_HEADERS,
	githubDropResponseHeaders: GITHUB_DROP_RESPONSE_HEADERS,
	githubMaxBodyBytes: GITHUB_MAX_BODY_BYTES,
	// RFC 9110 section 11.6.1: a 401 "MUST send a WWW-Authenticate header
	// field". git reads it, and answers with the user:password of its URL.
	wwwAuthenticate: "Basic realm=\"harness-sandbox\"",
	// The longest one git request (a large push) may take to arrive. The
	// server's own limit is this; other requests keep requestTimeoutMs, by a
	// timer of their own.
	gitRequestTimeoutMs: 30 * 60_000,
	hostPrefix: HOST_PATH_PREFIX,
	hostName: HOST_FROM_PROXY,
	// The only paths on the app the host route reaches.
	hostAllowedPrefix: TOOL_SERVER_PATH_PREFIX,
	// A tool call's request is a few KB.
	hostMaxBodyBytes: 1024 * 1024,
	anthropicOrigin: ANTHROPIC_ORIGIN,
	anthropicHost: new URL(ANTHROPIC_ORIGIN).hostname,
	egressHosts: EGRESS_ALLOWED_HOSTS,
	egressPort: EGRESS_PORT,
	egressUser: EGRESS_PROXY_USER,
	// RFC 9110 section 11.7.1: a 407 "MUST send a Proxy-Authenticate header
	// field". git (libcurl, "anyauth") reads it to pick Basic.
	proxyAuthenticate: "Basic realm=\"harness-sandbox\"",
	maxForwardConnections: MAX_FORWARD_CONNECTIONS,
	maxTunnels: MAX_TUNNELS,
	healthPath: "/healthz",
	allowedPaths: ANTHROPIC_ALLOWED_PATHS,
	keepHeaders: KEEP_HEADERS,
	dropHeaders: DROP_HEADERS,
	hopByHop: HOP_BY_HOP,
	dropResponseHeaders: DROP_RESPONSE_HEADERS,
	// A model request with a long conversation and images is a few MB.
	maxBodyBytes: 32 * 1024 * 1024,
	// The request line and headers must arrive within this.
	headersTimeoutMs: 15_000,
	// The whole request body must arrive within this.
	requestTimeoutMs: 120_000,
	// An upstream that sends nothing for this long is cut off. Longer than
	// Claude Code's own 5-minute stream watchdogs
	// (https://code.claude.com/docs/en/network-config, "Streaming idle
	// watchdogs"), so Claude Code gives up first and retries.
	upstreamIdleMs: 600_000,
};






////////////////////////////////////////////////////////////////////////////
// The decision, in TypeScript (mirrored in the script below)
////////////////////////////////////////////////////////////////////////////


export type ProxyRequest = {
	method: string;
	// The request target as received: "/v1/messages?beta=true".
	url: string;
	headers: Record<string, string | string[] | undefined>;
};


// What the proxy holds for the GitHub route, set by the admin endpoint.
//   repo       "<org>/<repo>", the one repository the route reaches
//   basic      base64("x-access-token:<token>") (providers/modal/network.ts's
//              githubBasic), or "" when the app has no GitHub credential:
//              then the one repository is read anonymously and push is refused
//   allowPush  receive-pack allowed (only while a Publish pushes)
//   expiresAt  ms since 1970 when GitHub stops taking it, or null (a plain
//              token, or none)
export type GithubState = {
	repo: string;
	basic: string;
	allowPush: boolean;
	expiresAt: number | null;
};


export type ProxySettings = {
	// The real key (PROXY_KEY_ENV).
	key: string;
	// This sandbox's token (PROXY_TOKEN_ENV).
	token: string;
	// The GitHub route's state; missing or null before the first admin POST.
	github?: GithubState | null;
	// The time, for the GitHub credential's expiry (ms). Passed in so the
	// decision stays pure; missing counts as 0 (never expired).
	now?: number;
};


// "respond" carries headers only for a 407 (Proxy-Authenticate) or a 401 on
// the GitHub route (WWW-Authenticate).
// "tunnel": a CONNECT that may go ahead, to host:port.
export type ProxyDecision =
	| { action: "respond"; status: number; body: string; headers?: Record<string, string> }
	| { action: "forward"; upstream: "anthropic" | "host" | "github"; method: string; path: string; headers: Record<string, string> }
	| { action: "tunnel"; host: string; port: number };


function lowerHeaders(headers: ProxyRequest["headers"] | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	const source = headers || {};
	for (const name of Object.keys(source)) {
		const value = source[name];
		if (value === undefined) {
			continue;
		}
		out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
	}
	return out;
}


// Constant time in the length of the expected value.
function sameSecret(given: string, expected: string): boolean {
	if (typeof given !== "string" || typeof expected !== "string" || expected.length === 0) {
		return false;
	}
	let diff = given.length ^ expected.length;
	for (let i = 0; i < expected.length; i++) {
		diff |= (given.charCodeAt(i) | 0) ^ expected.charCodeAt(i);
	}
	return diff === 0;
}


// The token, as x-api-key (what ANTHROPIC_API_KEY sends) or as
// Authorization: Bearer (what ANTHROPIC_AUTH_TOKEN sends).
function tokenMatches(headers: Record<string, string>, token: string): boolean {
	const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(headers["authorization"] || "");
	const byKey = sameSecret(headers["x-api-key"] || "", token);
	const byBearer = sameSecret(bearer ? bearer[1] : "", token);
	return byKey || byBearer;
}


// Base64 of ASCII text (the token is ASCII), written out so the script's
// pure part needs no Buffer.
const BASE64_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64Ascii(text: string): string {
	let out = "";
	for (let i = 0; i < text.length; i += 3) {
		const a = text.charCodeAt(i) & 255;
		const b = i + 1 < text.length ? text.charCodeAt(i + 1) & 255 : -1;
		const c = i + 2 < text.length ? text.charCodeAt(i + 2) & 255 : -1;
		const n = (a << 16) | ((b < 0 ? 0 : b) << 8) | (c < 0 ? 0 : c);
		out += BASE64_DIGITS.charAt((n >> 18) & 63) + BASE64_DIGITS.charAt((n >> 12) & 63);
		out += (b < 0 ? "=" : BASE64_DIGITS.charAt((n >> 6) & 63)) + (c < 0 ? "=" : BASE64_DIGITS.charAt(n & 63));
	}
	return out;
}


// The token on a CONNECT, in Proxy-Authorization: Basic base64("sandbox:<token>")
// (what a proxy URL with user:password@ makes git, npm, pnpm and Node send)
// or Bearer <token>. Both compared in constant time.
function proxyTokenMatches(headers: Record<string, string>, token: string): boolean {
	const value = headers["proxy-authorization"] || "";
	const basic = /^Basic[ \t]+([A-Za-z0-9+/=]+)[ \t]*$/i.exec(value);
	const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(value);
	const expectedBasic = token ? base64Ascii(SCRIPT_CONFIG.egressUser + ":" + token) : "";
	const byBasic = sameSecret(basic ? basic[1] : "", expectedBasic);
	const byBearer = sameSecret(bearer ? bearer[1] : "", token);
	return byBasic || byBearer;
}


// CONNECT <authority>: the token first (407, so nothing about the list is
// told without it), then the target, exactly "<host>:443" with <host> a
// lower-case name on the list. Upper case, a trailing dot, an IP address,
// userinfo or any other port is refused: a name off the list gets a 403
// that names it, so a blocked install is easy to read in its log.
function decideConnect(authority: string, headers: Record<string, string>, token: string): ProxyDecision {
	if (!proxyTokenMatches(headers, token)) {
		return {
			action: "respond",
			status: 407,
			body: `Missing or wrong sandbox token on CONNECT (send it as Proxy-Authorization: Basic ${SCRIPT_CONFIG.egressUser}:<token>, or Bearer <token>).\n`,
			headers: { "proxy-authenticate": SCRIPT_CONFIG.proxyAuthenticate },
		};
	}
	const target = /^([a-z0-9.-]{1,253}):([0-9]{1,5})$/.exec(authority);
	if (!target) {
		return refuse(403, `Blocked by the sandbox proxy: CONNECT ${shown(authority)} is not <host>:${SCRIPT_CONFIG.egressPort} with a lower-case host name.`);
	}
	const host = target[1];
	const port = Number(target[2]);
	if (host === SCRIPT_CONFIG.anthropicHost) {
		return refuse(403, `Blocked by the sandbox proxy: no tunnel to ${host}; model calls go only through ANTHROPIC_BASE_URL.`);
	}
	if (/^[0-9.]+$/.test(host)) {
		return refuse(403, `Blocked by the sandbox proxy: CONNECT to an IP address (${host}) is refused; only host names on its allow-list.`);
	}
	if (port !== SCRIPT_CONFIG.egressPort) {
		return refuse(403, `Blocked by the sandbox proxy: CONNECT to ${host} port ${port} is refused; only port ${SCRIPT_CONFIG.egressPort}.`);
	}
	if (host === SCRIPT_CONFIG.githubHost || host === `codeload.${SCRIPT_CONFIG.githubHost}`) {
		return refuse(403, `Blocked by the sandbox proxy: no tunnel to ${host}. git reaches the site's own repository through the proxy's GitHub route (http://<proxy>:${SCRIPT_CONFIG.port}${SCRIPT_CONFIG.githubPrefix}<org>/<repo>.git, which git's https://github.com/ URLs are rewritten to); nothing else on GitHub is reachable.`);
	}
	if (SCRIPT_CONFIG.egressHosts.indexOf(host) === -1) {
		return refuse(403, `Blocked by the sandbox proxy: ${host} is not on its allow-list (EGRESS_ALLOWED_HOSTS in providers/docker/proxy.ts: ${SCRIPT_CONFIG.egressHosts.join(", ")}).`);
	}
	return { action: "tunnel", host, port };
}


function connectionListed(headers: Record<string, string>): string[] {
	return (headers["connection"] || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
}


function anthropicHeaders(headers: Record<string, string>, key: string): Record<string, string> {
	const listed = connectionListed(headers);
	const out: Record<string, string> = {};
	for (const name of Object.keys(headers)) {
		if (listed.indexOf(name) !== -1) {
			continue;
		}
		if (name.indexOf("anthropic-") === 0 || SCRIPT_CONFIG.keepHeaders.indexOf(name) !== -1) {
			out[name] = headers[name];
		}
	}
	out["x-api-key"] = key;
	return out;
}


// On the way to the app: credentials, the target and hop-by-hop headers
// out, except the caller's own Authorization, which is the tool server's
// credential (the app checks it). It is dropped too when it is the sandbox
// token itself (sent as Bearer): that never leaves the proxy.
function hostHeaders(headers: Record<string, string>, token: string): Record<string, string> {
	const hop = SCRIPT_CONFIG.hopByHop.concat(connectionListed(headers));
	const out: Record<string, string> = {};
	for (const name of Object.keys(headers)) {
		if (hop.indexOf(name) !== -1) {
			continue;
		}
		if (name === "authorization") {
			const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(headers[name]);
			if (!sameSecret(bearer ? bearer[1] : "", token)) {
				out[name] = headers[name];
			}
			continue;
		}
		if (SCRIPT_CONFIG.dropHeaders.indexOf(name) === -1) {
			out[name] = headers[name];
		}
	}
	return out;
}


// The part after the prefix, with its leading "/".
function safeHostPath(rest: string): boolean {
	if (rest.charAt(0) !== "/" || rest.charAt(1) === "/") {
		return false;
	}
	let decoded: string;
	try {
		decoded = decodeURIComponent(rest);
	} catch {
		return false;
	}
	if (rest.indexOf("..") !== -1 || decoded.indexOf("..") !== -1) {
		return false;
	}
	if (decoded.indexOf("\\") !== -1 || decoded.charAt(1) === "/") {
		return false;
	}
	for (let i = 0; i < decoded.length; i++) {
		const code = decoded.charCodeAt(i);
		if (code < 32 || code === 127) {
			return false;
		}
	}
	return true;
}


// For messages: printable ASCII only, and short.
function shown(text: string): string {
	return String(text).replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
}


function refuse(status: number, message: string): ProxyDecision {
	return { action: "respond", status, body: `${message}\n` };
}


// ==== The GitHub route ====


// The token on the GitHub route: Authorization: Basic base64("sandbox:<token>")
// (what git sends from the user:password of its rewritten URL), or the
// model path's forms (x-api-key, Bearer). Constant time.
function githubTokenMatches(headers: Record<string, string>, token: string): boolean {
	const basic = /^Basic[ \t]+([A-Za-z0-9+/=]+)[ \t]*$/i.exec(headers["authorization"] || "");
	const expectedBasic = token ? base64Ascii(SCRIPT_CONFIG.egressUser + ":" + token) : "";
	const byBasic = sameSecret(basic ? basic[1] : "", expectedBasic);
	return byBasic || tokenMatches(headers, token);
}


function githubHeaders(headers: Record<string, string>, basic: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of Object.keys(headers)) {
		if (SCRIPT_CONFIG.githubKeepHeaders.indexOf(name) !== -1) {
			out[name] = headers[name];
		}
	}
	if (basic) {
		out["authorization"] = "Basic " + basic;
	}
	return out;
}


function notGit(path: string, why: string): ProxyDecision {
	return refuse(403, `Blocked by the sandbox proxy: ${shown(path)} is not a git endpoint it forwards (${why}). Only GET info/refs?service=git-upload-pack|git-receive-pack, POST git-upload-pack and POST git-receive-pack of the site's repository pass.`);
}


// /github/<org>/<repo>.git/<endpoint>[?service=...]: the token first (401
// with a Basic challenge, so git sends the user:password of its URL), then
// the shape, then what the proxy holds. Every refusal is a 403 naming the
// path and the reason; nothing but the endpoints of the ONE repository the
// proxy was told about is ever forwarded, and its name in the outbound URL
// is the one the app gave, not the caller's spelling of it.
function decideGithub(method: string, path: string, query: string, headers: Record<string, string>, settings: ProxySettings): ProxyDecision {


	if (!githubTokenMatches(headers, settings.token)) {
		return {
			action: "respond",
			status: 401,
			body: `Missing or wrong sandbox token on the GitHub route (git sends it from its rewritten URL as Basic ${SCRIPT_CONFIG.egressUser}:<token>).\n`,
			headers: { "www-authenticate": SCRIPT_CONFIG.wwwAuthenticate },
		};
	}


	// No encoded characters, no "..", no "//", no backslash: the path is
	// matched as it came, and only plain names pass.
	if (path.indexOf("%") !== -1 || path.indexOf("..") !== -1 || path.indexOf("//") !== -1 || path.indexOf("\\") !== -1) {
		return notGit(path, "encoded characters, \"..\", \"//\" and backslashes are refused");
	}
	const found = /^\/github\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.([A-Za-z]{3})\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(path);
	if (!found || found[3].toLowerCase() !== "git") {
		return notGit(path, "not <org>/<repo>.git/ followed by a smart-HTTP endpoint");
	}
	const named = found[1] + "/" + found[2];
	const endpoint = found[4];
	let service = "";
	if (endpoint === SCRIPT_CONFIG.gitInfoRefs) {
		if (method !== "GET") {
			return notGit(path, "info/refs is GET only");
		}
		if (query === "?service=" + SCRIPT_CONFIG.gitUploadPack) {
			service = SCRIPT_CONFIG.gitUploadPack;
		} else if (query === "?service=" + SCRIPT_CONFIG.gitReceivePack) {
			service = SCRIPT_CONFIG.gitReceivePack;
		} else {
			return notGit(path, "info/refs needs ?service=git-upload-pack or ?service=git-receive-pack and nothing else");
		}
	} else {
		if (method !== "POST" || query !== "") {
			return notGit(path, endpoint + " is POST only, with no query");
		}
		service = endpoint;
	}


	const state = settings.github;
	if (!state) {
		return refuse(403, `Blocked by the sandbox proxy: ${shown(path)}: no GitHub credential is loaded in the proxy yet (the app hands it one each time the site is opened; open the site again).`);
	}
	if (named.toLowerCase() !== state.repo.toLowerCase()) {
		return refuse(403, `Blocked by the sandbox proxy: ${shown(path)}: wrong repository; only ${state.repo} is reachable from this sandbox.`);
	}
	const now = typeof settings.now === "number" ? settings.now : 0;
	if (state.expiresAt !== null && now >= state.expiresAt) {
		return refuse(403, `Blocked by the sandbox proxy: ${shown(path)}: the GitHub credential expired; the app renews it when the site is opened, on the editor's heartbeat and around a Publish. Open the site again.`);
	}
	if (service === SCRIPT_CONFIG.gitReceivePack) {
		if (!state.basic) {
			return refuse(403, `Blocked by the sandbox proxy: ${shown(path)}: push refused; no GitHub credential is set in the app (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, or GITHUB_TOKEN_FOR_SANDBOXES).`);
		}
		if (!state.allowPush) {
			return refuse(403, `Blocked by the sandbox proxy: ${shown(path)}: push not allowed; the site's repository can only be pushed to during a Publish.`);
		}
	}


	return { action: "forward", upstream: "github", method, path: "/" + state.repo + ".git/" + endpoint + query, headers: githubHeaders(headers, state.basic) };


}


// ==== The admin endpoint's checks ====


// Loopback inside the proxy container: the provider's `docker exec` client.
// The agent always arrives over the internal network's interface, never on
// loopback, and nothing the proxy forwards ever connects back to itself (the
// tunnels refuse IP addresses and any name off the list, the host route goes
// to host.docker.internal, the GitHub route to github.com).
export function isLoopback(address: string | undefined): boolean {
	const text = String(address || "");
	return text === "127.0.0.1" || text === "::1" || text === "::ffff:127.0.0.1";
}


// Both: loopback AND the admin secret, compared in constant time. An empty
// secret never matches.
export function adminAllowed(remoteAddress: string | undefined, headers: ProxyRequest["headers"], secret: string): boolean {
	const given = lowerHeaders(headers)[SCRIPT_CONFIG.adminSecretHeader] || "";
	const bySecret = sameSecret(given, secret);
	return isLoopback(remoteAddress) && bySecret;
}


// An admin POST body, checked. Errors name the field, never its value.
export function parseGithubState(text: string): { ok: true; state: GithubState } | { ok: false; error: string } {
	let body: unknown;
	try {
		body = JSON.parse(String(text));
	} catch {
		return { ok: false, error: "The body is not JSON." };
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return { ok: false, error: "The body is not a JSON object." };
	}
	const given = body as Record<string, unknown>;
	const repo = given.repo;
	if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.indexOf("..") !== -1) {
		return { ok: false, error: "repo must be \"<org>/<repo>\"." };
	}
	const basic = given.basic;
	if (typeof basic !== "string" || (basic !== "" && !/^[A-Za-z0-9+/]+={0,2}$/.test(basic))) {
		return { ok: false, error: "basic must be base64 text, or \"\" for none." };
	}
	if (typeof given.allowPush !== "boolean") {
		return { ok: false, error: "allowPush must be true or false." };
	}
	let expiresAt: number | null = null;
	if (given.expiresAt !== null && given.expiresAt !== undefined) {
		const parsed = typeof given.expiresAt === "string" ? Date.parse(given.expiresAt) : Number.NaN;
		if (!(parsed > 0)) {
			return { ok: false, error: "expiresAt must be an ISO time, or null." };
		}
		expiresAt = parsed;
	}
	return { ok: true, state: { repo, basic, allowPush: given.allowPush, expiresAt } };
}


// What GET /admin/github answers: never the credential.
export function githubStateView(state: GithubState | null | undefined): { repo: string | null; allowPush: boolean; expiresAt: string | null; loaded: boolean } {
	if (!state) {
		return { repo: null, allowPush: false, expiresAt: null, loaded: false };
	}
	return { repo: state.repo, allowPush: state.allowPush, expiresAt: state.expiresAt === null ? null : new Date(state.expiresAt).toISOString(), loaded: true };
}


// GitHub's reply on the route, as the agent gets it:
//   a redirect: not passed (a 502 that says so). GitHub redirects a git URL
//     when the repository was renamed or moved; following it would mean a
//     repository name the app did not give, and a Location pointing at
//     github.com would send git past the route (to a tunnel that is refused).
//     The fix is the app's repository name, so the message says that.
//   401 / 403: a plain 502 saying GitHub refused the app's credential (or,
//     with none, anonymous access), with no WWW-Authenticate, so git inside
//     does not ask for a password.
//   anything else: passed, without cookies, challenges or Location.
export function githubResponse(status: number, headers: Record<string, string | string[] | number | undefined>, state: GithubState | null | undefined): { action: "respond"; status: number; body: string } | { action: "pass"; status: number; headers: Record<string, string | string[] | number> } {
	const repo = state ? state.repo : "the repository";
	if (status >= 300 && status < 400) {
		return { action: "respond", status: 502, body: `GitHub answered ${status} (a redirect) for ${repo}; the sandbox proxy follows no redirects. If the repository was renamed or moved, change the site's repository in the app.\n` };
	}
	if (status === 401 || status === 403) {
		const body = state && state.basic
			? `GitHub refused the app's GitHub credential for ${repo} (HTTP ${status}). Check that the GitHub App is installed on the repository with Contents: Read and write (or that GITHUB_TOKEN_FOR_SANDBOXES can reach it).\n`
			: `GitHub refused anonymous access to ${repo} (HTTP ${status}): no GitHub credential is set in the app (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, or GITHUB_TOKEN_FOR_SANDBOXES), so only a public repository can be read.\n`;
		return { action: "respond", status: 502, body };
	}
	const passed = responseHeaders(headers);
	const out: Record<string, string | string[] | number> = {};
	for (const name of Object.keys(passed)) {
		if (SCRIPT_CONFIG.githubDropResponseHeaders.indexOf(name) === -1) {
			out[name] = passed[name];
		}
	}
	return { action: "pass", status, headers: out };
}


export function handle(request: ProxyRequest, settings: ProxySettings): ProxyDecision {


	const method = String(request.method || "").toUpperCase();
	const url = String(request.url || "");
	const headers = lowerHeaders(request.headers);


	// ==== HTTPS tunnels, to the allow-list only ====
	if (method === "CONNECT") {
		return decideConnect(url, headers, settings.token);
	}


	// ==== Not a forward proxy for anything else ====
	if (url.charAt(0) !== "/" || url.charAt(1) === "/") {
		return refuse(400, "Refused request target: only a path starting with a single / is accepted (no absolute URLs, no //).");
	}


	const queryAt = url.indexOf("?");
	const path = queryAt === -1 ? url : url.slice(0, queryAt);
	const query = queryAt === -1 ? "" : url.slice(queryAt);


	// ==== Health, no token ====
	if (path === SCRIPT_CONFIG.healthPath) {
		return method === "GET" ? { action: "respond", status: 200, body: "ok" } : refuse(405, "Only GET /healthz.");
	}


	// ==== The GitHub route (its own token check: git sends Basic) ====
	if (path.indexOf(SCRIPT_CONFIG.githubPrefix) === 0) {
		return decideGithub(method, path, query, headers, settings);
	}


	// ==== Everything else needs the token ====
	if (!tokenMatches(headers, settings.token)) {
		return refuse(401, "Missing or wrong sandbox token (send it as x-api-key or Authorization: Bearer).");
	}


	// ==== The host app ====
	if (path.indexOf(SCRIPT_CONFIG.hostPrefix) === 0) {
		const rest = path.slice(SCRIPT_CONFIG.hostPrefix.length - 1);
		if (method !== "GET" && method !== "POST") {
			return refuse(405, `Only GET and POST are forwarded to the host app, not ${shown(method)}.`);
		}
		if (!safeHostPath(rest)) {
			return refuse(400, `Refused host app path ${shown(path)}: it may not contain .., a backslash or control characters, or start with //.`);
		}
		if (rest.indexOf(SCRIPT_CONFIG.hostAllowedPrefix) !== 0) {
			return refuse(403, `Blocked by the sandbox proxy: ${shown(path)} is not under ${SCRIPT_CONFIG.hostPrefix.slice(0, -1)}${SCRIPT_CONFIG.hostAllowedPrefix}, the only part of the host app it forwards to.`);
		}
		return { action: "forward", upstream: "host", method, path: rest + query, headers: hostHeaders(headers, settings.token) };
	}


	// ==== The model endpoints ====
	if (method === "POST" && SCRIPT_CONFIG.allowedPaths.indexOf(path) !== -1) {
		return { action: "forward", upstream: "anthropic", method, path: path + query, headers: anthropicHeaders(headers, settings.key) };
	}


	return refuse(403, `Blocked by the sandbox proxy: ${shown(method)} ${shown(path)} is not a model endpoint it forwards (only POST ${SCRIPT_CONFIG.allowedPaths.join(", POST ")}).`);


}


// The upstream's response headers, as passed back to the agent.
export function responseHeaders(headers: Record<string, string | string[] | number | undefined>): Record<string, string | string[] | number> {
	const source = headers || {};
	const listed = connectionListed(lowerHeaders(source as ProxyRequest["headers"]));
	const out: Record<string, string | string[] | number> = {};
	for (const name of Object.keys(source)) {
		const lower = name.toLowerCase();
		const value = source[name];
		if (value === undefined) {
			continue;
		}
		if (SCRIPT_CONFIG.hopByHop.indexOf(lower) !== -1 || listed.indexOf(lower) !== -1 || SCRIPT_CONFIG.dropResponseHeaders.indexOf(lower) !== -1) {
			continue;
		}
		out[lower] = value;
	}
	return out;
}






////////////////////////////////////////////////////////////////////////////
// The script
////////////////////////////////////////////////////////////////////////////
// Three parts joined: the imports, the pure part (CONFIG as JSON, then the
// decision written again in plain JS: keep it line for line with the TS
// above), and the server. The test evaluates only what lies between the
// markers.


export const PURE_BEGIN = "// ---- pure part: begin ----";
export const PURE_END = "// ---- pure part: end ----";


const SCRIPT_HEAD = String.raw`
// The sandbox model-key proxy. Written by services/harness/providers/docker/
// proxy.ts; edit it there, not here.
import http from "node:http";
import https from "node:https";
import net from "node:net";

`;


const SCRIPT_PURE = String.raw`
function lowerHeaders(headers) {
  const out = {};
  const source = headers || {};
  for (const name of Object.keys(source)) {
    const value = source[name];
    if (value === undefined) {
      continue;
    }
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return out;
}

function sameSecret(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || expected.length === 0) {
    return false;
  }
  let diff = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) {
    diff |= (given.charCodeAt(i) | 0) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function tokenMatches(headers, token) {
  const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(headers["authorization"] || "");
  const byKey = sameSecret(headers["x-api-key"] || "", token);
  const byBearer = sameSecret(bearer ? bearer[1] : "", token);
  return byKey || byBearer;
}

const BASE64_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64Ascii(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i) & 255;
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) & 255 : -1;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) & 255 : -1;
    const n = (a << 16) | ((b < 0 ? 0 : b) << 8) | (c < 0 ? 0 : c);
    out += BASE64_DIGITS.charAt((n >> 18) & 63) + BASE64_DIGITS.charAt((n >> 12) & 63);
    out += (b < 0 ? "=" : BASE64_DIGITS.charAt((n >> 6) & 63)) + (c < 0 ? "=" : BASE64_DIGITS.charAt(n & 63));
  }
  return out;
}

function proxyTokenMatches(headers, token) {
  const value = headers["proxy-authorization"] || "";
  const basic = /^Basic[ \t]+([A-Za-z0-9+/=]+)[ \t]*$/i.exec(value);
  const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(value);
  const expectedBasic = token ? base64Ascii(CONFIG.egressUser + ":" + token) : "";
  const byBasic = sameSecret(basic ? basic[1] : "", expectedBasic);
  const byBearer = sameSecret(bearer ? bearer[1] : "", token);
  return byBasic || byBearer;
}

function decideConnect(authority, headers, token) {
  if (!proxyTokenMatches(headers, token)) {
    return {
      action: "respond",
      status: 407,
      body: "Missing or wrong sandbox token on CONNECT (send it as Proxy-Authorization: Basic " + CONFIG.egressUser + ":<token>, or Bearer <token>).\n",
      headers: { "proxy-authenticate": CONFIG.proxyAuthenticate },
    };
  }
  const target = /^([a-z0-9.-]{1,253}):([0-9]{1,5})$/.exec(authority);
  if (!target) {
    return refuse(403, "Blocked by the sandbox proxy: CONNECT " + shown(authority) + " is not <host>:" + CONFIG.egressPort + " with a lower-case host name.");
  }
  const host = target[1];
  const port = Number(target[2]);
  if (host === CONFIG.anthropicHost) {
    return refuse(403, "Blocked by the sandbox proxy: no tunnel to " + host + "; model calls go only through ANTHROPIC_BASE_URL.");
  }
  if (/^[0-9.]+$/.test(host)) {
    return refuse(403, "Blocked by the sandbox proxy: CONNECT to an IP address (" + host + ") is refused; only host names on its allow-list.");
  }
  if (port !== CONFIG.egressPort) {
    return refuse(403, "Blocked by the sandbox proxy: CONNECT to " + host + " port " + port + " is refused; only port " + CONFIG.egressPort + ".");
  }
  if (host === CONFIG.githubHost || host === "codeload." + CONFIG.githubHost) {
    return refuse(403, "Blocked by the sandbox proxy: no tunnel to " + host + ". git reaches the site's own repository through the proxy's GitHub route (http://<proxy>:" + CONFIG.port + CONFIG.githubPrefix + "<org>/<repo>.git, which git's https://github.com/ URLs are rewritten to); nothing else on GitHub is reachable.");
  }
  if (CONFIG.egressHosts.indexOf(host) === -1) {
    return refuse(403, "Blocked by the sandbox proxy: " + host + " is not on its allow-list (EGRESS_ALLOWED_HOSTS in providers/docker/proxy.ts: " + CONFIG.egressHosts.join(", ") + ").");
  }
  return { action: "tunnel", host: host, port: port };
}

function connectionListed(headers) {
  return (headers["connection"] || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
}

function anthropicHeaders(headers, key) {
  const listed = connectionListed(headers);
  const out = {};
  for (const name of Object.keys(headers)) {
    if (listed.indexOf(name) !== -1) {
      continue;
    }
    if (name.indexOf("anthropic-") === 0 || CONFIG.keepHeaders.indexOf(name) !== -1) {
      out[name] = headers[name];
    }
  }
  out["x-api-key"] = key;
  return out;
}

function hostHeaders(headers, token) {
  const hop = CONFIG.hopByHop.concat(connectionListed(headers));
  const out = {};
  for (const name of Object.keys(headers)) {
    if (hop.indexOf(name) !== -1) {
      continue;
    }
    if (name === "authorization") {
      const bearer = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(headers[name]);
      if (!sameSecret(bearer ? bearer[1] : "", token)) {
        out[name] = headers[name];
      }
      continue;
    }
    if (CONFIG.dropHeaders.indexOf(name) === -1) {
      out[name] = headers[name];
    }
  }
  return out;
}

function safeHostPath(rest) {
  if (rest.charAt(0) !== "/" || rest.charAt(1) === "/") {
    return false;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rest);
  } catch (error) {
    return false;
  }
  if (rest.indexOf("..") !== -1 || decoded.indexOf("..") !== -1) {
    return false;
  }
  if (decoded.indexOf("\\") !== -1 || decoded.charAt(1) === "/") {
    return false;
  }
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code < 32 || code === 127) {
      return false;
    }
  }
  return true;
}

function shown(text) {
  return String(text).replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
}

function refuse(status, message) {
  return { action: "respond", status: status, body: message + "\n" };
}

function githubTokenMatches(headers, token) {
  const basic = /^Basic[ \t]+([A-Za-z0-9+/=]+)[ \t]*$/i.exec(headers["authorization"] || "");
  const expectedBasic = token ? base64Ascii(CONFIG.egressUser + ":" + token) : "";
  const byBasic = sameSecret(basic ? basic[1] : "", expectedBasic);
  return byBasic || tokenMatches(headers, token);
}

function githubHeaders(headers, basic) {
  const out = {};
  for (const name of Object.keys(headers)) {
    if (CONFIG.githubKeepHeaders.indexOf(name) !== -1) {
      out[name] = headers[name];
    }
  }
  if (basic) {
    out["authorization"] = "Basic " + basic;
  }
  return out;
}

function notGit(path, why) {
  return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + " is not a git endpoint it forwards (" + why + "). Only GET info/refs?service=git-upload-pack|git-receive-pack, POST git-upload-pack and POST git-receive-pack of the site's repository pass.");
}

function decideGithub(method, path, query, headers, settings) {
  if (!githubTokenMatches(headers, settings.token)) {
    return {
      action: "respond",
      status: 401,
      body: "Missing or wrong sandbox token on the GitHub route (git sends it from its rewritten URL as Basic " + CONFIG.egressUser + ":<token>).\n",
      headers: { "www-authenticate": CONFIG.wwwAuthenticate },
    };
  }

  if (path.indexOf("%") !== -1 || path.indexOf("..") !== -1 || path.indexOf("//") !== -1 || path.indexOf("\\") !== -1) {
    return notGit(path, "encoded characters, \"..\", \"//\" and backslashes are refused");
  }
  const found = /^\/github\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.([A-Za-z]{3})\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(path);
  if (!found || found[3].toLowerCase() !== "git") {
    return notGit(path, "not <org>/<repo>.git/ followed by a smart-HTTP endpoint");
  }
  const named = found[1] + "/" + found[2];
  const endpoint = found[4];
  let service = "";
  if (endpoint === CONFIG.gitInfoRefs) {
    if (method !== "GET") {
      return notGit(path, "info/refs is GET only");
    }
    if (query === "?service=" + CONFIG.gitUploadPack) {
      service = CONFIG.gitUploadPack;
    } else if (query === "?service=" + CONFIG.gitReceivePack) {
      service = CONFIG.gitReceivePack;
    } else {
      return notGit(path, "info/refs needs ?service=git-upload-pack or ?service=git-receive-pack and nothing else");
    }
  } else {
    if (method !== "POST" || query !== "") {
      return notGit(path, endpoint + " is POST only, with no query");
    }
    service = endpoint;
  }

  const state = settings.github;
  if (!state) {
    return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + ": no GitHub credential is loaded in the proxy yet (the app hands it one each time the site is opened; open the site again).");
  }
  if (named.toLowerCase() !== state.repo.toLowerCase()) {
    return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + ": wrong repository; only " + state.repo + " is reachable from this sandbox.");
  }
  const now = typeof settings.now === "number" ? settings.now : 0;
  if (state.expiresAt !== null && now >= state.expiresAt) {
    return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + ": the GitHub credential expired; the app renews it when the site is opened, on the editor's heartbeat and around a Publish. Open the site again.");
  }
  if (service === CONFIG.gitReceivePack) {
    if (!state.basic) {
      return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + ": push refused; no GitHub credential is set in the app (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, or GITHUB_TOKEN_FOR_SANDBOXES).");
    }
    if (!state.allowPush) {
      return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + ": push not allowed; the site's repository can only be pushed to during a Publish.");
    }
  }

  return { action: "forward", upstream: "github", method: method, path: "/" + state.repo + ".git/" + endpoint + query, headers: githubHeaders(headers, state.basic) };
}

function isLoopback(address) {
  const text = String(address || "");
  return text === "127.0.0.1" || text === "::1" || text === "::ffff:127.0.0.1";
}

function adminAllowed(remoteAddress, headers, secret) {
  const given = lowerHeaders(headers)[CONFIG.adminSecretHeader] || "";
  const bySecret = sameSecret(given, secret);
  return isLoopback(remoteAddress) && bySecret;
}

function parseGithubState(text) {
  let body;
  try {
    body = JSON.parse(String(text));
  } catch (error) {
    return { ok: false, error: "The body is not JSON." };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "The body is not a JSON object." };
  }
  const given = body;
  const repo = given.repo;
  if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.indexOf("..") !== -1) {
    return { ok: false, error: "repo must be \"<org>/<repo>\"." };
  }
  const basic = given.basic;
  if (typeof basic !== "string" || (basic !== "" && !/^[A-Za-z0-9+/]+={0,2}$/.test(basic))) {
    return { ok: false, error: "basic must be base64 text, or \"\" for none." };
  }
  if (typeof given.allowPush !== "boolean") {
    return { ok: false, error: "allowPush must be true or false." };
  }
  let expiresAt = null;
  if (given.expiresAt !== null && given.expiresAt !== undefined) {
    const parsed = typeof given.expiresAt === "string" ? Date.parse(given.expiresAt) : Number.NaN;
    if (!(parsed > 0)) {
      return { ok: false, error: "expiresAt must be an ISO time, or null." };
    }
    expiresAt = parsed;
  }
  return { ok: true, state: { repo: repo, basic: basic, allowPush: given.allowPush, expiresAt: expiresAt } };
}

function githubStateView(state) {
  if (!state) {
    return { repo: null, allowPush: false, expiresAt: null, loaded: false };
  }
  return { repo: state.repo, allowPush: state.allowPush, expiresAt: state.expiresAt === null ? null : new Date(state.expiresAt).toISOString(), loaded: true };
}

function githubResponse(status, headers, state) {
  const repo = state ? state.repo : "the repository";
  if (status >= 300 && status < 400) {
    return { action: "respond", status: 502, body: "GitHub answered " + status + " (a redirect) for " + repo + "; the sandbox proxy follows no redirects. If the repository was renamed or moved, change the site's repository in the app.\n" };
  }
  if (status === 401 || status === 403) {
    const body = state && state.basic
      ? "GitHub refused the app's GitHub credential for " + repo + " (HTTP " + status + "). Check that the GitHub App is installed on the repository with Contents: Read and write (or that GITHUB_TOKEN_FOR_SANDBOXES can reach it).\n"
      : "GitHub refused anonymous access to " + repo + " (HTTP " + status + "): no GitHub credential is set in the app (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, or GITHUB_TOKEN_FOR_SANDBOXES), so only a public repository can be read.\n";
    return { action: "respond", status: 502, body: body };
  }
  const passed = responseHeaders(headers);
  const out = {};
  for (const name of Object.keys(passed)) {
    if (CONFIG.githubDropResponseHeaders.indexOf(name) === -1) {
      out[name] = passed[name];
    }
  }
  return { action: "pass", status: status, headers: out };
}

function decide(request, settings) {
  const method = String(request.method || "").toUpperCase();
  const url = String(request.url || "");
  const headers = lowerHeaders(request.headers);

  if (method === "CONNECT") {
    return decideConnect(url, headers, settings.token);
  }
  if (url.charAt(0) !== "/" || url.charAt(1) === "/") {
    return refuse(400, "Refused request target: only a path starting with a single / is accepted (no absolute URLs, no //).");
  }

  const queryAt = url.indexOf("?");
  const path = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? "" : url.slice(queryAt);

  if (path === CONFIG.healthPath) {
    return method === "GET" ? { action: "respond", status: 200, body: "ok" } : refuse(405, "Only GET /healthz.");
  }

  if (path.indexOf(CONFIG.githubPrefix) === 0) {
    return decideGithub(method, path, query, headers, settings);
  }

  if (!tokenMatches(headers, settings.token)) {
    return refuse(401, "Missing or wrong sandbox token (send it as x-api-key or Authorization: Bearer).");
  }

  if (path.indexOf(CONFIG.hostPrefix) === 0) {
    const rest = path.slice(CONFIG.hostPrefix.length - 1);
    if (method !== "GET" && method !== "POST") {
      return refuse(405, "Only GET and POST are forwarded to the host app, not " + shown(method) + ".");
    }
    if (!safeHostPath(rest)) {
      return refuse(400, "Refused host app path " + shown(path) + ": it may not contain .., a backslash or control characters, or start with //.");
    }
    if (rest.indexOf(CONFIG.hostAllowedPrefix) !== 0) {
      return refuse(403, "Blocked by the sandbox proxy: " + shown(path) + " is not under " + CONFIG.hostPrefix.slice(0, -1) + CONFIG.hostAllowedPrefix + ", the only part of the host app it forwards to.");
    }
    return { action: "forward", upstream: "host", method: method, path: rest + query, headers: hostHeaders(headers, settings.token) };
  }

  if (method === "POST" && CONFIG.allowedPaths.indexOf(path) !== -1) {
    return { action: "forward", upstream: "anthropic", method: method, path: path + query, headers: anthropicHeaders(headers, settings.key) };
  }

  return refuse(403, "Blocked by the sandbox proxy: " + shown(method) + " " + shown(path) + " is not a model endpoint it forwards (only POST " + CONFIG.allowedPaths.join(", POST ") + ").");
}

function responseHeaders(headers) {
  const source = headers || {};
  const listed = connectionListed(lowerHeaders(source));
  const out = {};
  for (const name of Object.keys(source)) {
    const lower = name.toLowerCase();
    const value = source[name];
    if (value === undefined) {
      continue;
    }
    if (CONFIG.hopByHop.indexOf(lower) !== -1 || listed.indexOf(lower) !== -1 || CONFIG.dropResponseHeaders.indexOf(lower) !== -1) {
      continue;
    }
    out[lower] = value;
  }
  return out;
}
`;


const SCRIPT_SERVER = String.raw`

// ---- Settings, from the environment. Values are never printed. ----

const KEY = process.env[CONFIG.keyEnv] || "";
const TOKEN = process.env[CONFIG.tokenEnv] || "";
if (!KEY) {
  console.error("harness-proxy: " + CONFIG.keyEnv + " is empty; not starting.");
  process.exit(1);
}
if (!TOKEN) {
  console.error("harness-proxy: " + CONFIG.tokenEnv + " is empty; not starting.");
  process.exit(1);
}

const HOST_PORT_TEXT = process.env[CONFIG.hostPortEnv] || "";
const HOST_PORT = /^[0-9]{1,5}$/.test(HOST_PORT_TEXT) && Number(HOST_PORT_TEXT) >= 1 && Number(HOST_PORT_TEXT) <= 65535 ? Number(HOST_PORT_TEXT) : 0;

// Test-only (see proxy.ts). The provider never sets these.
const TEST_UPSTREAM = process.env[CONFIG.testUpstreamEnv] || "";
const TEST_PORT = process.env[CONFIG.testPortEnv];
const ANTHROPIC = new URL(TEST_UPSTREAM || CONFIG.anthropicOrigin);
if (TEST_UPSTREAM) {
  console.log("harness-proxy: TEST upstream in use (" + CONFIG.testUpstreamEnv + "); never in a real sandbox.");
}
const LISTEN_HOST = TEST_PORT !== undefined ? "127.0.0.1" : "0.0.0.0";
const LISTEN_PORT = TEST_PORT !== undefined ? Number(TEST_PORT) : CONFIG.port;

const TEST_TUNNEL_TEXT = process.env[CONFIG.testTunnelEnv] || "";
const TEST_TUNNEL_FOUND = /^([0-9.]+):([0-9]{1,5})$/.exec(TEST_TUNNEL_TEXT);
const TEST_TUNNEL = TEST_TUNNEL_FOUND ? { host: TEST_TUNNEL_FOUND[1], port: Number(TEST_TUNNEL_FOUND[2]) } : null;
if (TEST_TUNNEL) {
  console.log("harness-proxy: TEST tunnel target in use (" + CONFIG.testTunnelEnv + "); never in a real sandbox.");
}
const TEST_GITHUB = process.env[CONFIG.testGithubEnv] || "";
const GITHUB = new URL(TEST_GITHUB || CONFIG.githubOrigin);
if (TEST_GITHUB) {
  console.log("harness-proxy: TEST GitHub in use (" + CONFIG.testGithubEnv + "); never in a real sandbox.");
}

// The admin secret. Without one the admin endpoint refuses everything, so
// no GitHub credential can be loaded and the GitHub route answers 403.
const ADMIN_SECRET = process.env[CONFIG.adminSecretEnv] || "";
if (!ADMIN_SECRET) {
  console.log("harness-proxy: " + CONFIG.adminSecretEnv + " is empty; the admin endpoint is off, so the GitHub route has no credential.");
}

// The GitHub route's state (repo, credential, push allowed, expiry), set
// only by the admin endpoint. In memory only: a restarted proxy starts with
// none, and the provider hands it one again. Never printed.
let GITHUB_STATE = null;

// The forwarded ports and where they go. A bad value stops the proxy: the
// provider sets these, so a mistake is the provider's to fix, not to guess.
const AGENT = process.env[CONFIG.agentEnv] || "";
const FORWARD_PORTS = [];
for (const part of (process.env[CONFIG.forwardPortsEnv] || "").split(",")) {
  const text = part.trim();
  if (text === "") {
    continue;
  }
  const port = /^[0-9]{1,5}$/.test(text) ? Number(text) : 0;
  if (port < 1 || port > 65535) {
    console.error("harness-proxy: " + CONFIG.forwardPortsEnv + " has " + JSON.stringify(shown(text)) + ", not a port; not starting.");
    process.exit(1);
  }
  if (port === CONFIG.port) {
    console.error("harness-proxy: " + CONFIG.forwardPortsEnv + " names " + port + ", the proxy's own port; a forwarded port may not be it. Not starting.");
    process.exit(1);
  }
  if (FORWARD_PORTS.indexOf(port) !== -1) {
    console.error("harness-proxy: " + CONFIG.forwardPortsEnv + " names " + port + " twice; not starting.");
    process.exit(1);
  }
  FORWARD_PORTS.push(port);
}
if (FORWARD_PORTS.length > 0 && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(AGENT)) {
  console.error("harness-proxy: " + CONFIG.agentEnv + " is not a container name, so the forwarded ports have nowhere to go; not starting.");
  process.exit(1);
}


// ---- Helpers ----

// One line per request: method, path (no query), status, time. Never headers,
// bodies, the key or the token.
function logLine(method, url, status, ms) {
  const path = String(url || "").split("?")[0];
  console.log(new Date().toISOString() + " " + shown(method || "-") + " " + shown(path || "-") + " " + status + " " + ms + "ms");
}

// extra: the decision's own header constants (a challenge), or a content-type.
function send(res, status, body, close, extra) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const headers = { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(body) };
  for (const name of Object.keys(extra || {})) {
    headers[name] = extra[name];
  }
  if (close) {
    headers["connection"] = "close";
  }
  res.writeHead(status, headers);
  res.end(body);
}

const STATUS_TEXT = { 400: "Bad Request", 403: "Forbidden", 405: "Method Not Allowed", 407: "Proxy Authentication Required", 502: "Bad Gateway", 503: "Service Unavailable" };


// ---- The admin endpoint: loopback with the admin secret only ----
// POST loads the GitHub route's state from a JSON body; GET (and a POST's
// answer) shows it without the credential. Nothing of the body is logged:
// the request's log line is its method, path and status, as for any other.
function handleAdmin(req, res) {
  if (!ADMIN_SECRET || !adminAllowed(req.socket.remoteAddress, req.headers, ADMIN_SECRET)) {
    req.resume();
    send(res, 403, "The admin endpoint answers only inside the proxy container, with its admin secret.\n");
    return;
  }
  const json = { "content-type": "application/json" };
  if (req.method === "GET") {
    req.resume();
    send(res, 200, JSON.stringify(githubStateView(GITHUB_STATE)), false, json);
    return;
  }
  if (req.method !== "POST") {
    req.resume();
    send(res, 405, "Only GET and POST " + CONFIG.adminPath + ".\n");
    return;
  }
  const chunks = [];
  let size = 0;
  let over = false;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > CONFIG.adminMaxBodyBytes) {
      over = true;
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (over) {
      send(res, 413, "Admin body over " + CONFIG.adminMaxBodyBytes + " bytes.\n");
      return;
    }
    const parsed = parseGithubState(Buffer.concat(chunks).toString("utf8"));
    if (!parsed.ok) {
      send(res, 400, parsed.error + "\n");
      return;
    }
    GITHUB_STATE = parsed.state;
    send(res, 200, JSON.stringify(githubStateView(GITHUB_STATE)), false, json);
  });
}

// A reply on a raw socket (CONNECT and upgrade have no response object),
// then the socket is closed. Header values are the decision's own constants.
function rawReply(socket, status, body, extra) {
  const headers = extra || {};
  let head = "HTTP/1.1 " + status + " " + (STATUS_TEXT[status] || "Error") + "\r\n";
  for (const name of Object.keys(headers)) {
    head += name + ": " + headers[name] + "\r\n";
  }
  head += "Content-Type: text/plain; charset=utf-8\r\nContent-Length: " + Buffer.byteLength(body) + "\r\nConnection: close\r\n\r\n";
  if (socket.writable) {
    socket.end(head + body);
  } else {
    socket.destroy();
  }
}

// Pipes two sockets both ways, with half-close carried across (one side's
// end ends the other's writing; the other direction keeps going). Bytes are
// only counted, never looked at. An error on either side ends both. done()
// is called once, when both have closed.
function splice(a, b, countAtoB, countBtoA, done) {
  let closed = 0;
  let finished = false;
  const finish = () => {
    closed += 1;
    if (closed === 2 && !finished) {
      finished = true;
      done();
    }
  };
  const fail = () => {
    a.destroy();
    b.destroy();
  };
  a.pipe(b);
  b.pipe(a);
  a.on("data", (chunk) => countAtoB(chunk.length));
  b.on("data", (chunk) => countBtoA(chunk.length));
  a.on("error", fail);
  b.on("error", fail);
  // One side fully closed: the other gets its end, and is cut off if it
  // has not closed in a little while.
  const closeOther = (other) => () => {
    finish();
    if (!other.destroyed) {
      other.end();
      setTimeout(() => other.destroy(), 10000).unref();
    }
  };
  a.on("close", closeOther(b));
  b.on("close", closeOther(a));
}


// ---- The server ----

const server = http.createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
  const started = Date.now();
  res.on("close", () => logLine(req.method, req.url, res.statusCode, Date.now() - started));

  if (String(req.url || "").split("?")[0] === CONFIG.adminPath) {
    handleAdmin(req, res);
    return;
  }

  // The state as it was when the request was decided; a later admin POST
  // does not change a request already on its way.
  const github = GITHUB_STATE;
  const decision = decide({ method: req.method, url: req.url, headers: req.headers }, { key: KEY, token: TOKEN, github: github, now: Date.now() });
  if (decision.action === "respond") {
    req.resume();
    send(res, decision.status, decision.body, false, decision.headers);
    return;
  }

  // git packs are streamed and may be large; every other body keeps the
  // model path's cap.
  const isGit = decision.upstream === "github";
  const maxBody = isGit ? CONFIG.githubMaxBodyBytes : decision.upstream === "host" ? CONFIG.hostMaxBodyBytes : CONFIG.maxBodyBytes;
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > maxBody) {
    req.resume();
    send(res, 413, "Request body over " + maxBody + " bytes.\n", true);
    return;
  }

  // The server's own body limit is the long one git needs
  // (gitRequestTimeoutMs); any other request keeps requestTimeoutMs.
  if (!isGit) {
    const bodyTimer = setTimeout(() => {
      if (!req.complete) {
        req.destroy();
      }
    }, CONFIG.requestTimeoutMs);
    req.on("end", () => clearTimeout(bodyTimer));
    req.on("close", () => clearTimeout(bodyTimer));
  }

  let target;
  if (isGit) {
    const secure = GITHUB.protocol === "https:";
    target = {
      client: secure ? https : http,
      hostname: GITHUB.hostname,
      port: GITHUB.port ? Number(GITHUB.port) : (secure ? 443 : 80),
      path: GITHUB.pathname.replace(/\/$/, "") + decision.path,
    };
  } else if (decision.upstream === "anthropic") {
    const secure = ANTHROPIC.protocol === "https:";
    target = {
      client: secure ? https : http,
      hostname: ANTHROPIC.hostname,
      port: ANTHROPIC.port ? Number(ANTHROPIC.port) : (secure ? 443 : 80),
      path: ANTHROPIC.pathname.replace(/\/$/, "") + decision.path,
    };
  } else {
    if (!HOST_PORT) {
      req.resume();
      send(res, 503, "The host app's port (" + CONFIG.hostPortEnv + ") is not set in the proxy.\n");
      return;
    }
    target = { client: http, hostname: CONFIG.hostName, port: HOST_PORT, path: decision.path };
  }

  const upstream = target.client.request({
    hostname: target.hostname,
    port: target.port,
    path: target.path,
    method: decision.method,
    headers: decision.headers,
    timeout: CONFIG.upstreamIdleMs,
  }, (reply) => {
    if (isGit) {
      const verdict = githubResponse(reply.statusCode || 502, reply.headers, github);
      if (verdict.action === "respond") {
        reply.resume();
        send(res, verdict.status, verdict.body);
        return;
      }
      res.writeHead(verdict.status, verdict.headers);
    } else {
      res.writeHead(reply.statusCode || 502, responseHeaders(reply.headers));
    }
    // Send the status and headers now: a model reply is a stream of events.
    res.flushHeaders();
    reply.on("error", () => res.destroy());
    reply.on("aborted", () => res.destroy());
    reply.pipe(res);
  });

  upstream.on("timeout", () => upstream.destroy(new Error("upstream idle")));
  upstream.on("error", (error) => {
    send(res, 502, "The proxy could not reach the " + decision.upstream + " upstream (" + shown(error && error.code ? error.code : "error") + ").\n");
  });

  // The agent went away: stop the upstream too.
  res.on("close", () => {
    if (!res.writableFinished) {
      upstream.destroy();
    }
  });

  // Counted as it streams, never held.
  let received = 0;
  req.on("data", (chunk) => {
    received += chunk.length;
    if (received > maxBody) {
      req.unpipe(upstream);
      upstream.destroy();
      req.resume();
      send(res, 413, "Request body over " + maxBody + " bytes.\n", true);
    }
  });
  req.on("aborted", () => upstream.destroy());
  req.pipe(upstream);
});

server.headersTimeout = CONFIG.headersTimeoutMs;
server.requestTimeout = CONFIG.gitRequestTimeoutMs;

// ---- HTTPS tunnels: CONNECT <host>:443, the allow-list only ----

// One line per tunnel: the host, allowed or denied, bytes each way, time.
// Never headers, the token or anything carried.
function tunnelLog(host, verdict, up, down, ms) {
  console.log(new Date().toISOString() + " CONNECT " + shown(host || "-") + " " + verdict + " up=" + up + " down=" + down + " " + ms + "ms");
}

let openTunnels = 0;

server.on("connect", (req, socket, head) => {
  const started = Date.now();
  socket.on("error", () => socket.destroy());
  const decision = decide({ method: "CONNECT", url: req.url, headers: req.headers }, { key: KEY, token: TOKEN });
  if (decision.action !== "tunnel") {
    const status = decision.action === "respond" ? decision.status : 400;
    const body = decision.action === "respond" ? decision.body : "Refused.\n";
    rawReply(socket, status, body, decision.action === "respond" ? decision.headers : undefined);
    tunnelLog(String(req.url || "").split(":")[0], "denied " + status, 0, 0, Date.now() - started);
    return;
  }
  if (openTunnels >= CONFIG.maxTunnels) {
    rawReply(socket, 503, "Too many open tunnels (" + CONFIG.maxTunnels + ") through the sandbox proxy.\n");
    tunnelLog(decision.host, "denied 503", 0, 0, Date.now() - started);
    return;
  }
  openTunnels += 1;

  let up = 0;
  let down = 0;
  let connected = false;
  let ended = false;
  const end = (verdict) => {
    if (ended) {
      return;
    }
    ended = true;
    openTunnels -= 1;
    tunnelLog(decision.host, verdict, up, down, Date.now() - started);
  };

  const target = TEST_TUNNEL || { host: decision.host, port: decision.port };
  const upstream = net.connect({ host: target.host, port: target.port, allowHalfOpen: true });
  upstream.setTimeout(CONFIG.upstreamIdleMs, () => upstream.destroy());
  socket.setTimeout(CONFIG.upstreamIdleMs, () => socket.destroy());
  upstream.on("error", (error) => {
    if (!connected) {
      rawReply(socket, 502, "The sandbox proxy could not reach " + decision.host + " (" + shown(error && error.code ? error.code : "error") + ").\n");
      end("allowed, unreachable");
    }
  });
  socket.on("close", () => {
    if (!connected) {
      upstream.destroy();
      end("allowed, client gone");
    }
  });
  upstream.on("connect", () => {
    connected = true;
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length > 0) {
      up += head.length;
      upstream.write(head);
    }
    splice(socket, upstream, (n) => { up += n; }, (n) => { down += n; }, () => end("allowed"));
  });
});

// No protocol switches.
server.on("upgrade", (req, socket) => {
  logLine(req.method, req.url, 400, 0);
  socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
});
server.on("clientError", (error, socket) => {
  if (socket.writable) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  } else {
    socket.destroy();
  }
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  const address = server.address();
  console.log("harness-proxy listening on " + LISTEN_HOST + ":" + (address && typeof address === "object" ? address.port : LISTEN_PORT));
});


// ---- Forwarded ports: <this container>:<port> -> <agent>:<port> ----
// No token here, on purpose: this path only carries traffic coming IN from
// this machine's loopback (the provider publishes these ports on 127.0.0.1
// only), the same as a port published from the agent container would. It
// is never a way out: it only ever connects to the agent container. Raw
// TCP, so the preview's websockets (HMR) pass too; nothing is read or logged.

for (const port of FORWARD_PORTS) {
  const forward = net.createServer({ allowHalfOpen: true }, (client) => {
    client.on("error", () => client.destroy());
    let connected = false;
    const upstream = net.connect({ host: AGENT, port: port, allowHalfOpen: true });
    // The agent's server is not up yet (connection refused), or the name
    // does not resolve: close the client, quietly.
    upstream.on("error", () => {
      if (!connected) {
        client.destroy();
      }
    });
    client.on("close", () => {
      if (!connected) {
        upstream.destroy();
      }
    });
    upstream.on("connect", () => {
      connected = true;
      splice(client, upstream, () => {}, () => {}, () => {});
    });
  });
  forward.maxConnections = CONFIG.maxForwardConnections;
  forward.on("error", (error) => {
    console.error("harness-proxy: cannot listen for forwarded port " + port + " (" + shown(error && error.code ? error.code : "error") + "); stopping.");
    process.exit(1);
  });
  forward.listen(TEST_PORT !== undefined ? 0 : port, LISTEN_HOST, () => {
    const address = forward.address();
    console.log("harness-proxy forwarding " + LISTEN_HOST + ":" + (address && typeof address === "object" ? address.port : port) + " -> " + AGENT + ":" + port);
  });
}
`;


export const PROXY_SCRIPT: string =
	SCRIPT_HEAD.trimStart()
	+ PURE_BEGIN + "\n"
	+ `const CONFIG = ${JSON.stringify(SCRIPT_CONFIG)};\n`
	+ SCRIPT_PURE
	+ PURE_END + "\n"
	+ SCRIPT_SERVER;






////////////////////////////////////////////////////////////////////////////
// The admin client: how the provider talks to the admin endpoint
////////////////////////////////////////////////////////////////////////////
// A fixed script the provider runs INSIDE the proxy container, as
//   docker exec --interactive <proxy> node -e <this> post   (the state JSON on stdin)
//   docker exec <proxy> node -e <this> get
// so its request comes from loopback there. The admin secret is read from
// the container's own environment (a `docker exec` process gets the
// container's environment: https://docs.docker.com/reference/cli/docker/container/exec/,
// "--env": "override global environment variables", i.e. the container's
// are there unless overridden), so the provider never handles it after the
// proxy is made, and the credential travels only on stdin: in no argument,
// no environment and no log. It prints only the status code ("post"), or
// the status code and the view, which has no credential in it ("get"). Run
// with `node -e`, so CommonJS: no import, no top-level await.
const ADMIN_CLIENT_BODY = String.raw`
const MODE = process.argv[1] === "get" ? "get" : "post";
const SECRET = process.env[CONFIG.env] || "";
if (!SECRET) {
  process.stdout.write("no-admin-secret");
  process.exit(2);
}
function call(body) {
  const headers = {};
  headers[CONFIG.header] = SECRET;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  fetch("http://127.0.0.1:" + CONFIG.port + CONFIG.path, { method: MODE === "get" ? "GET" : "POST", headers: headers, body: body })
    .then((response) => response.text().then((text) => {
      process.stdout.write(MODE === "get" ? response.status + "\n" + text : String(response.status));
      process.exit(response.status === 200 ? 0 : 1);
    }))
    .catch((error) => {
      const code = error && error.cause && error.cause.code ? String(error.cause.code) : "fetch-failed";
      process.stdout.write("error " + code.replace(/[^A-Za-z0-9_-]/g, "?").slice(0, 40));
      process.exit(1);
    });
}
if (MODE === "get") {
  call(undefined);
} else {
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", () => call(Buffer.concat(chunks).toString("utf8")));
}
`;


// The script for a proxy listening on `port` (PROXY_PORT; a test gives the
// port its own copy of the proxy got).
export function adminClientScript(port: number): string {
	return `const CONFIG = ${JSON.stringify({ port, path: ADMIN_GITHUB_PATH, header: ADMIN_SECRET_HEADER, env: PROXY_ADMIN_SECRET_ENV })};\n${ADMIN_CLIENT_BODY.trimStart()}`;
}


export const ADMIN_CLIENT_SCRIPT: string = adminClientScript(PROXY_PORT);
