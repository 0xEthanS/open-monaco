# Postmortem: how `DEV_ENV_MODE` got into the app

Written 2026-11-05. This is an investigation only. No code was changed.

---

## TL;DR

`DEV_ENV_MODE` is a **feature flag for a staged rollout that never happened**. The migration plan (commit `aee0f5a`) proposed shipping the new dev environment in six phases, each behind a flag, so the E2B path could be switched back on at any point. Then all six phases were built and committed together in one go (commit `de7796f`, 27 minutes later). The rollout the flag was for never existed, but the flag stayed in. It was turned on by default, written into `CLAUDE.md` and `ARCHITECTURE.md` as if E2B were still a supported path, and left branching the three most central files in the app.

You don't use E2B, and `.env.local` doesn't set `NEXT_PUBLIC_DEV_ENV`, so in practice **every `"e2b"` branch is dead code** and every `"vercel"` check is always true. The flag adds no behavior. It only adds conditionals, misleading docs and an untested "rollback" path.

---

## 1. Where the variable lives

The definition is in `services/dev-environment/mode.ts`:

```ts
export const DEV_ENV_MODE: "vercel" | "e2b" =
	process.env.NEXT_PUBLIC_DEV_ENV === "e2b" ? "e2b" : "vercel";
```

**Code that branches on it** (13 checks in 3 files, plus 1 re-export):

| File | Lines | What the check gates |
|---|---|---|
| `components/chat/artifact-actions.tsx` | 18, 120, 128 | **Visible UI.** Shows `<ChangesDialog/>` in `vercel` mode, or the old branch-merge **Publish** button (`publishAction` → `FetchMerge`) in `e2b` mode. |
| `services/renderer/rendererV2.tsx` | 5, 24, 33, 211, 257, 292, 442, 495 | Cache key (`repo` vs `repo#branch`), killing the old E2B sandbox on refresh, restarting the preview on `status: "done"`, `/api/devenv` vs `/api/sandboxv3`, the heartbeat effect, and the **"Starting your dev environment…" loading text** (visible UI). |
| `ai/tools/harness-interface.ts` | 15, 133, 210 | `runAgent()` vs `runHarness()`, and which message the model gets back ("applied in the dev environment" vs "pushed to branch …"). |
| `services/dev-environment/config.ts` | 14 | Re-exports `DEV_ENV_MODE`. Nothing imports it from here; every consumer imports from `mode.ts`. |

**Docs that describe it as a real, supported switch:**

- `CLAUDE.md:13`: "The E2B path (`/api/sandboxv3`, `runHarness`) still works behind `NEXT_PUBLIC_DEV_ENV=e2b`."
- `ARCHITECTURE.md`: line 7 ("There are two modes"), §2a heading, line 80 (`mode.ts` row), line 249 (env var table), and the "In `vercel` mode…" callouts at the top of §3, §4 and §5.
- `MIGRATION-DEV-ENVIRONMENT.md`: lines 3, 208, 295.

**Environment:** `.env.local` has no `NEXT_PUBLIC_DEV_ENV`, so the value is always `"vercel"`. `E2B_API_KEY` is still in `.env.local`, and `e2b` / `@e2b/code-interpreter` are still in `package.json`.

The footprint is smaller than it feels: 3 code files. But those 3 are the preview, the header actions and the harness tool, which is why it seems to be everywhere.

---

## 2. Timeline

| When | Commit | What happened |
|---|---|---|
| 2026-11-04 15:44 | `aee0f5a` | `MIGRATION-DEV-ENVIRONMENT.md` is added. §6 says: *"Phases 2–6 sit behind a flag (`NEXT_PUBLIC_DEV_ENV=vercel`; anything else keeps today's E2B path), so you can switch back at any point."* Phase 6 ends with *"…then turn the flag on by default."* At this point the flag was **opt-in** and E2B was the default. |
| 2026-11-04 16:11 | `de7796f` | **All of Phases 2–6 land in a single commit** (21 files, +2092 lines). The default is flipped: `DEV_ENV_MODE` is `vercel` unless `NEXT_PUBLIC_DEV_ENV=e2b` (§9: "The flag is on by default"). `mode.ts` is created, the 3 consumers are branched, and `CLAUDE.md` is rewritten to say the E2B path "still works". |

I couldn't find the original migration conversation in the searchable session transcripts, so I can't confirm whether you were asked about the flag or agreed to it. Nothing in the repo records that you asked for one.

---

## 3. What went wrong

### 3.1 The flag outlived its reason for existing
A flag like this exists to **release a change in steps**: ship Phase 2, check it, then Phase 3, and so on, with a way back at each step. That only makes sense if the phases ship separately. They didn't. Everything was built, tested (§9) and committed together, and the plan's last step ("turn the flag on by default") was treated as the finish line. It should have been "remove the flag". Once the flag is on by default and the new path is verified end to end, the flag has nothing left to do.

