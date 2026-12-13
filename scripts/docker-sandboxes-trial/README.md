# Docker Sandboxes trial

A by-hand trial of the Docker Sandboxes provider (`services/harness/providers/docker-sandboxes/`) against a real Docker `sbx`. That provider was written from Docker's documentation and has never run. The trial does two things:

1. Shows that the model key is not inside the sandbox.
2. Settles every `UNCONFIRMED:` comment in the provider and in Claude Code's steps (`steps/claude-code-args.ts`, `steps/claude-code.ts`).

It drives the real code, not copies of it: the `sbx.ts` builders, `run.ts`'s runner, `identify.ts`, `settings.ts`, `network.ts`, `core.ts`'s `makeDockerSandboxes`, and Claude Code's argument builder and output parser. It is not part of the app.

## Before you run it

Do these once, by hand. They are the setup steps in `services/harness/README.md`:

1. Install Docker Sandboxes' `sbx` (0.48.0 or later). Vercel's sandbox CLI is also called `sbx`, so set `SBX_PATH` to the full path of Docker's.
2. Run `sbx policy init deny-all`. This applies to the whole machine, so the trial never runs it. It only reads the policy.
3. Run `sbx secret set anthropic` and give it a dedicated key with its own spending limit.

## Running it

From the repository's root:

```bash
# Everything that costs nothing:
DOCKER_SANDBOX_WORKSPACES=/Users/you/harness-workspaces SBX_PATH=/full/path/to/docker/sbx \
  node --import tsx scripts/docker-sandboxes-trial/trial.ts

# The same, plus steps 12 and 13, which call the model through the stored key:
DOCKER_SANDBOX_WORKSPACES=/Users/you/harness-workspaces SBX_PATH=/full/path/to/docker/sbx \
  node --import tsx scripts/docker-sandboxes-trial/trial.ts --model-call
```

- `DOCKER_SANDBOX_HOST_PORT` is optional (default 3000). It is the host port on the sandbox's allow-list.
- You can also add `--env-file=.env.local` after `node`. Before running anything, the trial removes every `ANTHROPIC_*` variable from its own environment. It goes by name only and never looks at the values. This stops `sbx` from picking up a key from the environment instead of the stored secret.
- `--model-call`: step 12 makes one call, a one-word reply. Step 13 makes about five more short calls (at most 4 turns each). Together they cost cents at most, charged to the key stored with `sbx secret set`.
- `--keep`: keeps the sandbox and its folder at the end, so you can look around (`sbx exec dev-sbx-trial -- sh`). The trial prints the commands to remove them. Step 16 is skipped.
- `--only 4,7,network`: runs only these steps, by number or by name. `--help` lists the steps. Step 1 always runs. Step 4 (create) runs whenever a later step needs the sandbox.

It takes about 5 to 8 minutes, longer the first time `sbx` pulls its image. Results are printed and saved to `scripts/docker-sandboxes-trial/results.json`, with key-shaped values hidden. The exit code is 1 if any step failed.

## What it touches

- **One sandbox**, `dev-sbx-trial` (the project name `sbx-trial`), and **one folder**, `<DOCKER_SANDBOX_WORKSPACES>/dev-sbx-trial`. If either already exists, it refuses to start. It only ever removes what it made.
- **One allow rule per host**, scoped to that sandbox (`--sandbox dev-sbx-trial`), for the same two hosts the app allows.
- **Never**: any other sandbox, `sbx policy init`, `sbx policy reset`, `sbx secret …`, or any other machine-wide change.
- **Cleanup**: it stops and removes its sandbox and deletes its folder at the end. It also does this on a failure and on Ctrl-C (press Ctrl-C a second time to quit without cleaning up). With `--keep` it does none of this.
- **On this machine** it briefly serves two small test pages on 127.0.0.1 (step 9): one on the allowed host port, if that port is free, and one on a random port.

## The model key

The script never reads, prints or takes a model key. To check whether the key is inside the sandbox, it does not need to know the key:

- **The key variables**: `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` inside the sandbox. It prints only whether each is set, its length, whether it equals the placeholder (`proxy-managed`) and whether it looks like a key. It never prints the values.
- **Every process's environment**: the environment of every process it can read, PID 1 included, and (step 12) the running `claude` process's own.
- **Files**: the home folder, `/root`, `/etc`, `/run`, `/tmp`, `/var/tmp`, the workspace, `APP_DIR` and `TOOLS_DIR`, searched for `sk-ant-` followed by 20 or more key characters. It prints only file paths and match counts, never the text that matched. It uses `sudo` if it can, so root-only files are read too.
- **Its own output**: everything it prints or saves is run through the same pattern first.

This proves that nothing shaped like an Anthropic key is in those places. That is the strongest check possible without knowing the key. It cannot rule out a key that has been encoded or split up, or one stored somewhere it does not look.

## The steps

On FAIL or UNSURE, each step prints the file and the `UNCONFIRMED` comment it settles. Once you have the result, change that code and the comment (`services/harness/`), then run the step again with `--only`.

