# CLAUDE.md

Harness-UI is a Next.js 16 app. Each site has one sandbox on Modal (its "dev environment") holding the working copy, `next dev` and opencode; when it ends its files are saved, and the next open starts a new one from them. The user clicks a component in the live preview and describes a change in chat. opencode edits the files in place, and the preview hot-reloads. The user then reviews the change and publishes it, which pushes to `main`.

**Before you work on the chat, renderer, sandbox or harness code, read [ARCHITECTURE.md](ARCHITECTURE.md).** It covers both flows, the iframe `postMessage` contract, environment variables, which files are current and which are legacy, and known gaps.

## House rules

- **Don't remove code you don't understand.** Unused props, parameters, state, return values and commented-out blocks are often there on purpose for upcoming features. Ask before deleting them.
- **Keep the spacing system.** Runs of 4–6 blank lines separate major sections, 2 blank lines separate steps, and `////` banners and `// ====` step headers mark important spots. Match this in new code. Don't collapse it.
- **Don't run `pnpm format` (ultracite/biome) across the repo.** It would reflow the whitespace and change tabs to spaces. Match the indentation of the file you're in (most core files use tabs).
- Debug logs use `console.log("---------- Label: ", value)`. When a log is no longer needed, comment it out instead of deleting it.
- New sandbox, renderer and harness work goes in the current path: `services/harness/` (its browser half, the preview, is `services/harness/preview/`) and `app/api/devenv/`. The older paths are kept for reference only and are not served: the E2B and earlier sandbox routes now live in `legacy/api/`, the Vercel Sandbox provider in `legacy/dev-environment-vercel/` and the other Vercel Sandbox code (`runHarness`, the old new-site check) in `legacy/vercel-sandbox/` (see `legacy/README.md`; `legacy/` is not type-checked, and Vercel Sandbox is not used anywhere), alongside `renderer.tsx`, `runHarness` and `services/react-grab/*`. Anything put back under `app/api/` must call `authorizeRepo` first.
- Anything drawn inside the preview (an outline, label, button or card made by `bridge-script.ts`) follows `.claude/skills/preview-tool-design/` (the `preview-tool-design` skill): use the `look*` helpers, never a colour, border or shadow written by hand. Read its `design.md` first.
- Code written into the sandbox (`proxy-script.ts`, `bridge-script.ts`, `fresh-styles-script.ts`, `providers/modal/supervisor-script.ts`, `providers/docker/proxy.ts`, `providers/docker/image.ts`) lives in `String.raw` template strings, so it can't contain backticks or `${`. Run `node --check` on it after editing.

## Commands

```bash
pnpm dev          # next dev --turbo
pnpm build        # runs DB migrations, then next build
pnpm db:generate  # drizzle-kit generate (after editing lib/db/schema.ts)
pnpm db:migrate   # refused against production from a laptop; the deploy build migrates production
pnpm lint         # ultracite check (read-only)
pnpm test:unit    # tests/unit: the harness boundary check (services/harness imports nothing from the app except through its two app.ts files). The older unit tests were removed with the tests/ folder.
```

Use `pnpm`, not npm or yarn. Secrets live in `.env.local`. Never commit it.

## Where things are

- `components/chat/chat.tsx`: `<Chat/>`, the shared state hub
- `services/harness/` + `app/api/devenv/`: the dev environment (sandbox lifecycle, proxy, agent, git sync/publish/discard). It must stay copyable: only `app.ts` and `preview/app.ts` may import from the app, imports inside it are relative, and flows call steps, never the reverse (`services/harness/README.md`; `tests/unit/harness-boundary.test.ts` checks the imports)
- `services/harness/providers/`: the sandbox service behind one interface, chosen by `DEV_ENV_PROVIDER`; `modal/` is the provider in use, `docker-sandboxes/` (local, Docker Sandboxes) and `docker/` (local, plain Docker containers with a key-holding proxy) are built but have never run against the real thing (the retired Vercel Sandbox provider is in `legacy/dev-environment-vercel/`)
- `services/harness/preview/renderer.tsx`: live preview iframe (`preview/app.ts` is its only link to the app)
- `app/api/chat/route.ts` → `ai/tools/harness-interface.ts` → `runAgent()`: chat → opencode (`ai/tools/harness-prompt.ts` builds what it is told)
- `components/chat/changes-dialog.tsx`: review, publish, discard
- `components/chat/page-tools.tsx` + `lib/page-tools/`: the page tools (Open Graph, Accessibility Audit, Layout Shift) in the bar's "⋯" menu
- `lib/db/`: Drizzle schema and queries
