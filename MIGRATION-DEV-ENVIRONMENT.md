# Migration Plan: One Vercel Sandbox as the Dev Environment

Status: **Phases 0–6 implemented (2026-11-04).** The dev environment is the default, and `NEXT_PUBLIC_DEV_ENV=e2b` rolls back. Everything, including Publish to production, was tested end to end in the app; see §9. Read [ARCHITECTURE.md](ARCHITECTURE.md) first. It describes the current system this plan replaces. Test results are in §8.

---

## 1. Goal

Make the app work the way you work on your laptop with Claude Code:

| Laptop | Target in the app |
|---|---|
| A local working copy that stays put | **One named, persistent Vercel Sandbox per repo** (the "dev environment") |
| Claude Code edits files on disk | **opencode runs inside that sandbox**, editing `/vercel/sandbox` |
| `next dev` hot-reloads the browser | **`next dev` runs in the same sandbox**, and the iframe hot-reloads |
| You click around in a dev browser | **The selection tools are injected by the in-sandbox proxy** (no changes to the repo) |
| Unpushed work stays on disk | **Uncommitted work stays in the sandbox filesystem** (snapshotted when the sandbox stops) |
| `git pull` | **Pull `main` when the environment resumes** |
| `git push` → CI/CD → production | **Publish = commit + push to `main` from the sandbox** → Vercel deploys |

GitHub stops being how changes get from one sandbox to another. It's only touched when the environment is created, when it pulls `main`, and when you Publish.

---

## 2. What changes conceptually

**Today:** the Vercel Sandbox (opencode) pushes an `opencode/run-*` branch to GitHub, and the E2B sandbox (preview) clones that branch. Every edit means a new branch, a new E2B sandbox, a full `npm install` and a cold dev server boot.

**Target:** a single sandbox does both jobs.

```
                     ┌──────────── Vercel Sandbox "dev-<repoName>" (persistent) ────────────┐
Browser iframe ─────►│ :3000  harness proxy  ── strips Origin/Referer on /_next/*           │
 (*.vercel.run)      │                         ── injects <script> grab bridge into HTML    │
                     │                         └─► :3001  next dev  (HMR)                   │
                     │                                    ▲ reads                           │
/api/chat tool ─────►│ :4096  opencode serve (basic auth) ─┘ writes /vercel/sandbox (git)   │
(server-side)        │                                                                      │
                     │ egress: github.com, registry.npmjs.org, api.anthropic.com (+extras)  │
                     │ secrets: injected by the firewall, never stored inside the sandbox   │
                     └──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Platform facts this plan relies on

Checked against `@vercel/sandbox@2.2.1` (the installed version) and the Vercel Sandbox docs on 2026-11-04. **Items marked ⚠ must be confirmed in the Phase 0 spike.**

- **Named, persistent sandboxes.** `Sandbox.getOrCreate({ name, onCreate, onResume })`. Persistence is the default. The filesystem is snapshotted when the sandbox stops and restored when it resumes. **Processes are not restored**, so `onResume` must restart `next dev`, the proxy and opencode.
- **Session length.** Hobby: 45 minutes per session. Pro and Enterprise: 24 hours. `extendTimeout()` can extend a session up to the plan maximum. When a session ends, the sandbox stops and is snapshotted. It isn't lost.
- **Snapshot expiry.** By default a snapshot expires 30 days after it was last used. This can be changed with `snapshotExpiration` (`0` means never) and `keepLastSnapshots`. A sandbox whose snapshot has expired is removed after 14 days of inactivity.
- **Ports.** Ports are declared when the sandbox is created (`ports: [...]`, and the docs say up to 15). `sandbox.domain(port)` returns `https://…vercel.run`. ⚠ The URL is public; Vercel doesn't add auth.
- **Network policy.** The policy can be an allowlist, and it can **inject credentials**: a `transform` rule sets headers on outgoing requests, so secrets never enter the sandbox. This only works for HTTPS that has SNI. Use `sandbox.update({ networkPolicy })`, because `updateNetworkPolicy` is deprecated.
- **Resources.** 2 GB of memory per vCPU. Max vCPUs: Hobby 4, Pro 8.
- **Pricing (Pro, iad1).** Active CPU is $0.128/hour, and time spent waiting on I/O isn't billed. Provisioned memory is $0.0212/GB-hour, billed while the sandbox is running. A stopped sandbox costs $0. Snapshot storage is $0.08/GB-month.

