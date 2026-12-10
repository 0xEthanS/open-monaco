// @/services/harness/constants.ts
//
// Where things live inside a sandbox (the tool folder's marks, locks and
// notes), and the few values and messages more than one step or flow uses.

import "server-only";

import { OPENCODE_BIN, OPENCODE_VERSION, TOOLS_DIR } from "./config";






// The Accessibility Audit's checker, installed into the tools folder.
export const AXE_CORE_VERSION = "4.10.2";
export const SETUP_MARKER = `${TOOLS_DIR}/.setup-complete`;
// Installs the pinned opencode release unless it is already the one installed.
export const OPENCODE_INSTALL = `[ "$(${OPENCODE_BIN} --version 2>/dev/null)" = "${OPENCODE_VERSION}" ] || (curl -fsSL https://opencode.ai/install | bash -s -- --version ${OPENCODE_VERSION})`;
export const SETUP_LOCK = `${TOOLS_DIR}/.setup.lock`;
export const RUN_LOCK = `${TOOLS_DIR}/run.lock`;
// Who touched the sandbox last (see restWhenUnused).
export const USE_MARK = `${TOOLS_DIR}/last-use`;
// When an editor last opened the site or sent a heartbeat (see heartbeat).
export const BEAT_MARK = `${TOOLS_DIR}/last-beat`;
// The same, kept apart for each editor: one empty file per editor, named by
// its id, whose age is how long ago that editor opened the site or sent a
// heartbeat. An editor that goes idle is stopped unless ANOTHER one has shown
// itself lately, so its own file is left out (see heartbeat, and rest.ts).
// BEAT_MARK stays: the watchdogs inside the sandbox read it.
export const BEAT_DIR = `${TOOLS_DIR}/beats`;
// The working copy as it was just before the current agent run (see
// saveCheckpoint). Exists only while a run is in flight or was left unfinished.
export const CHECKPOINT = `${TOOLS_DIR}/checkpoint`;
export const PREVIEW_RESTART_MARKER = `${TOOLS_DIR}/.preview-restarted`;
// Left in a sandbox that could not be started from the site's latest files,
// until an editor has been told (see "The recorded copy").
export const START_NOTE = `${TOOLS_DIR}/start-note`;
export const SESSIONS_DIR = `${TOOLS_DIR}/sessions`;


export const LOCKFILES = ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"];

export const MAX_DIFF_CHARS = 200_000;

export const AGENT_BUSY_MESSAGE = "The agent is still working on a change. Wait for it to finish, then try again.";

export const DEV_ENV_STOPPED_MESSAGE = "The dev environment is stopped. Refresh the preview to start it, then try again.";
