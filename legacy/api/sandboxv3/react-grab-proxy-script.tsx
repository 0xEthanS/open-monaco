// Zero-dependency reverse proxy that runs INSIDE the sandbox. Next dev listens
// on 3001; this proxy listens on the public port 3000 and forwards to it,
// stripping Origin/Referer and rewriting Host to localhost. That makes Next's
// dev-origin guard (which blocks cross-origin /_next/* requests by default in
// Next 16) treat every request as same-origin, so the app served through the
// e2b.app proxy host hydrates normally — with no changes to the cloned repo.
// Written to a file and launched with `node`; avoids backticks/${}/escapes so
// it can live safely inside this template string.
export const REACTGRAB_PROXY_SCRIPT = `
import http from 'node:http';
import net from 'node:net';

const TARGET_HOST = '127.0.0.1';
const TARGET_PORT = 3001;
const LISTEN_PORT = 3000;
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

// Only Next's dev-only endpoints are subject to the cross-origin block.
function isDevResource(url) {
  return url.indexOf('/_next/') === 0 || url.indexOf('/__nextjs') === 0;
}

// For guarded paths, drop Origin/Referer so Next treats the request as
// same-origin. Everything else (pages, RSC, server actions) passes through
// untouched so their own behavior and CSRF checks are unaffected.
function buildHeaders(url, headers) {
  if (!isDevResource(url)) return headers;
  const h = Object.assign({}, headers);
  delete h.origin;
  delete h.referer;
  return h;
}

const server = http.createServer(function (clientReq, clientRes) {
  const proxyReq = http.request({
    host: TARGET_HOST,
    port: TARGET_PORT,
    method: clientReq.method,
    path: clientReq.url,
    headers: buildHeaders(clientReq.url, clientReq.headers),
  }, function (proxyRes) {
    clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(clientRes);
  });
  proxyReq.on('error', function () {
    if (!clientRes.headersSent) clientRes.writeHead(502);
    clientRes.end('proxy error');
  });
  clientReq.pipe(proxyReq);
});

// Tunnel websocket upgrades (Next/Turbopack HMR uses /_next/webpack-hmr).
server.on('upgrade', function (req, clientSocket, head) {
  const headers = buildHeaders(req.url, req.headers);
  const upstream = net.connect(TARGET_PORT, TARGET_HOST, function () {
    let raw = req.method + ' ' + req.url + ' HTTP/1.1' + CRLF;
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = headers[k];
      if (Array.isArray(v)) {
        for (let j = 0; j < v.length; j++) raw += k + ': ' + v[j] + CRLF;
      } else if (v !== undefined) {
        raw += k + ': ' + v + CRLF;
      }
    }
    raw += CRLF;
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', function () { clientSocket.destroy(); });
  clientSocket.on('error', function () { upstream.destroy(); });
});

server.listen(LISTEN_PORT, function () {
  console.log('[reactgrab-proxy] listening on ' + LISTEN_PORT + ' -> ' + TARGET_HOST + ':' + TARGET_PORT);
});
`;