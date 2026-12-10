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
providers/        the sandbox service, behind one interface (types.ts); modal/ is the one in use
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
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | yes | A GitHub App with **Contents: Read and write**, installed on every site repository. Each sandbox gets a one-hour token for its own repository only (`git/github-app.ts`). |
| `GITHUB_ORGANIZATION` | yes | The organisation the site repositories are in. `https://github.com/<org>/<repoName>.git` is what gets cloned. |
| `SANDBOX_ANTHROPIC_API_KEY` (or `ANTHROPIC_API_KEY`) | yes | The model key opencode uses. Modal adds it to requests from outside the sandbox, so it's never readable inside. Give it its own spending limit. |
| `HARNESS_SECRET` | yes | A long random string. Each sandbox's opencode password is derived from it (`config.ts`). |
| `OPENCODE_MODEL_ID` | no | The model opencode uses (default in `config.ts`). |
| `OPENCODE_VERSION` | no | The opencode release baked into the sandbox image. |
| `MODAL_APP_NAME` | no | The Modal app sandboxes are made under (default `harness-dev-env`). |
| `MODAL_SANDBOX_CPU`, `MODAL_SANDBOX_RUNTIME` | no | The CPU share asked for (0.125–2, default 0.25), and `gvisor` or `vm`. |
| `DEV_ENV_PROTECTED_PATHS`, `DEV_ENV_EDITABLE_PATHS`, `DEV_ENV_SERVER_CODE_PATHS` | no | Comma-separated additions to the lists in `config.ts` of what the agent may and may not change. |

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