Things the docs don't answer, which the spike must test:

- ⚠ Can a `*.vercel.run` page be shown in an iframe on our origin? (Check for `X-Frame-Options` and CSP `frame-ancestors` headers.)
- ⚠ Do Next.js HMR websockets stay connected through `*.vercel.run`? The docs only say websockets "can close".
- ⚠ Does credential injection work for `git clone` / `git push` over HTTPS? The sandbox gets a proxy CA (`GIT_SSL_CAINFO` is among the env vars it sets).
- ⚠ How long does a resume take from a snapshot that includes a Next.js `node_modules`, and how big is that snapshot?
- ⚠ Does react-grab work when loaded as a plain `<script>` (see §5.3)?

---

## 4. What exists today, and what happens to it

House rule: **old paths stay as reference code.** Nothing is deleted in this migration. Removing `e2b` dependencies is a separate decision for later.

| Current piece | Fate |
|---|---|
| `services/harness-interface/index.ts` (`runHarness`, `createOpenCodeSnapshot`, `configureGit`, `handleSandboxEgress`, …) | **Reused as the starting point** for the new service. Kept unchanged as the reference version. |
| `app/api/sandboxv3/route.ts` (E2B clone/install/inject/dev/proxy) | Its steps move into the new service. **Kept** as the E2B reference. |
| `app/api/sandboxv3/react-grab-proxy-script.tsx` | **Ported** into the new proxy, which adds HTML injection. |
| `app/api/sandboxv3/react-grab-component.tsx` | **Ported** to a plain-JS bridge script served by the proxy. |
| `services/renderer/rendererV2.tsx` | **Changed:** it calls `/api/devenv` and stops calling `forceRefresh` on `status: 'done'` (hot reload covers that now). The `branch` prop is kept but no longer drives anything. |
| `components/chat/chat.tsx` | **Changed:** `branchValue` becomes "this environment has unpublished changes". The postMessage listener is unchanged. |
| `components/chat/message.tsx` | **Changed:** replaying a `data-harness-interface` part no longer sets the preview's branch. This fixes old chats showing a stale branch. |
| `ai/tools/harness-interface.ts` | **Changed:** calls the in-environment agent instead of `runHarness`. The data part gains `changedFiles`. `branchValue` stays so older saved messages still parse. |
| `components/chat/artifact-actions.tsx` (Publish) | **Changed:** Publish commits and pushes from the environment. A "Changes" view and a Discard action are added. |
| `services/ci-cd/lib/fetch-merge.ts` | Kept. It's no longer used by Publish, but it's still useful for the existing `opencode/run-*` branches. |
| `services/renderer/sandbox-templates/*` (E2B templates) | Kept as reference. Not used by the new path. |
| `services/ci-cd/lib/sandbox-validate.ts` | Untouched (it already uses Vercel Sandbox). |

---

## 5. Target design

### 5.1 New service: `services/dev-environment/`

```
services/dev-environment/
  index.ts           getDevEnvironment, ensureProcesses, syncWithMain,
                     runAgent, getChanges, publish, discard, stop
  network-policy.ts  allowlist + credential-injection rules
  proxy-script.ts    REACTGRAB_PROXY_SCRIPT successor (adds HTML injection)
  bridge-script.ts   plain-JS port of REACT_GRAB_COMPONENT
  types.ts
```

