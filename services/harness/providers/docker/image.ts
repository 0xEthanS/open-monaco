// @/services/harness/providers/docker/image.ts
//
// The image the agent container runs, for the plain-Docker provider: a
// Dockerfile as text, and a tag made from a hash of that text, so a changed
// Dockerfile is a new tag and is built again. Data only, so it can be tested
// (tests/unit/docker-proxy.test.ts). The provider builds it with
// `docker build -` (the Dockerfile on stdin, no build context, so nothing
// from this machine can be copied in).
//
// No secrets, and no ARG that could carry one: the model key never enters
// this image or the container (proxy.ts). The one ARG is Claude Code's
// version.
//
// The folders are the harness's own (config.ts: APP_DIR, TOOLS_DIR,
// HOME_DIR), written out here so the text is all there is to hash; the test
// checks they still match config.ts. HOME is set to HOME_DIR, as on Modal
// (providers/modal/image.ts), because steps write under it (opencode's
// config, Claude Code's ~/.claude). The user's own home stays /home/agent.
//
// Like the code written into a sandbox this is a String.raw template: no
// backticks and no dollar-brace inside it (Dockerfile variables are written
// $NAME, without braces).

import { createHash } from "node:crypto";




export const AGENT_USER = "agent";
export const AGENT_UID = 1000;
export const AGENT_HOME = "/home/agent";


// Claude Code's version when no build ARG is given: npm's "latest" dist-tag
// on 2026-12-11 (`npm view @anthropic-ai/claude-code dist-tags`). Raise it on
// purpose, after trying the new release.
export const CLAUDE_CODE_DEFAULT_VERSION = "2.1.341";


export const AGENT_DOCKERFILE: string = String.raw`
# syntax=docker/dockerfile:1

# Node 24 on Debian (slim), the same base as the Modal image
# (MODAL_IMAGE_BASE in providers/modal/image.ts). Pinned by major version.
FROM node:24-slim

# The only build ARG: which Claude Code release. Never a secret.
ARG CLAUDE_CODE_VERSION=2.1.341

# git and bash for the agent and the site; coreutils for GNU timeout and
# base64; ca-certificates for TLS; procps for pgrep / pkill (steps/processes.ts);
# curl for health checks; tini as PID 1, so the servers started with
# docker exec are reaped when they exit; poppler-utils for pdftoppm, which
# Claude Code's Read tool needs for a PDF of more than 10 pages, read in
# page ranges (https://code.claude.com/docs/en/tools-reference, "Read tool
# behavior": "Page-range reads render pages with pdftoppm from
# poppler-utils"; without it the read fails with "pdftoppm is not
# installed", https://code.claude.com/docs/en/errors, "PDF errors").
RUN apt-get update \
 && apt-get install -y --no-install-recommends git bash coreutils ca-certificates procps curl tini poppler-utils \
 && rm -rf /var/lib/apt/lists/*

# pnpm and yarn, for a site whose lockfile is theirs (installDependencies),
# as on Modal.
RUN corepack enable

# Claude Code, pinned. https://code.claude.com/docs/en/devcontainer ("Enforce
# organization policy"): "To pin a specific Claude Code version for
# reproducible builds, install it from your Dockerfile with
# npm install -g @anthropic-ai/claude-code@X.Y.Z ... and set
# DISABLE_AUTOUPDATER to 1". The native installer is the general
# recommendation (https://code.claude.com/docs/en/setup), but the npm package
# "installs the same native binary" and pins a version the same way npm pins
# anything. Installed as root, so the agent cannot replace it.
RUN npm install -g --no-audit --no-fund @anthropic-ai/claude-code@$CLAUDE_CODE_VERSION \
 && claude --version

# No updates from inside: https://code.claude.com/docs/en/setup ("Disable
# auto-updates") and https://code.claude.com/docs/en/env-vars (DISABLE_UPDATES).
ENV DISABLE_AUTOUPDATER=1
ENV DISABLE_UPDATES=1
ENV NEXT_TELEMETRY_DISABLED=1

# The non-root user, uid 1000. The node image's own "node" user has that uid,
# so it goes first.
RUN userdel --remove node \
 && (getent group node > /dev/null && groupdel node || true) \
 && groupadd --gid 1000 agent \
 && useradd --uid 1000 --gid 1000 --create-home --home-dir /home/agent --shell /bin/bash agent

# The harness's folders (config.ts): the working copy goes in
# /vercel/sandbox/app (made by the clone), its tools in /vercel/sandbox/.harness,
# and HOME is /home/vercel-sandbox. The selection tools (react-grab) are NOT
# put in here: setup installs them (steps/setup.ts) through the proxy's
# allow-list, as on Modal, and the tools folder is a named volume that would
# hide a copy made in the image anyway.
RUN mkdir -p /vercel/sandbox /vercel/sandbox/.harness /home/vercel-sandbox \
 && chown -R agent:agent /vercel/sandbox /home/vercel-sandbox

ENV HOME=/home/vercel-sandbox
WORKDIR /vercel/sandbox
USER agent

# The container only waits; the provider starts everything with docker exec.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
`.trimStart();


// "harness-agent:<12 hex>" from the Dockerfile text and any build ARGs the
// provider passes, so either changing is a new tag.
export function agentImageTag(dockerfile: string, buildArgs: Record<string, string> = {}): string {
	const args = Object.keys(buildArgs).sort().map((name) => `${name}=${buildArgs[name]}`).join("\n");
	return `harness-agent:${createHash("sha256").update(dockerfile).update("\0").update(args).digest("hex").slice(0, 12)}`;
}


export const AGENT_IMAGE_TAG: string = agentImageTag(AGENT_DOCKERFILE);
