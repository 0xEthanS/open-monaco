# Harness-UI

Harness-UI is a web app for editing Next.js websites by pointing at them and describing a change. Each site gets one sandbox on Modal, its "dev environment", which holds a git working copy of the site, a running `next dev` and the opencode coding agent. In the editor you click a component in the live preview and say in chat what should change; opencode edits the files in the sandbox and the preview hot-reloads. When you are happy with the result you review the changes and publish them, which commits and pushes to the site's `main` branch.

Status: in active development. Parts of the system are new and some paths are noted in [ARCHITECTURE.md](ARCHITECTURE.md) as not yet tried end to end; see its "Known gaps and open threads" section before relying on it.




## Prerequisites

### Tools

- **Node.js 20.9 or later.** This is the minimum for Next.js 16. The repository does not pin a Node version (no `engines` field or `.nvmrc`). The sandboxes themselves run Node 24 (`services/dev-environment/providers/modal/image.ts`).
- **pnpm 9.** `package.json` sets `"packageManager": "pnpm@9.12.3"`, so `corepack enable` gives you the right version. Do not use npm or yarn.
- **git.**

### Accounts and services

The core flow (sign in, open a site, change it in chat, publish) needs:

- **PostgreSQL.** Users, sites, chats, messages, agent runs and the rest of the app's data (Drizzle ORM).
- **A GitHub organisation** that holds the sites' repositories. Each site is one repository with a `main` branch.
- **A GitHub personal access token** for that organisation. The app's own GitHub calls (listing the organisation's repositories, checking a repository exists, reading a site's commit history) go through Octokit with it.
- **A GitHub App** installed on the organisation's site repositories. Each sandbox gets short-lived tokens from it that reach only its own repository.
- **Modal.** Runs the sandboxes (one per site) and the build check for new sites.
- **An Anthropic API key.** The chat model, and the coding agent inside the sandboxes. You can give the sandboxes a separate key with its own spend limit.

Needed only for particular features:

- **Vercel (API token and team id).** Linking a site from the admin dashboard creates a Vercel project for the site's repository and deploys it.
- **Vercel AI Gateway.** Generates chat titles and runs the artifact model (`ai/providers.ts`).
- **Vercel Blob.** File uploads attached in chat (`app/api/files/upload/route.ts`).
- **Cloudflare R2 bucket** and the address it is served at. Photo uploads for sites that keep their media in the shared bucket (`services/media-storage/`).
- **Redis.** Resumable chat streams. Optional; the chat works without it.




## Setup

### 1. Clone and install

```bash
git clone <this repository's URL> harness-ui
cd harness-ui
corepack enable
pnpm install
```


### 2. Create `.env.local`

```bash
cp .env.example .env.local
```

Fill it in as you go through the steps below. Every variable is described in a comment in `.env.example`. The app, `drizzle.config.ts` and `lib/db/migrate.ts` all read `.env.local`. Never commit it.


### 3. Set up the database

Create an empty PostgreSQL database and put its connection string in `POSTGRES_URL`. Then apply the migrations in `lib/db/migrations/`:

```bash
pnpm db:migrate
```

If `POSTGRES_URL` is unset the script skips the migrations rather than failing, so check its output says it ran them.

If you also have a production database, set `PRODUCTION_POSTGRES_HOST` to its host name. `pnpm db:migrate`, `db:push` and `db:up` then refuse to change it from your machine unless you set `ALLOW_PRODUCTION_MIGRATE=1` (`lib/db/target.ts`), and the app logs at startup whether a local run is pointed at production data.


### 4. Set up authentication

Sign-in uses Auth.js (`next-auth` v5) with email and password (`lib/auth/auth.ts`).

- Set `AUTH_SECRET` to a long random string, for example:

  ```bash
  openssl rand -base64 32
  ```

  The same secret also derives each sandbox's opencode password, unless you set `HARNESS_SECRET` (`services/dev-environment/config.ts`).
- Set `ADMIN_EMAIL` to the email address of the account that should be the admin. There is one admin, identified by this address (`lib/auth/admin.ts`). If it is unset, nobody is an admin.


### 5. Set up GitHub

1. Create (or choose) a GitHub organisation to hold the site repositories, and set `GITHUB_ORGANIZATION` to its name.
2. Create a personal access token that can read the organisation's repositories, and set `GITHUB_PAT`.
   > **Not documented yet:** the exact token type and scopes. The code uses it to list the organisation's repositories, read repositories and commits, create a repository in the organisation and push commits to it (`services/ci-cd/lib/github.ts`).
