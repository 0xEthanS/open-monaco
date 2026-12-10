// @/services/harness/providers/modal/supervisor-script.ts
//
// The main process of a dev environment sandbox on Modal. It is written into
// the sandbox's image (providers/modal/image.ts) and started as the
// sandbox's own command.
//
// Why it exists: the dev environment starts three long-running servers
// (`next dev`, the harness proxy, `opencode serve`) and restarts them when
// they need it (ensureProcesses, restartPreviewClean in steps/processes.ts). On Vercel
// that is a detached command. On Modal a command started from outside counts
// as activity for as long as it runs, so a sandbox with a server started
// that way never reaches its idle limit and is never stopped (measured:
// scripts/modal-trial, the "idle" tests). Only what the sandbox's own main
// command starts is left out of that count.
//
// So this is the main command, and all it does is start what it is asked to:
// the provider's startCommand writes a small request file into QUEUE_DIR
// ({ cmd, args, cwd, env }), and this starts it as its own child, with its
// output in LOG_DIR. Stopping a server is still an ordinary `pkill` from
// steps/processes.ts; nothing here restarts one by itself.
//
// It also ends the sandbox when nothing it started is running and nothing
// has used the sandbox for a while ("A sandbox with no servers" below). The
// proxy's watchdog (proxy-script.ts) ends a sandbox nobody is looking at,
// but only once the proxy is up. On 2026-12-03 an open hung on its first
// file write, before any server was started: that write, a command from
// outside that never ended, held the sandbox past its idle limit, there was
// no proxy to end it and no editor to say it had gone idle, and it ran for
// its whole 24 hours.
//
// A sandbox started from saved files has the copy of this file it was saved
// with, so the main command writes the current one over it before running
// it (MODAL_MAIN_COMMAND in image.ts).
//
// Like the other code written into a sandbox this is a String.raw template:
// no backticks and no dollar-brace inside it. Run `node --check` on it after
// editing (tests/unit/sandbox-scripts.test.ts does).

