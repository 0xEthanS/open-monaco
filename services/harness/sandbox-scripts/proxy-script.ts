// @/services/harness/sandbox-scripts/proxy-script.ts
//
// Successor to app/api/sandboxv3/react-grab-proxy-script.tsx. A zero-dependency
// reverse proxy that runs INSIDE the dev environment on the public port (3000)
// and forwards to `next dev` on 3001. It:
//   1. strips Origin/Referer on Next's dev-only endpoints so Next 16's
//      cross-origin guard treats the *.vercel.run host as same-origin;
//   2. injects the selection tools (react-grab + the postMessage bridge) into
//      every HTML response, so the user's repo is never modified;
//   3. serves those tool scripts itself under /__harness/*;
//   4. tunnels websocket upgrades (HMR);
//   5. ends the sandbox when nobody is looking at the preview (the watchdog
//      below), where the sandbox has a main command it can end.
// Written to TOOLS_DIR/proxy.mjs and launched with `node`. String.raw keeps the
// source verbatim; it must not contain backticks or "${".

export const PROXY_SCRIPT = String.raw`
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";

const TARGET_HOST = "127.0.0.1";
const TARGET_PORT = 3001;
const LISTEN_PORT = 3000;
const CRLF = "\r\n";
const TOOLS = path.dirname(new URL(import.meta.url).pathname);

const TOOL_FILES = {
  "react-grab.js": path.join(TOOLS, "node_modules/react-grab/dist/index.global.js"),
  "bridge.js": path.join(TOOLS, "bridge.js"),
  // The Accessibility Audit's checker, loaded by the bridge only when the
  // audit is run. Installed by ensureProcesses; a 404 until then.
  "axe.js": path.join(TOOLS, "node_modules/axe-core/axe.min.js"),
};

// Plain (synchronous) scripts at the top of <head> run before React boots,
// which react-grab needs in order to instrument it.
const INJECT = '<script src="/__harness/react-grab.js"></script><script src="/__harness/bridge.js"></script>';

function isDevResource(url) {
  return url.indexOf("/_next/") === 0 || url.indexOf("/__nextjs") === 0;
}

function buildHeaders(url, headers) {
  const h = Object.assign({}, headers);
  if (isDevResource(url)) {
    delete h.origin;
    delete h.referer;
  } else {
    // Ask for uncompressed responses so HTML can be rewritten in-stream.
    delete h["accept-encoding"];
  }
  return h;
}

function serveTool(req, res) {
  const name = req.url.split("?")[0].slice("/__harness/".length);
  const file = TOOL_FILES[name];
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404);
    return res.end("not found");
  }
  res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

// ============================================
// The watchdog: nobody is looking, so the sandbox ends
// ============================================
// A running sandbox is billed every second. The bridge in the preview calls
// /__harness/beat every few seconds while its tab is on screen
// (bridge-script.ts). When those calls stop for WATCH_LIMIT_MS (the tab was
// closed or hidden, the computer went to sleep, the network dropped) and
// nothing else is using the sandbox, this ends the sandbox's main command.
// The sandbox ends with it and its files are saved as it does (measured:
// scripts/modal-trial/self-exit-trial.ts), so the next open starts from them.
//
// It decides here, inside the sandbox, so it does not depend on the browser
// getting a last word through to the server. The server's own rules (an
// editor idle for ten minutes, a dashboard action done) still apply.
//
// What else counts as use, all files the server keeps beside this script
// (constants.ts): last-beat (an editor opened the site or sent a heartbeat),
// last-use (a dashboard action ran) and run.lock (a change is being made:
// an agent run, a publish, a save; a lock older than LOCK_STALE_MS was left
// behind and is not counted).
//
// HARNESS_WATCHDOG_PID_FILE names the file holding the main command's
// process id. Without it (a sandbox that cannot end itself) there is no
// watchdog.
const WATCH_PID_FILE = process.env.HARNESS_WATCHDOG_PID_FILE || "";
const WATCH_LIMIT_MS = Number(process.env.HARNESS_WATCHDOG_LIMIT_MS) || 2 * 60 * 1000;
const WATCH_EVERY_MS = 10 * 1000;
const LOCK_STALE_MS = 15 * 60 * 1000;
// Starting counts as being seen: an editor has the limit to load the preview.
let lastSeen = Date.now();
let ending = false;

function changedAt(file) {
  try { return fs.statSync(file).mtimeMs; } catch (error) { return 0; }
}

function lastUsed() {
  const now = Date.now();
  const lock = changedAt(path.join(TOOLS, "run.lock"));
  if (lock && now - lock < LOCK_STALE_MS) return now;
  return Math.max(lastSeen, changedAt(path.join(TOOLS, "last-beat")), changedAt(path.join(TOOLS, "last-use")));
}

function watch() {
  if (ending) return;
  const quietMs = Date.now() - lastUsed();
  if (quietMs <= WATCH_LIMIT_MS) return;
  let pid = 0;
  try { pid = Number(fs.readFileSync(WATCH_PID_FILE, "utf8").trim()); } catch (error) {}
  if (!pid) return;
  ending = true;
  console.log("[harness-proxy] nobody has looked for " + Math.round(quietMs / 1000) + "s: ending the sandbox");
  try { process.kill(pid, "SIGTERM"); } catch (error) { ending = false; }
}

if (WATCH_PID_FILE) setInterval(watch, WATCH_EVERY_MS);

function serveBeat(req, res) {
  lastSeen = Date.now();
  req.resume();
  res.writeHead(204, { "cache-control": "no-store" });
  res.end();
}

const server = http.createServer(function (clientReq, clientRes) {
  if (clientReq.url.split("?")[0] === "/__harness/beat") return serveBeat(clientReq, clientRes);
  if (clientReq.url.indexOf("/__harness/") === 0) return serveTool(clientReq, clientRes);

  const proxyReq = http.request({
    host: TARGET_HOST,
    port: TARGET_PORT,
    method: clientReq.method,
    path: clientReq.url,
    headers: buildHeaders(clientReq.url, clientReq.headers),
  }, function (proxyRes) {
    const type = String(proxyRes.headers["content-type"] || "");
    const isHtml = type.indexOf("text/html") === 0 && !proxyRes.headers["content-encoding"];

    if (!isHtml) {
      clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      return proxyRes.pipe(clientRes);
    }

    const headers = Object.assign({}, proxyRes.headers);
    delete headers["content-length"];
    clientRes.writeHead(proxyRes.statusCode || 502, headers);

    let injected = false;
    let buf = "";
    proxyRes.setEncoding("utf8");
    proxyRes.on("data", function (chunk) {
      if (injected) return clientRes.write(chunk);
      buf += chunk;
      const m = /<head[^>]*>/i.exec(buf);
      if (m) {
        const at = m.index + m[0].length;
        clientRes.write(buf.slice(0, at) + INJECT + buf.slice(at));
        injected = true;
        buf = "";
      } else if (buf.length > 16384) {
        clientRes.write(buf);
        injected = true;
        buf = "";
      }
    });
    proxyRes.on("end", function () {
      if (buf) clientRes.write(buf);
      clientRes.end();
    });
  });

  proxyReq.on("error", function () {
    if (!clientRes.headersSent) clientRes.writeHead(502);
    clientRes.end("proxy error");
  });
  clientReq.pipe(proxyReq);
});

// Tunnel websocket upgrades (Next/Turbopack HMR uses /_next/webpack-hmr).
server.on("upgrade", function (req, clientSocket, head) {
  const headers = buildHeaders(req.url, req.headers);
  const upstream = net.connect(TARGET_PORT, TARGET_HOST, function () {
    let raw = req.method + " " + req.url + " HTTP/1.1" + CRLF;
    for (const k of Object.keys(headers)) {
      const v = headers[k];
      if (Array.isArray(v)) {
        for (const x of v) raw += k + ": " + x + CRLF;
      } else if (v !== undefined) {
        raw += k + ": " + v + CRLF;
      }
    }
    raw += CRLF;
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on("error", function () { clientSocket.destroy(); });
  clientSocket.on("error", function () { upstream.destroy(); });
});

server.listen(LISTEN_PORT, function () {
  console.log("[harness-proxy] listening on " + LISTEN_PORT + " -> " + TARGET_HOST + ":" + TARGET_PORT);
});
`;
