# Restructuring the container code into a drop-in harness

Status: **All six phases done** (2026-12-10).

The goal: everything that talks to sandboxes (create, set up, run the coding
agent, preview, publish) lives in one folder, `services/harness/`, that
someone can copy into their own Next.js app and edit. It stays **raw code**:
no package, no build step, no `createHarness()` factory. Each thing the
harness does is a plain async function that reads top to bottom as a list of
named steps, the way the original `runHarness()` did:

```ts
const sandbox = await createOpenCodeSnapshot();
await configureGit({ sandbox });
await initRepo({ sandbox, branch, repo });
await configureOpenCode({ sandbox });
// …
await commitAndPush({ sandbox, branch });
```

Extending it means adding a line to a flow, or a new step file.




## Where things are today

`services/dev-environment/` (about 7,000 lines):

| File | Lines | What it is |
|---|---|---|
| `index.ts` | 2,712 | Everything: lifecycle, setup, processes, git, the agent, undo, versions, text edits, helpers |
| `bridge-script.ts` | 2,719 | Runs inside the preview iframe (react-grab, selection, page tools) |
| `providers/` | ~1,350 | The sandbox service behind one interface; `modal/` is the only provider |
| `helpers/` | ~2,100 | Node scripts run inside the sandbox by `runHelper()` |
| `config.ts`, `history.ts`, `versions.ts`, `rest.ts`, `run-steps.ts`, `sandbox-events.ts`, `report-sandbox-event.ts`, `proxy-script.ts`, `fresh-styles-script.ts`, `types.ts` | ~1,400 | Supporting pieces |

### What it reaches out of its folder for (the things that stop it being copied)

| Import | Where | Becomes |
|---|---|---|
| `@/lib/db/queries`: `createAgentRun`, `finishAgentRun`, `abandonOpenAgentRuns`, `getSiteCheckpoint`, `saveSiteCheckpoint`, `clearSiteCheckpoint` | `index.ts` | `app.ts` (`store`) — Phase 1 |
| `@/lib/db/queries`: `recordSandboxEvent`, `pruneSandboxEvents` | `report-sandbox-event.ts` | `app.ts` (`store`) — Phase 1 |
| `next/server`: `after()` (3 calls) | `index.ts`, `report-sandbox-event.ts` | `app.ts` (`defer`) — Phase 1 |
| `@/services/ci-cd/lib/github-app`: `mintRepoToken` | `providers/modal/provider.ts` | moves into the harness (`git/github-app.ts`) — Phase 3 |
| `@/services/renderer/preview-idle`: `PREVIEW_UNSEEN_LIMIT_MS` | `index.ts` | moves into the harness (`preview/`) — Phase 3 |
| 25 imports of `@/services/dev-environment/...` inside the folder itself | everywhere | relative imports — Phase 1 |

### What the app uses from it (stays in the app, imports the harness)

- `app/api/devenv/*` routes: thin wrappers over the exported functions.
- `ai/tools/harness-interface.ts`: the chat tool that calls `runAgent()`.
- `lib/db/queries.ts`: implements the store; imports the `RunStep` type.
- `services/ci-cd/`: imports the Modal image and the publish identity.
- `services/renderer/`: the preview component, and `start-note.ts`.




## The target layout

```
services/harness/
  README.md            how to copy it in, what each folder is, what a site repo must have
  index.ts             re-exports the flows: the functions an app calls
  config.ts            every setting and env var, in one place
  constants.ts         where things live inside the sandbox (marks, locks, tool dirs), shared messages
  app.ts               the ONLY file that touches the host app: the store and defer()
  types.ts

  flows/               one file per thing the app asks for; each reads like runHarness()
    open.ts            openDevEnvironment, heartbeat, stopDevEnvironment, rebuild, getRunStatus
    run-agent.ts       runAgent
    publish.ts         syncWithMain, getChanges, publish, discard
    history.ts         getHistory, stepHistory, loadSiteVersion
    edit-text.ts       editSiteText
    stop.ts            stopAndRestore

  steps/               small functions that take { sandbox, … }
    shell.ts           sh, shOrThrow, shellQuote
    sandbox.ts         getDevSandbox, getRunningSandbox, the sandbox → repo map, noteEvent, start notes, network policy
    recorded-copy.ts   recordCopy, recordCopySoon (the site checkpoint)
    setup.ts           ensureSetup, writeOpencodeConfig, installDependencies
    processes.ts       startNextDev, ensureProcesses, preview health and restarts
    git.ts             changed files, protected paths, checkBeforePublish, syncWithMain
    run-lock.ts        acquire, read, reclaim, release
    run-checkpoint.ts  saveCheckpoint, restoreCheckpoint (the working copy around one run)
    history.ts         undo/redo bound to a sandbox (the timeline itself stays in ../history.ts)
    opencode.ts        sessions, fetch, costs, stopAgent, agentIsBusy
    run-guard.ts       runGuard and its types
    run-record.ts      recordRun
    run-helper.ts      runHelper, restWhenUnused
    rest.ts, versions.ts, run-steps.ts, sandbox-events.ts, report-sandbox-event.ts

  helpers/             Node scripts runHelper() runs inside the sandbox (used by the flows)
    run-guard.ts, text-edit.ts, page-seo.ts

  sandbox-scripts/     code written into the sandbox (String.raw; no backticks, no "${")
    proxy.ts, bridge.ts, fresh-styles.ts

  providers/           types.ts, index.ts, modal/{provider, lifecycle, network, image, supervisor-script}

  git/
    github-app.ts      short-lived per-repo tokens (from services/ci-cd/lib/github-app.ts)

  extras/              opt-in; nothing in the flows imports these
    media-guard/       helper.ts + README.md (+ enforce.ts)
    tracking/          helper.ts + README.md (+ tracking.ts)

  preview/             the browser side: renderer.tsx, preview-idle.ts, iframe-bounds-store.tsx, start-note.ts,
                       and its own app.ts (toast, siteHistoryKey): the client side can't import the server-only ../app.ts
```