**`getDevEnvironment(repoName)`**
```ts
Sandbox.getOrCreate({
	name: `dev-${repoName}`,
	runtime: "node24",
	ports: [3000, 4096],             // proxy (preview), opencode
	resources: { vcpus: 2 },         // 4 GB; next dev needs the memory
	timeout: 15 * 60 * 1000,         // extended by heartbeats (§5.6)
	networkPolicy: buildNetworkPolicy(),
	snapshotExpiration: 0,           // or 30d default; see open decision D3
	keepLastSnapshots: { count: 1 },
	onCreate: firstTimeSetup,        // clone, npm install, install opencode, write configs
	onResume: ensureProcesses,       // start next dev, proxy, opencode serve
});
```
`firstTimeSetup` uses the steps from `initRepo`, `createOpenCodeSnapshot` and `configureOpenCode`, and the install steps from sandboxv3. It only runs once per repo, not once per edit.

**`ensureProcesses(sandbox)`** is idempotent. It checks each port and starts whatever isn't running:
- `next dev` with `PORT=3001`, `detached: true`
- `node proxy.mjs` on 3000
- `opencode serve --hostname 0.0.0.0 --port 4096` with `OPENCODE_SERVER_PASSWORD`

Then it waits on each port (the `waitForServer` pattern from sandboxv3, and opencode's `/global/health` instead of the `sleep(8000)`).

**The opencode password** is derived, not stored: `HMAC(HARNESS_SECRET, sandboxName)`. The server can rebuild it on every request, and nothing extra goes in the DB.

### 5.2 Network policy and secrets

```ts
allow: {
	"github.com":            [{ transform: [{ headers: { authorization: `Basic ${b64("x-access-token:" + GITHUB_PAT)}` } }] }],
	"*.githubusercontent.com": [],
	"registry.npmjs.org":    [],
	"api.anthropic.com":     [{ transform: [{ headers: { "x-api-key": ANTHROPIC_API_KEY } }] }],
	// + per-repo extras the user's site needs at dev time (open decision D2)
}
```
- opencode's config gets a **placeholder** API key, and the firewall swaps in the real one.
- `git` is set up with no credential store. Delete the `.git-credentials` write from `configureGit`. ⚠ Confirm that credential injection works for git (spike).
- This answers the concern from the audit: the user's dev server and the agent share a sandbox, but the secrets were never in it.

### 5.3 Injecting the selection tools without touching the repo

Today, sandboxv3 writes `ReactGrab.tsx` and patches `app/layout.*`. In a long-lived working copy that's a problem: opencode would see those changes, `git status` would always show changes, and Publish would push them.

**Plan A (preferred): inject through the proxy.** The proxy already sits in front of every request.
- For `text/html` responses, insert `<script src="/__harness/react-grab.js"></script><script src="/__harness/bridge.js"></script>` right after `<head>`. The scripts need to run before React does.
- The proxy serves `/__harness/*` itself: the react-grab global bundle (copied into the sandbox at setup) and the bridge.
- It requests uncompressed responses for HTML (strip `accept-encoding` upstream) so the stream can be edited. It only rewrites the first chunk that contains `<head`.
- `bridge-script.ts` is `REACT_GRAB_COMPONENT` without the React wrapper, using the same postMessage contract (`REACTGRAB_TOGGLE`, `REACTGRAB_HIGHLIGHT`, `REACTGRAB_STATE`, `PLAIN_TEXT_CONTENT`, `REACTGRAB_GRABBED`). **Nothing changes on the parent side.** This is also the place to add `sourceLocation` to `PLAIN_TEXT_CONTENT`.
- There's precedent for this: `app/api/react-grab-script` and `services/react-grab/react-grab-standalone.tsx` were earlier script-based attempts.

**Plan B (fallback if script loading doesn't work, ⚠ spike):** keep the sandboxv3 source injection, but hide it from git: list `ReactGrab.tsx` in `.git/info/exclude`, and inject into the layout by **wrapping** it (generate `app/layout.tsx` → import `./layout.original`) rather than editing it. Then filter both out in `getChanges` and before Publish. It's more fragile, and opencode can still see the files.

### 5.4 The harness running in place

`runAgent({ repoName, chatId, prompt })`:
1. `getDevEnvironment` + `ensureProcesses`.
2. **Lock:** one run at a time per environment, using a `devRunLockedBy` row/column or Redis `SET NX` with a TTL. If it's busy, return a "busy" result to the model.
3. **Sessions:** reuse the chat's opencode session (new `Chat.opencodeSessionId` column), so follow-up messages carry opencode's context, like a Claude Code session. opencode keeps its session data on the sandbox filesystem, so it survives snapshots.
4. `POST /session/:id/message` with the real prompt: the user's message, the `<selected_code_snippet>` and the source location. (That replaces the hardcoded "Hello Donald" line. The commented-out `promptMessage` is the template.)
5. Afterwards, `git status --porcelain` gives `changedFiles`. **No commit, no push.**
6. The tool writes `data-harness-interface { status: "done", branchValue: "", changedFiles }`.

The preview updates itself through hot reload while opencode writes files. Nothing has to restart.

**The 60-second limit.** `/api/chat` has `maxDuration = 60`.
- Step 1: raise it. On Pro with Fluid compute it can go up to 800s. ⚠ Check the project's settings.
- Step 2 (later): make the run asynchronous. The tool calls opencode's async prompt endpoint and returns "started". The UI subscribes to `/api/devenv/events`, which relays opencode's SSE `/event` stream, to show live progress (like Claude Code's tool stream). ⚠ Check the exact endpoint names against the opencode version in the sandbox.

### 5.5 Sync, Changes, Publish, Discard (the git workflow)

These all run as `runCommand` in `/vercel/sandbox` and are exposed through `/api/devenv/*`, with the same auth and repo-ownership checks as the chat pages.

| Action | Commands | Notes |
|---|---|---|
| **Sync with main** (in `onResume`, and before each agent run) | `git fetch origin main` → clean tree: `git merge --ff-only origin/main`; uncommitted changes: `git stash && git merge --ff-only origin/main && git stash pop` | A conflict when popping the stash goes back to the user (keep theirs / take main / ask the agent to fix it). Run `npm install` if the lockfile changed. This fixes the original stale-chat bug. |
| **Changes** | `git status --porcelain`, `git diff` | Powers a new "Changes" panel, the equivalent of looking over the diff on your laptop. |
| **Publish** | Sync first, then `git add -A && git commit -m "<summary>" && git push origin HEAD:main` | Matches your laptop's `git push` → Vercel CI/CD. The commit message comes from the chat (a short model-written summary). |
| **Discard** | `git reset --hard && git clean -fd` | Needs a confirmation dialog. Under Plan B, the injection files are excluded. |

Branches are no longer part of the normal workflow. If you want a review step later, Publish can push `review/<repo>-<ts>` and open a PR instead of pushing to `main`. That's an option to add later, not something the core design depends on.

### 5.6 Lifecycle and cost

- **Opening a chat:** `POST /api/devenv { repoName }` → `getDevEnvironment` (resume or create) → `ensureProcesses` → `syncWithMain` → `{ previewUrl, hasChanges, endsAt }`.
- **Heartbeat:** while the tab is visible, the client sends `PATCH /api/devenv` every ~4 minutes, which calls `extendTimeout`. Without a heartbeat the session times out and **stops and snapshots** ($0 while stopped). This replaces `RendererV2`'s expiry timer and "Sandbox expired" state with "Resuming…".
- **All chats for a repo share one environment**, the way Claude Code sessions share a folder. Unpublished work shows up in every chat for that repo, and the lock in §5.4 stops two runs at once.
- **Rough costs (Pro, 2 vCPU / 4 GB):** memory ≈ $0.085/hour while running, plus active CPU when compiling or running the agent. An hour-long editing session comes to roughly $0.10–0.25. Today, every edit starts a 4 vCPU Vercel Sandbox, reinstalls opencode, and then starts a new 4-CPU E2B sandbox with a full install. A stopped environment only costs snapshot storage (≈ 1 GB × $0.08/month).
- **Hobby plan caveat:** sessions are capped at 45 minutes. Heartbeats can't go past that, so the sandbox stops and resumes, which loses the warm dev server.

### 5.7 Data model changes

```
Chat.opencodeSessionId  text  null        -- §5.4
Repo.devSandboxName     text  null        -- optional; derivable as dev-<name>
Repo.devRunLockedBy     text  null        -- chatId holding the run lock (if not using Redis)
Repo.devRunLockedAt     timestamp null
```
Generate with `pnpm db:generate` → migration `0010_*`.

---

## 6. Phases

Each phase can be released on its own. Phases 2–6 sit behind a flag (`NEXT_PUBLIC_DEV_ENV=vercel`; anything else keeps today's E2B path), so you can switch back at any point.

**Phase 0: Spike (throwaway script, no app changes).** Using `new-test-repo`:
- Create a named sandbox, clone the repo, `npm install`, start `next dev` + the proxy, and expose 3000.
- Load `sandbox.domain(3000)` in an iframe on localhost. Check the headers and confirm HMR survives an edit.
- Try credential injection with `git clone` / `git push` and with opencode → Anthropic.
- Let the sandbox time out, then resume it. Time the resume, check snapshot size, and confirm the files and opencode sessions survived.
- Load react-grab as a `<script>` through the proxy (Plan A).
→ **Gate:** if iframe embedding or HMR fails, stop and rethink the preview (for example, keep E2B only for the preview and sync files to it).

**Phase 1: Fix the selection loop (in the current architecture).** Keep `codeSnippetRef`/`sourceLocationRef` up to date, send `sourceLocation` from the bridge, build the real harness prompt, and only clear the snippet in `onData` for harness parts. These fixes are needed either way.

**Phase 2: Dev environment and preview.** `services/dev-environment` (`getDevEnvironment`, `ensureProcesses`, network policy), `/api/devenv` POST/PATCH/DELETE, and `RendererV2` switched behind the flag. Selection still uses source injection (Plan B) at this point.

**Phase 3: Inject through the proxy (Plan A).** The new proxy and bridge scripts; the source injection is dropped.

**Phase 4: Harness in place.** `runAgent`, the run lock, `Chat.opencodeSessionId`, the switched harness tool, the `message.tsx` replay fix, and a higher `maxDuration`.

**Phase 5: Git workflow.** Sync with `main`, the Changes panel, Publish, and Discard. ArtifactActions Publish is switched over.

**Phase 6: Lifecycle and cleanup.** Heartbeats, a cleanup job for environments idle longer than N days, and making the async agent stream the default. Update ARCHITECTURE.md (mark the E2B and `runHarness` paths as legacy), then turn the flag on by default.

---

## 7. Open decisions

- **D1. Environment scope.** One per repo (the `Repo` table has a single `userId`, so that's effectively one per owner). Admins viewing a repo would share it. Is that OK?
- **D2. Network openness.** A strict allowlist is safest. But the user's site may call its own APIs, fonts or CMS while running in dev, and those would be blocked. Options: allowlist plus per-repo extras, or allow-all for everything that doesn't need a secret (secrets are injected anyway).
- **D3. Snapshot expiry.** Never expire (`0`, small storage cost) or 30 days (unpublished work is lost after a month of inactivity). An optional middle ground: push a `wip/<repo>` checkpoint branch before expiry.
- **D4. Publish target.** Push straight to `main` (like your laptop), or a branch + PR for review.
- **D5. Existing `opencode/run-*` branches.** Leave them, or offer a one-time "merge or delete" cleanup using `FetchMerge`.
- **D6. Plan tier.** Pro is assumed (24-hour sessions, 8 vCPU). Hobby works, but with 45-minute sessions.




---




## 8. Phase 0 test results (2026-11-04)

Run against `PawPawLabs/new-test-repo` (Next 16.2.10, Turbopack) in a sandbox named `spike-dev-new-test-repo`: 2 vCPU, `persistent: true`, iad1. Credentials came from the `SANDBOX_VERCEL_*` env vars. The sandbox was deleted afterwards. The throwaway scripts were not added to the repo.

| Check | Result |
|---|---|
| `git clone` with **no credentials in the sandbox** (GitHub `Authorization` injected by the firewall) | ✅ worked. There's no `~/.git-credentials`. The sandbox sets `GIT_SSL_CAINFO`, `NODE_EXTRA_CA_CERTS`, `NPM_CONFIG_CAFILE` etc. automatically. |
| `git push --dry-run` with the injected credentials | ✅ authenticated (`* [new branch]`, exit 0). Nothing was pushed. |
| `api.anthropic.com/v1/models` with no key in the sandbox (`x-api-key` injected) | ✅ 200 |
| A domain not on the allowlist (`example.com`) | ✅ blocked (curl exit 6) |
| `npm install` (app) | ~21s. ⚠ This **changed `package-lock.json`**. Use `npm ci`, or the working tree looks dirty from the start. |
| `next dev` ready on a cold first boot | ~40s (first compile included) |
| `*.vercel.run` response headers | ✅ No `X-Frame-Options` and no CSP `frame-ancestors`. It's served by `server: Vercel`. |
| Shown in an iframe on another origin (`example.com` parent, same `sandbox=` attributes as `RendererV2`) | ✅ rendered |
| HTML injection through the proxy (§5.3 Plan A) | ✅ `<script>` tags are added right after `<head>`. **`git status` stays clean.** |
| react-grab loaded as a `<script>` (`react-grab/dist/index.global.js`) | ✅ `window.__REACT_GRAB__` exists, with `activate`, `deactivate`, `registerPlugin`, `getSource`, … Register plugins with **`__REACT_GRAB__.registerPlugin`** (there's no `window.ReactGrab`). |
| Parent → iframe `REACTGRAB_TOGGLE`, and iframe → parent `REACTGRAB_STATE` | ✅ |
| Click → `PLAIN_TEXT_CONTENT` | ✅ the snippet **plus `getSource()` → `{ filePath: "app/page.tsx", lineNumber: 128, columnNumber: 19, componentName: "Home" }`**. That's the missing `sourceLocation`. |
| Hot reload inside the iframe after editing a file in the sandbox | ✅ the heading changed in about a second, with no full page reload (the bridge didn't load a second time) |
| `stop()` → automatic snapshot | ✅ 4.2s. The snapshot is **622 MB** (≈ $0.05/month). Default expiry is 30 days. |
| Resume (`Sandbox.get({ resume: true })`) | ✅ **1.3s.** The same preview URL. Files in `/vercel/sandbox` **and** `$HOME` survived, along with `node_modules` and the **uncommitted edit**. |
| Processes after resume | Gone, as documented. After restarting them, `next dev` was ready in 593ms and the first page loaded in ~0.7s. |
| Long-running processes started with `bash -lc "nohup … &"` | ⚠ **Unreliable.** One start failed with "Stream ended before command finished" and the proxy never came up. `runCommand({ cmd, args, cwd, detached: true })` worked. **Use `detached: true` in `ensureProcesses`.** |
| Deleting the sandbox | It took ~20s before the preview URL returned 404. |

**What this changes in the plan:**
- Plan A (§5.3) is confirmed, so Plan B isn't needed. Port the bridge to use `__REACT_GRAB__.registerPlugin` and send `getSource()` as `sourceLocation`.
- The bridge must clear the clipboard. react-grab writes to the **user's OS clipboard** on every grab. `REACT_GRAB_COMPONENT` already handles this, so carry its `clearClipboard` over.
- `firstTimeSetup`: use `npm ci`. Install react-grab into a tools folder **outside** the repo (`/vercel/sandbox/.harness`). The first `npm install` there failed silently, so check the result.
- `ensureProcesses`: use `detached: true` and check each port. Don't use shell backgrounding.
- Cold start (create → preview ready) is about 1 minute. Every later open is about 2–3 seconds (1.3s resume plus process restart). Show "Starting your dev environment…" only on the first open.
- Not tested yet: opencode inside the dev environment, and `next/font/google` or other dev-time fetches under a strict allowlist (D2). The spike allowed `fonts.googleapis.com` and `fonts.gstatic.com`.




---




## 9. Implementation notes (2026-11-04)

**How the build differed from the plan**
- **No DB migration (§5.7).** The per-chat opencode session IDs live in `.harness/sessions/<chatId>`, and the run lock is `.harness/run.lock`, both inside the sandbox. They survive snapshots, and the shared Postgres didn't need a migration.
- **Setup is guarded by a marker file**, not `onCreate`, so a setup that dies halfway finishes on the next open.
- **The flag is on by default.** `DEV_ENV_MODE` is `vercel` unless `NEXT_PUBLIC_DEV_ENV=e2b`.
- **Decisions D1–D6 used the plan's defaults:**
  - D1: one environment per repo.
  - D2: an allowlist plus `DEV_ENV_EXTRA_ALLOWED_DOMAINS`.
  - D3: snapshots never expire, and only the latest is kept.
  - D4: Publish pushes straight to `main`.
  - D5: the old `opencode/run-*` branches are left alone.
  - D6: Pro is assumed.
- **Not built yet:**
  - running the agent asynchronously and streaming opencode's `/event` feed (`maxDuration` was raised to 300 instead)
  - a cleanup job for abandoned environments

**Found while testing, and fixed**
- **Extra hosts the allowlist needs.** opencode's installer needs `api.github.com`. `opencode serve` fetches `models.opencode.ai` on every start, and while that fails, authenticated requests (including `/global/health`) **hang**. Both are now allowed, and the network policy is re-applied on every open so existing environments pick up changes.
- **Two opens racing on a new repo** both try to create the sandbox. The loser now falls back to `Sandbox.get`.
- **Output trimming.** `sh()` used `trim()`, which removed the leading space from `git status --porcelain` and turned `app/page.tsx` into `pp/page.tsx`. It now uses `trimEnd()`.
- **The Next dev server served a stale build** of `services/dev-environment/index.ts` after edits. Restart `pnpm dev` after changing it.

**Test results on `new-test-repo`**

| Check | Result |
|---|---|
| First open (create, clone, `npm ci`, react-grab, opencode, first compile) | ✅ about 1–2 min, including one retry after the allowlist fix |
| Selection through the proxy-injected bridge | ✅ snippet plus `sourceLocation` `app/page.tsx:128:19`, with no files added to the repo |
| Agent run → preview | ✅ one run, no branch, no push. The preview hot-reloaded within seconds. |
| Changes dialog | ✅ file list and colored diff |
| Stop → reopen | ✅ **11s** (get 0.2s, policy 0.6s, setup check 2s, processes 6.4s, sync 1.3s). Same preview URL, and the uncommitted edit survived. |
| Discard | ✅ working tree clean, and the preview hot-reloaded back |
| Follow-up with no selection ("change that same heading") | ✅ the agent found the right heading through the chat's opencode session |
| Publish (Changes dialog) | ✅ commit `7e68dd4` by `harness-bot` on `main`, touching only `app/page.tsx`. The environment was left clean with `HEAD == origin/main`. Vercel's GitHub integration built it and deployed it to **Production** (status: success). |

