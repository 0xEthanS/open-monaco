// @/services/harness/config.ts
//
// Shared constants for the dev environment: one sandbox per repo that holds
// the working copy, `next dev`, the harness proxy and `opencode serve`.
// The sandboxes run on Modal; the paths below still say "vercel" because
// that is where the dev environment started (they are just folders in the
// Modal image, providers/modal/image.ts). See MIGRATION-DEV-ENVIRONMENT.md.

import { createHmac } from "node:crypto";






export const GITHUB_ORG = process.env.GITHUB_ORGANIZATION || "PawPawLabs";


// Filesystem layout inside the sandbox. The repo is cloned into APP_DIR; the
// harness tools live next to it (outside the git working tree).
export const APP_DIR = "/vercel/sandbox/app";
export const TOOLS_DIR = "/vercel/sandbox/.harness";
export const HOME_DIR = "/home/vercel-sandbox";
export const OPENCODE_BIN = `${HOME_DIR}/.opencode/bin/opencode`;
// The opencode release every sandbox runs. Pinned because the Harness depends
// on that release's HTTP API (/session/status, /session/:id/abort) and on its
// config format (`permission: { question: "deny" }`); "latest" changed under
// us between sandboxes. Raise it on purpose, after trying the new release.
export const OPENCODE_VERSION = process.env.OPENCODE_VERSION || "1.19.6";


// Ports. Only PREVIEW_PORT and OPENCODE_PORT are exposed publicly.
export const PREVIEW_PORT = 3000;
export const NEXT_PORT = 3001;
export const OPENCODE_PORT = 4096;


// Session lifetime ON VERCEL. Heartbeats extended it while the user had the
// chat open; without them the sandbox stopped (and snapshotted) after this
// long. Only the retired Vercel provider read these three
// (legacy/dev-environment-vercel/vercel.ts); Modal's limits are in
// providers/modal/provider.ts. Nothing that runs uses them now. They are
// kept as the record of what those limits were, beside the comments in
// steps/, flows/, rest.ts and preview-idle.ts that still name them.
export const SESSION_TIMEOUT_MS = 15 * 60 * 1000;
// A heartbeat tops the session back up to SESSION_TIMEOUT_MS. It never adds
// more than HEARTBEAT_EXTEND_MS at once, and skips top-ups smaller than
// HEARTBEAT_MIN_EXTEND_MS (beats that arrive close together).
export const HEARTBEAT_EXTEND_MS = 5 * 60 * 1000;
export const HEARTBEAT_MIN_EXTEND_MS = 60 * 1000;


// A preview that answers with a server error on open gets its dev server
// restarted, up to PREVIEW_RESTART_ATTEMPTS times (measured: about 2 in 5
// fresh compiles hit the Google Fonts failure, so one try isn't enough). A
// round of restarts runs at most once per PREVIEW_RESTART_COOLDOWN_MS, so a
// site that is really broken doesn't pay for it on every open.
export const PREVIEW_RESTART_ATTEMPTS = 3;
export const PREVIEW_RESTART_COOLDOWN_MS = 10 * 60 * 1000;


// React Doctor (github.com/millionco/react-doctor), the code scanner run by
// runDoctorScan. Pinned so a new release can't change the report shape
// under us; 0.9.23 writes JSON schema version 3.
export const REACT_DOCTOR_VERSION = "0.9.23";


// A run lock older than this is treated as abandoned (crashed request).
export const RUN_LOCK_STALE_MS = 15 * 60 * 1000;
// A lock held for an agent run is checked sooner: once it is older than
// this, it only counts while the agent is actually working. Covers the
// seconds between taking the lock and the agent starting.
export const RUN_LOCK_GRACE_MS = 60 * 1000;


// How long one agent run may take before it is stopped and its edits are
// undone. Kept under the chat route's 300s limit with room for setup before
// the run and cleanup after it: if the platform kills the request instead,
// no cleanup code runs at all.
export const AGENT_RUN_BUDGET_MS = 230 * 1000;


// Folders in a site's repo that the agent may read but never change: the
// migration tooling and the repo's own agent/CI configuration. Paths are
// relative to the repo root. Anything the agent changes under them is put
// back after its run, and Publish never pushes them (see "Protected paths"
// in steps/git.ts). DEV_ENV_PROTECTED_PATHS (comma-separated) adds more.
export const PROTECTED_PATHS = [
	"migration",
	".agents",
	".claude",
	".github",
	// What a site tells the Harness about itself; injected helpers rely on it.
	"harness.config.json",
	// Which services a site has installed and the API keys they can be given
	// (a shadcn-format registry, kept by the migration tool).
	"services.json",
	...(process.env.DEV_ENV_PROTECTED_PATHS ?? "").split(","),
]
	.map((entry) => entry.trim().replace(/^\.?\/+|\/+$/g, ""))
	// Plain relative paths only: these are passed to git inside the sandbox.
	.filter((entry) => /^[\w.-]+(\/[\w.-]+)*$/.test(entry) && !entry.split("/").includes(".."));