export const SUPERVISOR_SCRIPT = String.raw`
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.env.HARNESS_SUPERVISOR_DIR || "/opt/harness";
const QUEUE_DIR = path.join(ROOT, "queue");
const LOG_DIR = path.join(ROOT, "logs");
const OWN_LOG = path.join(LOG_DIR, "supervisor.log");
// How often the queue is looked at. Polled, not watched: file events are not
// reliable on a container's layered filesystem.
const TICK_MS = 250;
// A request that cannot be read is tried this many times (it may still be
// being written), then set aside.
const MAX_TRIES = 8;

mkdirSync(QUEUE_DIR, { recursive: true });
mkdirSync(LOG_DIR, { recursive: true });

function note(text) {
  const line = new Date().toISOString() + " " + text + "\n";
  try { appendFileSync(OWN_LOG, line); } catch (error) {}
  process.stdout.write(line);
}

const tries = new Map();
const children = new Set();
let started = 0;
// When what is running last changed: this started, a server was started, a
// server ended. The clock of the watchdog below starts from it.
let changedAt = Date.now();

function start(file) {
  const full = path.join(QUEUE_DIR, file);
  let request;
  try {
    request = JSON.parse(readFileSync(full, "utf8"));
    if (!request || typeof request.cmd !== "string" || !request.cmd) throw new Error("no cmd");
  } catch (error) {
    const count = (tries.get(file) || 0) + 1;
    tries.set(file, count);
    if (count >= MAX_TRIES) {
      tries.delete(file);
      try { renameSync(full, full + ".bad"); } catch (renameError) {}
      note("unreadable request set aside: " + file + " (" + String(error && error.message) + ")");
    }
    return;
  }
  tries.delete(file);
  // Taken: a request is started once, whatever happens next.
  try { rmSync(full); } catch (error) { return; }

  const args = Array.isArray(request.args) ? request.args.map(String) : [];
  const env = Object.assign({}, process.env);
  if (request.env && typeof request.env === "object") {
    for (const key of Object.keys(request.env)) env[key] = String(request.env[key]);
  }
  started += 1;
  const label = String(started).padStart(3, "0") + "-" + path.basename(request.cmd).replace(/[^\w.-]/g, "_");
  const logFile = path.join(LOG_DIR, label + ".log");
  let out;
  try {
    out = openSync(logFile, "a");
    const child = spawn(request.cmd, args, {
      cwd: typeof request.cwd === "string" && request.cwd ? request.cwd : undefined,
      env,
      stdio: ["ignore", out, out],
      // Its own process group, so stopping it from outside (pkill) never
      // reaches this process.
      detached: true,
    });
    children.add(child);
    changedAt = Date.now();
    note("started " + label + " pid " + child.pid + ": " + request.cmd + " " + args.join(" "));
    child.on("error", (error) => {
      children.delete(child);
      changedAt = Date.now();
      note("could not start " + label + ": " + String(error && error.message));
    });
    child.on("exit", (code, signal) => {
      children.delete(child);
      changedAt = Date.now();
      note("ended " + label + " (" + (signal || code) + ")");
    });
  } catch (error) {
    note("could not start " + label + ": " + String(error && error.message));
  } finally {
    if (out !== undefined) { try { closeSync(out); } catch (error) {} }
  }
}

function tick() {
  let files;
  try {
    files = readdirSync(QUEUE_DIR).filter((file) => file.endsWith(".json")).sort();
  } catch (error) {
    return;
  }
  for (const file of files) start(file);
}

// The sandbox is ending: take the servers down with it.
let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  note("stopping on " + signal);
  for (const child of children) {
    try { process.kill(-child.pid, "SIGTERM"); } catch (error) {}
  }
  setTimeout(() => process.exit(0), 500);
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

// ============================================
// A sandbox with no servers: nothing is running, so it ends
// ============================================
// With none of its servers running there is no preview and no agent, and
// nothing else in the sandbox to end it: the proxy's watchdog is one of the
// servers. So when nothing this started is running, and nothing has used the
// sandbox for EMPTY_LIMIT_MS, this ends. The sandbox ends with it and its
// files are saved, as when the proxy's watchdog ends it.
//
// What counts as use is what the proxy's watchdog counts, all files the
// server keeps in TOOLS_DIR (constants.ts): last-beat (an editor opened the site
// or sent a heartbeat), last-use (a dashboard action ran) and run.lock (a
// change is being made; one older than LOCK_STALE_MS was left behind).
//
// Ten minutes: an open, a first-time setup and a dashboard action all have
// five at most (the request that runs them is ended then), and a preview
// restart has no server running for a few seconds.
const TOOLS_DIR = process.env.HARNESS_TOOLS_DIR || "/vercel/sandbox/.harness";
const EMPTY_LIMIT_MS = Number(process.env.HARNESS_EMPTY_LIMIT_MS) || 10 * 60 * 1000;
const WATCH_EVERY_MS = 10 * 1000;
const LOCK_STALE_MS = 15 * 60 * 1000;

function fileChangedAt(file) {
  try { return statSync(file).mtimeMs; } catch (error) { return 0; }
}

function watch() {
  if (stopping || children.size > 0) return;
  const now = Date.now();
  const lock = fileChangedAt(path.join(TOOLS_DIR, "run.lock"));
  if (lock && now - lock < LOCK_STALE_MS) return;
  const lastUsed = Math.max(changedAt, fileChangedAt(path.join(TOOLS_DIR, "last-beat")), fileChangedAt(path.join(TOOLS_DIR, "last-use")));
  const quietMs = now - lastUsed;
  if (quietMs <= EMPTY_LIMIT_MS) return;
  stop("nothing running and nothing used for " + Math.round(quietMs / 1000) + "s");
}

writeFileSync(path.join(ROOT, "supervisor.pid"), String(process.pid));
note("supervisor ready, pid " + process.pid);
setInterval(tick, TICK_MS);
setInterval(watch, WATCH_EVERY_MS);
`;