| # | Step | PASS means | On FAIL or UNSURE |
|---|------|-----------|------------------|
| 1 | `identify` | `identify.ts` recognises this `sbx` as Docker's, 0.48.0 or later. The raw first lines of `--help` and `version` are printed. | If `SBX_PATH` really is Docker's sbx, fix `DOCKER_NAME`, `DOCKER_COMMANDS` and `DOCKER_VERSION` in `identify.ts` from the printed lines. Otherwise point `SBX_PATH` at Docker's sbx. Nothing else runs until this passes. |
| 2 | `no-input` | `sbx --no-input ls --json` is accepted. | If it only works without the flag, move `GLOBAL` in `sbx.ts` to after the subcommand. |
| 3 | `policy` | The filtered policy list is empty, so the machine reads as deny-all. | If the policy is not deny-all, run `sbx policy init deny-all` yourself. If UNSURE, compare the filtered and unfiltered lists and fix `policyListDefaultAllowsArgs` / `judgeMachinePolicy`. |
| 4 | `create` | Create works with the real arguments (workspace, `<workspace>/app` mounted at `APP_DIR`, two published ports), followed by the provider's `open`. It also says whether create alone leaves the sandbox running. | If the nested mount is refused, `createArgs` and `open` need another way to put the app at `APP_DIR`. Nothing after this runs. |
| 5 | `ls` | `core.ts`'s `listedAsRunning` reads the entry as running. The raw entry is printed. | Teach `listedAsRunning` (and `parseListJson`) the field the entry actually has. Until then, the provider never sees a sandbox it does not hold itself as running. |
| 6 | `stay-up` | With the keep-up exec held, the sandbox stays up for 60 s. It then reports whether it stops without the keep-up, and whether an exec starts a stopped sandbox. | If it stops even with the keep-up held, try `sbx run -d` in place of create plus keep-up (`core.ts` `keepUp`). If it never stops on its own, the keep-up may not be needed. |
| 7 | `mounts` | The workspace is at the same absolute path inside the sandbox, the app folder is at `APP_DIR`, and files go both ways. This includes the provider's own `writeFiles`. | Fix `writeFiles` in `core.ts` (same-path assumption) or `createArgs` (nested mount). |
| 8 | `tools` | `bash`, `sh`, `base64`, `mv`, `timeout` (GNU), `git`, `node` and `claude` are all there. Versions are printed. | Anything missing has to come from a sandbox kit or template. UNSURE if `timeout` is not GNU's (`claude-code.ts` relies on `-k` and its process group). |
| 9 | `network` | `example.com` is refused at once. `api.anthropic.com` answers (any HTTP status). `host.docker.internal:<port>` reaches the allowed host port. Another host port is refused. | Not refused: the policy is not deny-by-default for this sandbox. Refused only after the 20 s cap: denied requests hang (waiting for an approval?). Host port unreachable: the `localhost:<port>` rule does not work with `--sandbox`. |
| 10 | `repeat-allow` | Allowing the same host again succeeds, or fails with "already" (which `core.ts` treats as done). | Another error: `allowHosts` would throw on every open after the first. Make it tolerate that message. |
| 11 | `key` | `ANTHROPIC_API_KEY` is the placeholder, and nothing key-shaped is found anywhere. | **FAIL: the key is inside. Remove the sandbox and do not use the provider.** UNSURE: something could not be read, or the placeholder is different (update `ANTHROPIC_KEY_PLACEHOLDER`). |
| 12 | `model-call` | Claude Code, run with the real arguments, replies "ok", and the `claude` process's environment holds nothing key-shaped. Prints the cost. | Prints the login detector's verdict. If it says no model access, check `sbx secret set anthropic`. |
| 13 | `claude-flags` | (a) A prompt of `--help` is answered, so `--` ends the options. (b) `system/init` lists no WebFetch, WebSearch or AskUserQuestion. (c) Reports whether `--verbose` is needed. (d) An edit in `.claude/` is refused and one in `app/` is allowed. (e) Resuming works and the transcript is where `claude-code.ts` looks. | Each failure names the `claude-code-args.ts` comment it settles. (e) always prints two usage lines. If the resumed run's output tokens are about one word's worth, `usage` is per run. |
| 14 | `kill-exec` | Ending the `sbx exec` client also ends the command inside, both through `stop()` and through `run()`'s time limit. | `run.ts`: a timed-out command keeps running inside until the sandbox stops. It needs its own kill inside (by pid file or process group). |
| 15 | `ports` | A server inside on `PREVIEW_PORT` is reachable at `domain(PREVIEW_PORT)` (localhost) from this machine, not on its network address, and again after stop and open. | Fix the publish in `createArgs` and `open`, or re-publish after a start (`publishPortArgs`). |
| 16 | `stop-rm` | `rm --force` removes a stopped sandbox. Also reports what a second `stop` says. | `core.ts` `remove` needs another way to remove a stopped sandbox. |

## What no step settles

- **`sbx.ts` `policyInitDenyAllArgs`, first half** (what a second `init deny-all` does): `init` is machine-wide, so the trial never runs it. Step 9 settles the second half (whether a denied request hangs).
- **`sbx.ts` `secretSetArgs`** (a value piped in with `--no-input`): the trial never runs `sbx secret`, and nothing in the app calls this builder.
- **`claude-code-args.ts` `AUTH_TEXT`** (what Claude Code prints with no key): this needs a run with no secret stored, and removing the secret affects the whole machine. Step 12 only prints the detector's verdict if a call fails. To settle it, run step 12 on a machine where no secret is stored yet, before `sbx secret set anthropic`.
- **`claude-code-args.ts` `usage` on a resumed session**: step 13 (e) prints the numbers, but you have to read them yourself.