// ---- What the agent may change: the site's UI, and nothing else ----
// The Harness is for a site owner to change what visitors see. So the rule
// is an allow-list, not a longer deny-list: a file is editable only if it is
// under one of EDITABLE_PATHS and not under one of SERVER_CODE_PATHS (or
// PROTECTED_PATHS). Everything else in the repo is off limits: package.json
// and lockfiles, next.config, env files, build and deploy settings.
//
// It is enforced, not requested: whatever changed outside the rule is put
// back after every agent run and again before every publish (see "Protected
// paths" in steps/git.ts). The same lists are also given to the agent as edit
// permissions and stated in its prompt, so it declines instead of doing
// work that gets undone, but those two are courtesy, not the boundary.
//
// DEV_ENV_EDITABLE_PATHS / DEV_ENV_SERVER_CODE_PATHS (comma-separated) add more.
const cleanPaths = (entries: string[]) => entries
	.map((entry) => entry.trim().replace(/^\.?\/+|\/+$/g, ""))
	.filter((entry) => /^[\w.-]+(\/[\w.-]+)*$/.test(entry) && !entry.split("/").includes(".."));


// Pages, components, styles, text content and images. Sites have no src/
// folder: these are at the repo root.
export const EDITABLE_PATHS = cleanPaths([
	"app",
	"components",
	"hooks",
	"content",
	"public",
	"styles",
	...(process.env.DEV_ENV_EDITABLE_PATHS ?? "").split(","),
]);


// A site's backend: everything that runs on the server or handles what
// visitors submit. Server actions (the browser's only way in), the services
// behind them (services/keys.ts reads every API key), shared server
// libraries and types, API routes, request middleware. Most of these are
// outside EDITABLE_PATHS already; naming them here also tells the agent, in
// its edit permissions and its prompt, that they are off limits.
export const SERVER_CODE_PATHS = cleanPaths([
	"app/api",
	"actions",
	"services",
	"lib",
	"types",
	"server",
	"middleware.ts",
	"proxy.ts",
	...(process.env.DEV_ENV_SERVER_CODE_PATHS ?? "").split(","),
]);


// Shell commands the agent may run. Everything else is refused: no git
// commit or push, no package installs, no curl, nothing that writes. It
// reads and edits files with its own tools, which need no shell. Each
// command in a pipeline is checked on its own.
export const AGENT_SHELL_ALLOWED = [
	"git status*",
	"git diff*",
	"git log*",
	"git show*",
	"ls*",
	"pwd",
	"cat *",
	"head*",
	"tail*",
	"wc*",
	"grep*",
	"rg*",
	"npx tsc*",
	"npm run lint*",
	"npm run typecheck*",
];






// The model opencode edits with. opencode only accepts model ids it knows
// about (its list ships inside the binary, and the sandbox can't fetch a newer
// one), and it drops retired ids: "claude-sonnet-4-5" stopped being accepted,
// which failed every agent run with "Model not found". OPENCODE_MODEL_ID
// overrides the default without a code change when that happens again.
export const OPENCODE_MODEL = {
	providerID: "anthropic",
	modelID: process.env.OPENCODE_MODEL_ID || "claude-sonnet-5-5",
};







export function sandboxNameFor(repoName: string) {
	const slug = repoName.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 56);
	return `dev-${slug}`;
}


export function repoUrlFor(repoName: string) {
	return `https://github.com/${GITHUB_ORG}/${repoName}.git`;
}


// The opencode server password is derived, not stored: the server can rebuild
// it for any sandbox name, and nothing extra lives in the database.
// AUTH_SECRET is the old name, from when the app had sign-in; it is still read
// so an existing deployment's sandboxes keep the passwords they were given.
export function opencodePasswordFor(sandboxName: string) {
	const secret = process.env.HARNESS_SECRET || process.env.AUTH_SECRET || "";
	return createHmac("sha256", secret).update(`opencode:${sandboxName}`).digest("hex").slice(0, 32);
}






// ---- How a publish is marked on main ----
// Every commit the Publish button makes is written by this git identity
// (set when a sandbox is created, see "One-time setup" in steps/setup.ts). Other
// systems that push to main (package updates) have used it too, so it does
// not mark a publish on its own: the version history asks GitHub for main's
// commits by this author only as a first pass
// (services/ci-cd/lib/site-history.ts).
export const PUBLISH_AUTHOR_NAME = "harness-bot";
export const PUBLISH_AUTHOR_EMAIL = "harness-bot@users.noreply.github.com";

// The mark itself: the last line of a publish's commit message (a git
// trailer), written by the Publish button and nothing else. The version
// history lists exactly the commits that carry it, and hides the line.
// Publishes made before it was added (24 Nov 2026) do not have it and are
// not listed. Do not change the text: it is how old publishes are found.
export const PUBLISH_TRAILER = "Harness-Publish: true";