3. Create a GitHub App with one repository permission, **Contents: Read and write**, and install it on every site repository in the organisation (`services/ci-cd/lib/github-app.ts`). Then set:
   - `GITHUB_APP_ID`: the App's numeric id.
   - `GITHUB_APP_PRIVATE_KEY`: a private key generated for the App. Paste the `.pem` file's text with real line breaks or with `\n` written out, or base64-encode the whole file.

   Without the App, opening a site's sandbox fails with a message saying so.

Always set `GITHUB_ORGANIZATION`. Where it is unset, some of the code falls back to the original author's organisation name instead of failing.


### 6. Set up Modal

Create a Modal account and an API token, and set:

- `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`: read by the `modal` SDK itself.
- `MODAL_APP_NAME` (optional): the Modal app the sandboxes belong to. Defaults to `harness-dev-env`.

Nothing has to be created in Modal by hand. The app is created if it is missing, the sandbox image is built from `services/dev-environment/providers/modal/image.ts` on first use, and the secrets the sandboxes need (the Anthropic key and a per-site GitHub token) are written to Modal's secret store by `services/dev-environment/providers/modal/provider.ts`.


### 7. Set up the model keys

- `ANTHROPIC_API_KEY`: used by the chat model (`ai/providers.ts`) and, unless the next one is set, by the coding agent in the sandboxes.
- `SANDBOX_ANTHROPIC_API_KEY` (optional, recommended): the key the sandboxes use instead. A sandbox can reach any host, and Modal attaches the key to every request to `api.anthropic.com`, so a separate key with its own spend limit is the bound on what a misled agent can spend.
- `AI_GATEWAY_API_KEY`: for the chat title and artifact models, which go through the Vercel AI Gateway. On a Vercel deployment the gateway can authenticate with Vercel's own OIDC token instead.


### 8. Optional features

Set these only if you need the feature. See `.env.example` for each.

- **Linking sites from the admin dashboard:** `VERCEL_TOKEN`, `VERCEL_TEAM_ID` (`services/ci-cd/lib/vercel-project.ts`).
  > **Not documented yet:** what Vercel needs in order to create a project from a repository in your organisation (for example, access to the organisation's repositories through Vercel's GitHub integration), and which scopes the token needs.
