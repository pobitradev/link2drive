/* Link2Drive — local dev server (NOT deployed; Vercel serves the real
 * thing). Serves the static files and routes /api/* to the same handler
 * modules Vercel runs, behind a tiny req/res adapter.
 * Usage: node tests/dev-server.mjs   (PORT env, default 8377)
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const routes = {
  '/api/auth-start': require('../api/auth-start.js'),
  '/api/auth-callback': require('../api/auth-callback.js'),
  '/api/auth-status': require('../api/auth-status.js'),
  '/api/auth-disconnect': require('../api/auth-disconnect.js'),
  '/api/transfer': require('../api/transfer.js'),
  '/api/transfer-status': require('../api/transfer-status.js'),
  '/api/transfer-cancel': require('../api/transfer-cancel.js'),
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(obj));
  };

  const handler = routes[u.pathname];
  if (handler) {
    req.query = Object.fromEntries(u.searchParams);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    await new Promise((r) => req.on('end', r));
    const raw = Buffer.concat(chunks).toString('utf8');
    if (raw) { try { req.body = JSON.parse(raw); } catch (e) { req.body = raw; } }
    else req.body = {};
    try {
      await handler(req, res);
    } catch (e) {
      if (!res.headersSent) { res.statusCode = 500; res.end('dev server error: ' + e.message); }
    }
    return;
  }

  const rel = u.pathname === '/' ? '/index.html' : u.pathname;
  const file = path.join(root, rel);
  if (!file.startsWith(root)) { res.statusCode = 403; res.end(); return; }
  try {
    const data = await readFile(file);
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch (e) {
    res.statusCode = 404; res.end('not found');
  }
});

const port = Number(process.env.PORT || 8377);
server.listen(port, () => console.log('Link2Drive dev server: http://localhost:' + port));