Rules for the folder:

1. **Relative imports only inside `services/harness/`.** It must work wherever
   it is copied.
2. **Only `app.ts` imports from outside the folder** (apart from npm packages
   and `node:` built-ins). A unit test checks this.
3. **Flows call steps; steps don't call flows.** A flow is the list you read
   to see what happens; a step does one thing.
4. **Extras are switched on by adding a line to a flow,** not by a setting.
   Their README says which line, where, and what the site must provide.
5. The house rules still apply: tabs, the spacing between sections, `////`
   and `// ====` banners, `console.log("---------- Label: ", value)` logs,
   and `node --check` after editing any `String.raw` sandbox script.




## Phases

Each phase leaves the editor working. After each one: `npx tsc --noEmit`,
`node --check` on every sandbox script, and a check in the browser (open a
site in the editor, preview loads, Select works).

### Phase 1 — Draw the boundary (no files move)

- [x] Replace the `@/services/dev-environment/...` imports inside the folder with relative ones (30 in 6 files).
- [x] Add `services/dev-environment/app.ts`: `store` (the 8 database calls, with types written out so someone replacing them knows the shape) and `defer()` (wraps Next's `after()`).
- [x] `index.ts` and `report-sandbox-event.ts` call `store.*` and `defer()` instead of importing `@/lib/db/queries` and `next/server`.

After this, the folder's only outside imports are `app.ts`, `github-app` and `preview-idle`.

### Phase 2 — Split `index.ts` into steps and flows (pure moves)

Following its own numbered sections. No behaviour changes; functions move
as they are. `index.ts` becomes the list of re-exports.

Done with a script that moved each top-level statement with its leading
comments, added `export` where another file now needs it, and wrote each
file's imports. Checked: all 1,926 non-blank lines of the old file are in
the new ones (none lost, none added); no import cycles between them; the
type-check is clean; the editor opens, heartbeats, and reads status,
history and changes. Not run live: an agent run, publish, discard,
undo/redo, a direct text edit, stop & restore.

- [x] `constants.ts`: the in-sandbox paths and marks (`SETUP_MARKER`, `RUN_LOCK`, `USE_MARK`, …) and shared messages.
- [x] `steps/shell.ts`, `steps/sandbox.ts` (the only module state: the `sandboxRepos` WeakMap lives here).
- [x] `steps/recorded-copy.ts`, `steps/setup.ts`, `steps/processes.ts`.
- [x] `steps/git.ts`, `steps/run-lock.ts`, `steps/run-checkpoint.ts`, `steps/history.ts`, `steps/opencode.ts`, `steps/run-guard.ts`, `steps/run-record.ts`, `steps/run-helper.ts`.
- [x] `flows/*` from the exported functions.

### Phase 3 — Move to `services/harness/`

- [x] `services/dev-environment` → `services/harness`; the String.raw scripts (bridge, proxy, fresh-styles) into `sandbox-scripts/`. (The supervisor script stays in `providers/modal/`, the helpers in `helpers/`.)
- [x] `services/ci-cd/lib/github-app.ts` → `services/harness/git/github-app.ts` (update `scripts/modal-trial/github-app-check.ts`).
- [x] `services/renderer/{renderer,preview-idle,iframe-bounds-store,start-note}` → `services/harness/preview/`. The renderer's two app imports (`toast`, `siteHistoryKey`) now go through `preview/app.ts`. `services/renderer/schema.ts` stays behind: nothing imports it.
- [x] Update every import in the app, `services/ci-cd`, `lib/db/queries.ts`, `services/react-grab` and `scripts/modal-trial`. Inside the harness, every import is relative; only `app.ts` and `preview/app.ts` import from the app.
- [x] Update `CLAUDE.md`, `ARCHITECTURE.md`, `README.md`, `.env.example`, the preview-tool-design skill and code comments. The stale `rendererV2.tsx` name (the file was already `renderer.tsx`) is fixed too.

Done with a script (moves, then each moved file's relative imports recomputed, then the old paths replaced in every tracked text file). Checked: type-check clean; the 9 sandbox scripts pass `node --check`; the editor opens `new-test-repo`, the preview loads, the Select button is there, status/history/changes answer 200, no server errors. The files were moved, not `git mv`ed: nothing is committed, so git will pair old and new paths when they are staged together.

### Phase 4 — Make `runAgent()` read like a recipe ✓

It was 366 lines. `flows/run-agent.ts` is now the run's steps in order
under `// ====` headers (get the sandbox, take the lock, before the run, the
agent's session, run the agent, how it ended, check the change, keep it),
with the try/finally that always restores protected paths, releases the lock
and writes the run record. The pieces moved to the step file each belongs to:

- `steps/run-lock.ts`: `lockOwnerFor`, `runLockState` ("ours" / "free" / "taken").
- `steps/run-checkpoint.ts`: `takeRunCheckpoint`, `restoreCheckpointOrNote`, `dropCheckpoint`.
- `steps/opencode.ts`: `sendPrompt` (with its deadline), `readAgentReply`, `trackRunCost`.
- `steps/run-guard.ts`: `checkRunAfter` (the time left, lint findings logged not acted on).
- `steps/history.ts`: `recordRunStep`. `steps/git.ts`: `syncBeforeRun`.
- `steps/run-record.ts`: the `AgentRunRecord` the run fills in, `reportBusy`, `openRunRecord`, `closeRunRecord`.
- `steps/run-end.ts` (new): the early ends, `cancelledBeforeStart`, `stoppedByUser`, `timedOut`, `revertRun`.

Every call happens in the same order as before; log lines and comments
moved with their code. Checked: type-check clean, no import cycles, no step
imports a flow; one real run on `new-test-repo` (done in 25 s, $0.055, run
record written with outcome, cost, changed files and slowest step; undo
step recorded and then undone). Not run live: busy, stopped, timed out,
reverted by the guard, failed.

### Phase 5 — Extras ✓

- [x] `helpers/media-guard.ts` → `extras/media-guard/helper.ts`; `helpers/tracking.ts` → `extras/tracking/helper.ts`.
- [x] Server halves brought back from commit `a4c4631` (`services/dev-environment/index.ts` then): `extras/media-guard/enforce.ts` (`enforceMediaRules`, `MediaRulesResult`) and `extras/tracking/tracking.ts` (`getTrackingInfo`, `setTracking`, `TrackingInfo`), importing today's steps. `mediaStorageHost()` now reads only `MEDIA_BASE_URL`: `services/media-storage` (the bucket uploads) is gone, and the check only needs the host.
- [x] A README each: what it does, what the site and server must have, and the exact lines to add (media-guard: after `restoreProtectedPaths` in `flows/run-agent.ts` and `flows/publish.ts`, plus the `mediaNotes` / `imageNotes` fields whose comments are still in `types.ts` and `harness-interface.ts`; tracking: the export line for `index.ts` and the input schema the app used).

Neither is wired in, so the app behaves as before. Checked: type-check clean; both helpers pass `node --check`; live on `new-test-repo`, the media check (with `fix: false`) answers `mode: "repo"` and `getTrackingInfo` answers "not set up for Google tags yet", as expected for a site with neither. Not tried: either one on a site that has it set up.

### Phase 6 — Make it drop-in ✓

- [x] `services/harness/README.md`: what it does, the folder's layout, and copying it in (packages, environment variables, wiring `app.ts` to a database with the three tables it expects, wiring `preview/app.ts`, routes, the preview component, what a site repository must have), then how to extend it.
- [x] `tests/unit/harness-boundary.test.ts`: fails if a file in the folder imports from the app (except `app.ts` and `preview/app.ts`), if a relative import climbs out of the folder, or if it uses a package the README doesn't list. It reads each file's real parse, so imports inside the `String.raw` scripts and in comments don't count. Checked both ways: it passes on the folder as it is, and a test edit adding all three kinds of bad import was reported.
- [x] A routes example (open, heartbeat, stop) in the README.




## Not part of the harness (stays in the app)

- `services/ci-cd/`: creating repos, Vercel projects, the deploy pipeline. It imports from the harness, not the other way.
- `ai/tools/harness-interface.ts`: the chat tool. It is how *this* app exposes `runAgent()` to its model.
- `lib/db/`: the tables. `app.ts` is where the harness meets them.
- `services/react-grab/`: the old in-page picker. Nothing imports it any more (the preview's picker is react-grab itself, loaded by `bridge-script.ts`); a candidate for deletion, separately.
