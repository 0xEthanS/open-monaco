# services/harness

Everything that runs a coding agent against a website in a sandbox, as plain
code you copy into your own Next.js app and edit. It's not a package: no
build step, no factory, no configuration object. Each thing it does is an
async function that reads top to bottom as a list of named steps, so you can
change what happens by editing a line.

**What it does.** Each site (a GitHub repository holding a Next.js app) gets
one sandbox on [Modal](https://modal.com). The sandbox holds the site's
working copy, `next dev`, a small proxy that serves the preview and the
in-page selection tools, and [opencode](https://opencode.ai) (the coding
agent). Someone describes a change, `runAgent()` has opencode make it in
place, and the preview hot-reloads. The change stays unpublished until
`publish()` pushes it to `main`. When a sandbox ends, its files are saved, so
the next open starts from them.




## What's in the folder

```
index.ts          what the app calls (re-exported from flows/ and steps/)
flows/            one file per thing the app asks for; each reads as a list of steps
  open.ts           openDevEnvironment, heartbeat, stopDevEnvironment, rebuildDevEnvironment, getRunStatus
  run-agent.ts      runAgent: one change by the coding agent
  publish.ts        getChanges, publish, discard
  history.ts        getHistory, stepHistory (undo/redo), loadSiteVersion
  edit-text.ts      editSiteText: change a site's words directly, no agent
  stop.ts           stopAndRestore: stop a running change and put the site back
steps/            the small functions flows are made of; each takes a DevSandbox
constants.ts      where things live inside a sandbox (marks, locks, notes)
config.ts         paths, ports, timeouts, which files the agent may edit; most env vars are read here
app.ts            THE ONLY SERVER FILE THAT TOUCHES YOUR APP (database, Next's after())
types.ts          the shapes routes and components share
providers/        the sandbox service, behind one interface (types.ts); modal/ is the one in use,
                  docker-sandboxes/ (local, Docker Sandboxes) is built but untried;
                  docker/ (local, plain Docker containers) is built but untried
git/              github-app.ts: a short-lived token per repository, from a GitHub App
helpers/          scripts run inside a sandbox for one call (run guard, text edit, page SEO)
sandbox-scripts/  scripts written into every sandbox (preview proxy, in-page bridge, style refresh)
preview/          the browser side: <Renderer/> (the preview iframe) and its helpers
  app.ts            THE ONLY BROWSER FILE THAT TOUCHES YOUR APP (toast, undo list key)
extras/           opt-in pieces, off until you add a line; each has a README
history.ts, versions.ts, rest.ts, run-steps.ts, sandbox-events.ts, report-sandbox-event.ts
                  undo/redo timeline, earlier versions, when an idle sandbox stops,
                  a run's slowest step, sandbox events
```




## Copying it into your app

### 1. Copy the folder and install what it uses

Copy `services/harness/` to the same place in your app (it uses relative
imports, so any place works if you fix the two `app.ts` files' `@/` imports).
It expects TypeScript with the `@/` alias pointing at your app's root, and:

```bash
pnpm add modal server-only
```

plus `next`, `react` and `swr`, which a Next.js app with SWR already has.
`tests/unit/harness-boundary.test.ts` checks the folder uses nothing else.


### 2. Set the environment variables

| Variable | Needed | What it's for |
|---|---|---|
| `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` | yes | Read by the `modal` SDK itself. |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | yes | A GitHub App with **Contents: Read and write**, installed on every site repository. Each sandbox gets a one-hour token for its own repository only (`git/github-app.ts`). On `DEV_ENV_PROVIDER=docker` it is optional: without it (or `GITHUB_TOKEN_FOR_SANDBOXES`) only a public repository can be read and nothing can be published. |
| `GITHUB_TOKEN_FOR_SANDBOXES` | no (docker) | A GitHub token used instead of the GitHub App, for every repository in `GITHUB_ORGANIZATION`. Weaker: not per repository, not short-lived, and it can write whenever the token can, so "push only during a Publish" rests on the proxy's gate alone. The App wins when both are set. |
| `GITHUB_ORGANIZATION` | yes | The organisation the site repositories are in. `https://github.com/<org>/<repoName>.git` is what gets cloned. |
| `SANDBOX_ANTHROPIC_API_KEY` (or `ANTHROPIC_API_KEY`) | yes | The model key opencode uses. Modal adds it to requests from outside the sandbox, so it's never readable inside. Give it its own spending limit. |
| `HARNESS_SECRET` | yes | A long random string. Each sandbox's opencode password is derived from it (`config.ts`). |
| `OPENCODE_MODEL_ID` | no | The model opencode uses (default in `config.ts`). |
| `OPENCODE_VERSION` | no | The opencode release baked into the sandbox image. |
| `MODAL_APP_NAME` | no | The Modal app sandboxes are made under (default `harness-dev-env`). |
| `MODAL_SANDBOX_CPU`, `MODAL_SANDBOX_RUNTIME` | no | The CPU share asked for (0.125–2, default 0.25), and `gvisor` or `vm`. |
| `DEV_ENV_PROVIDER` | no | Which service runs the sandboxes: `modal` (the default), `docker` (plain Docker containers on this machine; never yet run against a real Docker) or `docker-sandboxes` (on this machine with Docker Sandboxes; built from Docker's documentation and never yet run against a real `sbx`). Any other value throws. |
| `DOCKER_PATH` | no (docker) | Full path to the `docker` CLI (default `docker` on PATH). |
| `DOCKER_WORKSPACES` | yes (docker) | Absolute folder on this machine, no space, `:`, `,` or `=`. Each site's working copy is `<folder>/<sandbox name>/app`; its proxy script is in `…/proxy/`. |
| `DOCKER_HOST_PORT` | no (docker) | The app's port on this machine, which the proxy forwards `/host/` requests to (default `3000`). |
| `DOCKER_IDLE_MS` | no (docker) | Containers nothing has used for this long are stopped (default `900000`). |
| `DOCKER_MEMORY`, `DOCKER_CPUS` | no (docker) | The agent container's limits (default `4g`, `2`). |
| `SBX_PATH` | no (docker-sandboxes) | Full path to Docker Sandboxes' `sbx` (default `sbx` on PATH). Vercel's sandbox CLI is also called `sbx`; the provider checks which it is and refuses Vercel's, or a Docker sbx older than 0.48.0. |
| `DOCKER_SANDBOX_WORKSPACES` | yes (docker-sandboxes) | An absolute folder on this machine, with no space or `:`. Each site's workspace is `<folder>/<sandbox name>`, mounted into its sandbox. |
| `DOCKER_SANDBOX_HOST_PORT` | no (docker-sandboxes) | The one port on this machine a sandbox may reach (default `3000`). |
| `DOCKER_SANDBOX_IDLE_MS` | no (docker-sandboxes) | A sandbox nothing has used for this long is stopped (default `900000`, 15 minutes). |
| `HARNESS_AGENT` | no | The coding agent: `opencode` (the default) or `claude-code` (the `claude` program already in the sandbox, run once per prompt; for `docker-sandboxes`). Any other value throws. |
| `HARNESS_PROJECT` | no | What a project is: `website` (the default: a GitHub repository with a Next.js site, cloned, installed and previewed) or `files` (just a folder of files: no repository, packages, dev server or preview; needs `HARNESS_AGENT=claude-code`). Any other value throws. |
| `CLAUDE_CODE_MODEL` | no | With `claude-code`: the model (an alias such as `sonnet`, or a full name). Unset: Claude Code's own default. |
| `CLAUDE_CODE_MAX_TURNS` | no | With `claude-code`: the most turns per run (a whole number). Unset: no limit; the run budget still applies. |
| `DEV_ENV_PROTECTED_PATHS`, `DEV_ENV_EDITABLE_PATHS`, `DEV_ENV_SERVER_CODE_PATHS` | no | Comma-separated additions to the lists in `config.ts` of what the agent may and may not change. |

**Docker, plain containers** (`DEV_ENV_PROVIDER=docker`), once per machine. For a machine Docker Sandboxes does not run on (it needs Apple silicon on a Mac):

1. Install Docker (Desktop or Engine) and start it; set `DOCKER_PATH` if `docker` is not on PATH.
2. Set `DOCKER_WORKSPACES`, `SANDBOX_ANTHROPIC_API_KEY` (a dedicated key with its own spending limit) and `HARNESS_AGENT=claude-code` in `.env.local`.
3. The first open builds the agent image (several minutes). Each site gets a network with no route out, an agent container on it, and a proxy container that is the agent's only way out, all labelled `dev.harness.owner=harness-docker`. The proxy holds the model key, taken from this app's own settings, and forwards only `POST /v1/messages` (and `/count_tokens`) to Anthropic and `/host/api/projects/tools/*` to this app (`TOOL_SERVER_PATH_PREFIX` in `config.ts`; nothing else on the app). It forwards git to GitHub for the site's own repository only, adding a token this app makes (the GitHub App's one-hour token for that repository, read-only except during a Publish; a project that is a folder of files has no repository and gets no token at all), and opens HTTPS tunnels (port 443) to the npm and yarn registries only. It also forwards the preview and opencode ports. The agent holds a throwaway token and no GitHub credential (`providers/docker/proxy.ts`).

Never run against a real Docker. The preview and opencode ports are forwarded by the proxy and published on `127.0.0.1` at a port picked from the site's name, so the preview address is `http://localhost:<port>`. The agent reaches the internet only through the proxy: by HTTPS to `registry.npmjs.org` and `registry.yarnpkg.com` (`EGRESS_ALLOWED_HOSTS` in `providers/docker/proxy.ts`), and by git to its own site's repository, which git's `https://github.com/` addresses are rewritten to reach through the proxy. Private repositories clone, and a Publish pushes, when the GitHub App (or `GITHUB_TOKEN_FOR_SANDBOXES`) is set; without either, only a public repository can be read. Nothing else on GitHub is reachable, so a dependency given as `github:owner/repo` or a git address, or an install script that downloads a GitHub release, fails at install. opencode cannot be installed on this provider; use `HARNESS_AGENT=claude-code`. A blocked host shows as `CONNECT <host> denied 403` in `docker logs <name>-proxy`.

How this is weaker than Docker Sandboxes or Modal: containers share this machine's kernel, so an escape from the agent container reaches the host, where a small VM adds a kernel of its own. The model key sits in the proxy container's configuration, readable by anyone on this machine who can run `docker inspect`. Anything in the agent container can spend through the proxy, so the key needs its own limit. It can also send data out to the registries on the list, though it holds no credentials for them, and while a Publish runs it can push anything to the site's own repository.

**Projects that are a folder of files** (`HARNESS_PROJECT=files`). A project is its working copy and nothing more. The first open gives the folder a local git repository (`git init` on `main`, then one commit of whatever is in it, `project-files.ts`), and that repository's `main` is the project's version history. Nothing is cloned, installed or started, the open reports no preview (`previewUrl` is `""`), and there is no sync or remote. Agent runs skip the run guard. Claude Code may edit any file except `.git`, and its shell runs only `git status`, `git diff`, `git log` and `git show` in their plain form in the project's folder (no `git -C`, no path outside the folder, no `--output` or `--no-index`), plus the commands Claude Code itself counts as read-only; it is told so in its system prompt (`claudeCodeFilesToolRules`, `FILES_AGENT_SHELL_NOTE`). Run checkpoints, the changed-file list, undo and Discard work as they do for a site. "Changed files" are changes since the last saved version, and Discard goes back to it. `publish()` saves a version: it commits everything changed to `main` with the caller's label (no push, nothing leaves the sandbox), says so plainly when nothing changed, and leaves the undo steps as they are. `listVersions()` lists the saved versions newest first, in the same shape as a site's version list plus the files each one changed. `readVersionFiles()` and `readVersionFile()` read a version's files and one file's text without touching the working copy. `loadSiteVersion()` goes back to a version: the working copy is made to equal it as one undo step, `main` keeps every version, and saving afterwards adds a new one on top (`project-versions.ts`). Files the project should never commit go in the folder's own `.gitignore`, written before the first open, and they are left alone by all of this. Tried on plain Docker by `scripts/docker-trial/project-trial.ts`, with one real agent run and the saved-version steps.

**What the agent is doing while it works.** `getRunProgress(repoName, { chatId, after })` (`flows/progress.ts`) returns `{ available, reason?, running, sessionId?, events, next, startedAt? }`. Poll it every 1–2 s with `after: next` and the `chatId` you gave `runAgent`. Events are `text`, `tool`, `tool-result` (with `refused`) and `done`; tool inputs, file contents and anything key-shaped are left out. It reads `.harness/agent-progress/<session>.jsonl`, which the runner fills from Claude Code's stream-json output as it is produced. It never wakes a sandbox or takes the run lock. With opencode it answers `available: false`.

**Extra tool servers for a run.** `runAgent({ ..., toolServers: [{ name, path, headers? }] })` gives that one run MCP servers over HTTP that your app serves on itself, so the agent calls your code as tools while it works. `path` is a path on the app under `TOOL_SERVER_PATH_PREFIX` (`/api/projects/tools/`, `config.ts`); `headers` (the server's own credential) are sent with every request. The harness asks the sandbox for the address it reaches the app at (`hostApp()` in `providers/types.ts`): on plain Docker that is the proxy's `/host/` route, which forwards only to the app's port and only under that prefix, with the sandbox's token added. It writes a Claude Code MCP config file (`{"mcpServers": {"<name>": {"type": "http", "url", "headers"}}}`) privately into the sandbox's home, `~/.harness-tool-servers.json` (never the working copy, never a command line: it holds the tokens), and runs `claude` with `--strict-mcp-config --mcp-config <that file>` and the allow rule `mcp__<name>__*`, so the server's tools work under `dontAsk` and no other MCP server is loaded (`steps/claude-code.ts`, `claudeCodeMcpConfig` and `toolServerEntries` in `steps/claude-code-args.ts`). Modal and Docker Sandboxes give no address, opencode takes no tool servers, and a server whose name or path is not allowed is left out: in each case the run goes on without it and the log (and a sandbox event) says why. A run given no tool servers has exactly the command line it always had. Your route must check its own caller: the harness hands over whatever headers you give it, nothing more. On plain Docker a proxy picks up a changed script only when it is started again (stop the project, then open it), so a proxy started before this feature drops the `Authorization` header and forwards every path. The no-model part is tried by `scripts/docker-trial/project-trial.ts` (step 4c); a real run's use of the tools is not tried yet.

**Docker Sandboxes** (`DEV_ENV_PROVIDER=docker-sandboxes`), once per machine, by hand:

1. Install Docker Sandboxes' `sbx` (0.48.0 or later), and set `SBX_PATH` to its full path if another `sbx` (Vercel's) is on your PATH.
2. `sbx policy init deny-all`: every sandbox on this machine then denies network by default. It is machine-wide, so the app never runs it; each sandbox is allowed only `api.anthropic.com` and `localhost:<DOCKER_SANDBOX_HOST_PORT>`. The app warns once if it cannot see a deny-all policy.
3. `sbx secret set anthropic`: give it a dedicated Anthropic key with its own spending limit. It stays on the host and is added to requests outside the sandbox; the app never reads it, and it does not go in `.env.local`. Do not use `/login` or OAuth passthrough inside a sandbox: both put a real token inside it.
4. Set `DOCKER_SANDBOX_WORKSPACES` and `HARNESS_AGENT=claude-code` in `.env.local`.
5. Run the by-hand trial once: `scripts/docker-sandboxes-trial/README.md`. It checks that nothing key-shaped is inside a sandbox and settles what the code marks `UNCONFIRMED`.

Nothing needs creating in Modal by hand: the app, the image (built from
`providers/modal/image.ts` on first use) and the secrets are made as needed.


### 3. Wire `app.ts` to your database

`app.ts` is the only server file that imports your app. Its `store` is eight
functions, each with its types written out in `HarnessStore`:

- agent runs: `createAgentRun`, `finishAgentRun`, `abandonOpenAgentRuns`
- the recorded copy (a saved snapshot of a site's unpublished work):
  `getSiteCheckpoint`, `saveSiteCheckpoint`, `clearSiteCheckpoint`
- sandbox events (what went wrong, counted per site):
  `recordSandboxEvent`, `pruneSandboxEvents`

Point each at your own database. In this repository they are Drizzle queries
in `lib/db/queries.ts` over three tables in `lib/db/schema.ts`: `AgentRun`,
`SiteCheckpoint` and `SandboxEvent`. Copy those if you use Drizzle and
Postgres.

Every caller treats a store call as optional: a failure is logged and the
action goes on. So a store whose functions do nothing works too. You lose the
run history, the event log and the recorded copy: a sandbox that ended
without saving its files then starts again from the last publish.

`defer` runs work after the response has gone (Next's `after()`).


### 4. Wire `preview/app.ts`

The browser side can't import the server-only `app.ts`, so it has its own,
with two things:
- `toast`: any function taking `{ type, description }`.
- `siteHistoryKey(repoName)`: the SWR key of your undo list, or `null`.


### 5. Add the routes

The functions in `index.ts` are called from your API routes. This
repository's are in `app/api/devenv/`. The smallest useful set is open, keep
alive and stop:

```ts
// app/api/devenv/route.ts
import { heartbeat, openDevEnvironment, stopDevEnvironment } from "@/services/harness";

export const maxDuration = 300; // a first open clones and installs: 1–2 minutes

export async function POST(request: Request) {
	const { repoName, editor } = await request.json();
	// Check the caller may edit repoName here.
	return Response.json(await openDevEnvironment(repoName, editor));
}

export async function PATCH(request: Request) {
	const { repoName, idle, editor } = await request.json();
	const { running } = await heartbeat(repoName, { idle: idle === true, editor });
	return Response.json({ ok: true, running });
}

export async function DELETE(request: Request) {
	const { repoName } = await request.json();
	await stopDevEnvironment(repoName);
	return Response.json({ ok: true });
}
```

Then `runAgent()` from wherever your chat handles a request (here:
`ai/tools/harness-interface.ts`), and `getChanges` / `publish` / `discard`,
`getHistory` / `stepHistory` and `getRunStatus` for the rest of the editor.
**Check that the caller may edit the site in every route.** The harness
doesn't know who's calling. (This repository has no sign-in, and
`authorizeRepo` only checks that a site was named.)


### 6. Show the preview

```tsx
import { Renderer } from "@/services/harness/preview/renderer";

// status: "loading" while the chat is busy, then "done"
<Renderer repoName={repoName} status={status} ... />
```

`components/chat/chat.tsx` shows every prop in use. The iframe talks to the
page through `postMessage`. The messages are listed in `ARCHITECTURE.md`.


### What a site repository must have

- A Next.js app at its root, with a `dev` script. It's started as `npm run dev`
  on port 3001.
- A lockfile, if it has one, from npm, pnpm or yarn. Installs use it.
- Optionally a `harness.config.json`, which some helpers and extras read.




## Extending it

- **Add something to every agent run:** add a line to `flows/run-agent.ts`.
  The flow is the run's steps in order, under `// ====` headers.
- **Add a step:** a function in `steps/` taking a `DevSandbox`. A step never
  imports a flow.
- **Run code inside the sandbox:** write a helper like those in `helpers/`
  (a `String.raw` string, using only Node's built-ins) and call it with
  `runHelper(sandbox, HELPER, "command", payload)`. It prints one JSON line.
  Strings in `String.raw` can't contain backticks or `${`, so run
  `node --check` on the script after editing.
- **Use another sandbox service:** implement `DevSandboxProvider` from
  `providers/types.ts` and return it from `providers/index.ts`.
- **Turn on an extra:** follow its README in `extras/`.

Keep imports relative inside the folder, and keep anything that needs your
app in the two `app.ts` files. `pnpm test:unit` fails if either rule is
broken.

The paths inside a sandbox (`/vercel/sandbox/app`, `/vercel/sandbox/.harness`)
say "vercel" because that's where this started. On Modal they're just
folders in the image.