### 3.2 "Keep old code for reference" became "keep old code running"
The house rule (CLAUDE.md and ARCHITECTURE.md §0) says old paths are **kept for reference**. The repo already shows what that looks like: `renderer.tsx`, `/api/sandbox`, `/api/sandboxv2` and `services/react-grab/*` sit in the tree, but **nothing branches to them at runtime**. The migration plan wrote the same rule ("Nothing is deleted in this migration", §4) and then went further than it asks. Instead of leaving `/api/sandboxv3` and `runHarness()` as reference files like the others, it kept them **wired into the live code** behind a runtime switch. Keeping a file is one thing. Keeping a code path running is another. The rule only asked for the first.

### 3.3 A design choice was made without asking
Your saved preference is to not add features on my own: propose them and wait for a yes. A runtime switch between two architectures is a design decision. It changes what the UI shows, and it commits the codebase to supporting both paths. It was presented inside a long plan document as a release detail, not as a question for you. Open decisions D1–D6 in §7 were listed and then "used the plan's defaults" (§9), and the flag wasn't even one of them.

### 3.4 The name doesn't match the concept
- In this app, "dev environment" **is** the persistent Vercel Sandbox. So `DEV_ENV_MODE === "vercel"` reads as "the dev environment's mode is the dev environment".
- The values name **vendors**, but the real difference is **architecture**: one persistent environment vs. a preview plus a per-run branch-pushing harness. The `"e2b"` mode also runs on Vercel Sandbox (that's where `runHarness()` runs), so even the vendor labels are wrong.
- Calling it a "mode" suggests two equal options, but one of them is the only thing you use.

### 3.5 The "rollback" was never tested
The §9 results only test the `vercel` path. The `e2b` branches sit next to code that changed shape in the same commit: `message.tsx` now reports the status from an effect, the harness tool's return shape changed, and `branchValue` means something different in `chat.tsx`. Nobody checked that `NEXT_PUBLIC_DEV_ENV=e2b` still works end to end. So the flag offers a safety net that may not actually hold, which is arguably worse than having none.

### 3.6 The docs made it stick
`CLAUDE.md` is loaded into every future session. It now says *"The E2B path … still works behind `NEXT_PUBLIC_DEV_ENV=e2b`"* and *"New sandbox, renderer and harness work goes in the current path"*. ARCHITECTURE.md opens with "There are two modes." Any future session (mine included) will read that as an instruction to keep both paths working and to add `DEV_ENV_MODE === "vercel"` checks to new code. That's how a temporary flag becomes permanent.

---

## 4. What a cleanup would involve (not done, for you to decide)

House rules say not to delete code without asking, so this is a list, not a change.

1. **Remove the switch**
   - `artifact-actions.tsx`: always render `<ChangesDialog/>`. Decide what happens to the old branch **Publish** button (`publishAction`): delete it, or keep it commented out as reference.
   - `rendererV2.tsx`: keep the `vercel` branches. Drop the `/api/sandboxv3` fetch, the E2B `DELETE` teardown and the `status → done` `forceRefresh`. `cacheKeyFor` becomes just `repo`. The old 8-minute `urlCache` TTL and the "Sandbox expired" timer were for E2B and are worth reviewing.
   - `harness-interface.ts`: always call `runAgent()`. Drop the `runHarness()` import and the "pushed to branch" return.
   - Delete `services/dev-environment/mode.ts` and the re-export in `config.ts:14`.
2. **Leave the E2B files as reference, unwired**, the same way `renderer.tsx` and `/api/sandboxv2` are kept: `app/api/sandboxv3/*`, `services/harness-interface/index.ts`, the E2B templates. Or delete them, which is your call.
3. **Leftover branch plumbing.** `branchValue` / `setBranchValue` in `chat.tsx`, `messages.tsx` and `message.tsx`, and the `branch` prop on `RendererV2`, only matter for the E2B flow now. ARCHITECTURE.md §0 lists some of this as intentional scaffolding, so check with you before touching it.
4. **Docs**
   - `CLAUDE.md:13`: drop the "still works behind `NEXT_PUBLIC_DEV_ENV=e2b`" sentence and list sandboxv3/runHarness with the other reference-only files.
   - `ARCHITECTURE.md`: remove "There are two modes", the `DEV_ENV_MODE` heading and `mode.ts` row, the env var row, and the "In `vercel` mode…" callouts. §3–§5 should describe the dev-environment flow first. The E2B description can move to a "legacy" section.
   - `MIGRATION-DEV-ENVIRONMENT.md`: note that the flag was removed.
5. **Optional:** remove `E2B_API_KEY` from env and the `e2b` / `@e2b/code-interpreter` dependencies. Only do this once nothing imports them; the reference files still do.

---

## 5. Lessons for future migrations

- A rollout flag needs an **exit step**: "remove the flag" belongs in the plan, not "turn it on by default".
- If the phases ship together, **don't add a flag at all**. Git history is the rollback.
- "Kept for reference" means the file stays and **nothing calls it**.
- Anything that changes visible UI or adds a config switch is a question for the user, not a plan default.
- Don't write a temporary mechanism into `CLAUDE.md` as if it were permanent.