- **Chat file uploads:** a Vercel Blob store token (`BLOB_READ_WRITE_TOKEN`, read by the `@vercel/blob` SDK).
- **Photos for sites that use the shared media bucket:** `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (an R2 API token with object read and write) and `MEDIA_BASE_URL` (the address the bucket is served at).
- **Resumable chat streams:** `REDIS_URL`.


### 9. Create the first account

Public sign-up is switched off (`REGISTRATION_ENABLED = false` in `lib/constants.ts`). The admin creates accounts from the **Users** section of the admin dashboard (`/dashboard/admin`), but the admin needs an account to sign in first.

> **Not documented yet:** how the first account is meant to be created. There is no seed script. One way that follows from the code: temporarily set `REGISTRATION_ENABLED` to `true`, register at `/register` with the address you put in `ADMIN_EMAIL`, then set it back to `false`.

New accounts are "regular" (starting with 20,000 credits) or "preview" (2,000 credits); each completed agent run costs a flat fee in credits, and each account's real model spend is capped per 24 hours (`lib/credits.ts`). The admin is exempt from both.


### 10. Run the app

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in.


### 11. Add a site

A site is a Next.js website in a repository in your GitHub organisation, owned by one user (the `Repo` table).

1. Make sure the GitHub App is installed on the repository.
2. On `/dashboard/admin`, in **Websites**, link the repository to a user. This creates a Vercel project for the repository, deploys it, and records the owner.
3. The owner then opens the site from their dashboard. The first open of a site creates its sandbox, clones the repository and installs its packages, so it takes longer than later opens.

The admin dashboard can also rebuild a site's environment (deletes the sandbox and everything unpublished in it), unlink a site, and scan a site's code with React Doctor.




## Environment variables

The full list, with a comment on each, is in [`.env.example`](.env.example). ARCHITECTURE.md, section 7, says which code reads each one.

The core flow does not work without these:

| Variable | What it is |
|---|---|
| `POSTGRES_URL` | PostgreSQL connection string. |
| `AUTH_SECRET` | Auth.js signing secret. Also derives the sandboxes' opencode passwords unless `HARNESS_SECRET` is set. |
| `ADMIN_EMAIL` | Email address of the single admin account. |
| `ANTHROPIC_API_KEY` | Anthropic key for the chat model (and the sandboxes, unless `SANDBOX_ANTHROPIC_API_KEY` is set). |
| `GITHUB_ORGANIZATION` | The GitHub organisation that holds the site repositories. |
| `GITHUB_PAT` | GitHub token for the app's own GitHub API calls. |
| `GITHUB_APP_ID` | Id of the GitHub App installed on the site repositories. |
| `GITHUB_APP_PRIVATE_KEY` | That App's private key. |
| `MODAL_TOKEN_ID` | Modal API token id. |
| `MODAL_TOKEN_SECRET` | Modal API token secret. |




## Common commands

```bash
pnpm dev          # next dev --turbo, on http://localhost:3000
pnpm build        # runs the database migrations, then next build
pnpm db:generate  # drizzle-kit generate: write a migration after editing lib/db/schema.ts
pnpm db:migrate   # apply migrations to the database in POSTGRES_URL
pnpm lint         # ultracite check (read-only)
pnpm test:unit    # unit tests in tests/unit (about a minute, no network)
```

- `pnpm build` migrates the database in `POSTGRES_URL` before building. Run it locally only against a database you mean to change.
- `pnpm db:migrate` refuses to change the production database from a laptop (see step 3); the deploy build migrates production.
- Do not run `pnpm format` (ultracite/biome) across the repository. It would reflow the deliberate blank-line spacing and change tabs to spaces. Match the indentation of the file you are editing.




## Project layout

| Path | What it is |
|---|---|
| `components/chat/chat.tsx` | `<Chat/>`, the shared state hub of the editor. |
| `services/dev-environment/` | The dev environment: sandbox lifecycle, preview proxy, the agent, git sync, publish and discard. |
| `services/dev-environment/providers/` | The sandbox service behind one interface; `modal/` is the provider in use. |
| `app/api/devenv/` | The routes for the dev environment (open, heartbeat, stop, changes, publish, discard). |
| `services/renderer/rendererV2.tsx` | The live preview iframe. |
| `app/api/chat/route.ts` | The chat route. It calls `ai/tools/harness-interface.ts`, which runs the agent through `runAgent()`; `ai/tools/harness-prompt.ts` builds what the agent is told. |
| `components/chat/changes-dialog.tsx` | Reviewing, publishing and discarding changes. |
| `components/chat/page-tools.tsx`, `lib/page-tools/` | The page tools (Open Graph, Accessibility Audit, Layout Shift). |
| `app/dashboard/admin/` | The admin dashboard. |
| `services/ci-cd/` | GitHub and Vercel calls used when a site is linked or created. |
| `lib/db/` | Drizzle schema, queries and migrations. |
| `legacy/` | Retired code (earlier sandbox routes, the E2B and Vercel Sandbox paths), kept for reference only. It is not served and not type-checked. See `legacy/README.md`. |

[ARCHITECTURE.md](ARCHITECTURE.md) is the detailed description: both flows, the iframe `postMessage` contract, the sandbox lifecycle, environment variables, which files are current and which are legacy, and known gaps. Read it before changing the chat, renderer, sandbox or agent code.




## Deploying

The app is deployed on Vercel (`vercel.json`). Set the same environment variables in the Vercel project. The build command, `pnpm build`, runs `lib/db/migrate.ts` before `next build`, so each deploy migrates the production database.

> **Not documented yet:** a full deployment guide (Vercel project settings, function duration limits beyond the chat route's `maxDuration = 300`, and the Postgres and Redis providers used in production).




## Cautions

- **A running sandbox is billed.** Modal bills each sandbox for every second it is up. Sandboxes end on their own (and are saved when they do) once no editor is using them, but an open editor tab keeps its site's sandbox running while it is in use, and the dashboard's Photos, Blog, Pages and SEO pages wake a sandbox too. Close the editor tab when you are done.
- **Local development can touch real sandboxes.** A sandbox is named after its site (`dev-<repo name>`) within the Modal app. If your local `.env.local` points at the same database and the same Modal account and app as a deployment, opening a site locally opens, and can change, that site's real sandbox and its unpublished work. Use a separate database and a separate Modal app (`MODAL_APP_NAME`) or account for development, and test on a site made for testing.
- **Secrets live only in `.env.local`** (and in the deployment's environment settings). Never commit `.env.local`.




## Contributing

The house rules (keeping the spacing system, not deleting code that looks unused, the debug-log format, where new code goes) are in [CLAUDE.md](CLAUDE.md). Read it and ARCHITECTURE.md before opening a pull request.




## Licence

MIT. See [LICENSE](LICENSE).
