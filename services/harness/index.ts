// @/services/harness/index.ts
//
// The dev environment: ONE sandbox per repo that plays the role of the
// developer's laptop. It holds the git working copy, `next dev` (hot
// reload), the harness proxy (preview + selection tools) and `opencode serve`
// (the coding agent). Edits are uncommitted until Publish.
//
// The sandboxes run on Modal (providers/modal/; providers/types.ts is what
// this file asks of the service). A sandbox that ends has its files saved
// and the next open starts a new one from them; its processes do not survive
// and are started again by ensureProcesses(). Until 2026-11-26 they ran on
// Vercel Sandbox (legacy/dev-environment-vercel/, MIGRATION-DEV-ENVIRONMENT.md).
//
// This file is only the list of what the app calls. The code is in:
//   flows/     one file per thing the app asks for (open, run the agent,
//              publish, undo, …); each reads top to bottom as a list of steps
//   steps/     the small functions the flows are made of
//   constants.ts, config.ts, app.ts (the only file that touches the app)

import "server-only";






export { editSiteText } from "./flows/edit-text";
export { getHistory, stepHistory, loadSiteVersion } from "./flows/history";
export { openDevEnvironment, heartbeat, stopDevEnvironment, rebuildDevEnvironment, getRunStatus } from "./flows/open";
export { getRunProgress } from "./flows/progress";
export { getChanges, publish, discard } from "./flows/publish";
export { runAgent } from "./flows/run-agent";
export { stopAndRestore } from "./flows/stop";
export { listVersions, readVersionFiles, readVersionFile } from "./flows/versions";
export { syncWithMain } from "./steps/git";
export { ensureProcesses } from "./steps/processes";
export { getDevSandbox } from "./steps/sandbox";
