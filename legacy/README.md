# Legacy code, kept for reference

Nothing in this folder is served or imported by the app.

`legacy/api/` holds route handlers that used to live under `app/api/`. They were
moved here because every file under `app/api/` is a live endpoint, and these
had no check on who owns the site they were asked about: any signed-in user
could call them with any repository name.

| Folder | What it was |
|---|---|
| `api/sandbox`, `api/sandboxv2` | The first two preview routes (`renderer.tsx` calls `/api/sandboxv2`). |
| `api/sandboxv3` | The E2B preview route: clone, install, inject react-grab, start the dev server. |
| `api/chatyaya` | An earlier chat route. |
| `api/react-grab-script`, `api/react-grab-styles` | Served a react-grab bundle to previews. |

To bring one back, move it under `app/api/` again and add `authorizeRepo`
(`app/api/devenv/authorize.ts`) before it does anything with a repository.

## `dev-environment-vercel/`: the dev environment on Vercel Sandbox

Retired on 2026-11-26. Until then every site's dev environment (the working
copy, `next dev`, the proxy and opencode) ran in one persistent Vercel Sandbox
per site. It now runs on Modal (`services/dev-environment/providers/modal/`).

| File | What it was |
|---|---|
| `vercel.ts` | The Vercel provider: get-or-create a named persistent sandbox, top its session back up to 15 minutes on every open and heartbeat, switch push access on for a Publish, delete it for a rebuild, and look at a running one without waking it. |
| `network-policy.ts` | Vercel's egress rules: the list of hosts a sandbox may reach, and the credentials added on the way out, each attached to exact paths and methods (the GitHub token only to one repository's clone and push addresses, the Anthropic key only to `POST /v1/messages`). |

Nothing was rewritten to retire them: they were moved here and the chooser
stopped naming them. `vercel.ts` implemented the provider interface
(`services/dev-environment/providers/types.ts`) as it stood that day.

**What Vercel had that Modal does not** (the reasons to look here again):

- A list of allowed hosts and secrets added outside the sandbox, both at once.
  Modal gives one or the other; secrets outside was chosen, so a Modal
  sandbox can reach any host.
- A credential attached to a path and a method. Modal attaches by domain, so
  the organisation's `GITHUB_PAT` is not used there: each site gets a
  one-hour GitHub App token for its own repository.
- A sandbox that stops and wakes as the same sandbox, with the same preview
  address. A Modal sandbox ends and a new one starts from its saved files,
  at a new address; those files are kept for 30 days.

**To bring it back:** install `@vercel/sandbox` again, move the two files
back under `services/dev-environment/` (this folder is left out of the type
check, so first make them compile against the interface as it is now), set
`SANDBOX_VERCEL_TOKEN`, `SANDBOX_VERCEL_TEAM_ID` and
`SANDBOX_VERCEL_PROJECT_ID` (`vercel.ts` reads them itself), and answer with
`vercelSandboxes` in `services/dev-environment/providers/index.ts`. A site's
unpublished changes do not follow it across: each provider keeps its own
copy of the working copy, so publish or discard first.

## `vercel-sandbox/`: the last other uses of Vercel Sandbox

Retired on 2026-11-26, the same day, when Vercel Sandbox was dropped
altogether. The `@vercel/sandbox` package is no longer installed and the app
reads none of the `SANDBOX_VERCEL_*` settings.

| File | What it was |
|---|---|
| `sandbox-validate.ts` | The check a new site's files go through before it is deployed: write them into a throwaway sandbox, `pnpm install`, `pnpm run build`. It was live until the day it moved. Its replacement has the same name and place (`services/ci-cd/lib/sandbox-validate.ts`) and runs in a Modal sandbox. |
| `fetch-validate-sandbox.ts` | An older validate-and-preview function. Nothing imported it. |
| `harness-interface/` | The older harness run (`runHarness`, `mergeAndCleanup`): a fresh sandbox per request that cloned the repository, ran opencode and pushed a branch. Replaced by the dev environment (`runAgent`). `ai/tools/harness-interface.ts` still imported `runHarness` without calling it; that import was removed. |

## The type check

`legacy/` is left out of the type check (`"exclude"` in `tsconfig.json`), as of
2026-11-26. The files here import a package that is no longer installed and
were written against code that has since moved on, so they are for reading,
not for compiling. Anything brought back has to be made to compile first.
