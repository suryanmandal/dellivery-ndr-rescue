'use strict';
/** Local dev server. On Vercel, api/* serverless functions + public/ are used. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const handlers = require('./lib/handlers');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, ...(await wrap(handlers.health({}))));
    if (p === '/api/ops/state') return send(res, ...(await wrap(handlers.opsState({}))));
    if (p === '/api/ops/action' && req.method === 'POST') return send(res, ...(await wrap(handlers.opsAction({ body: await readBody(req) }))));
    if (p === '/api/chat/message' && req.method === 'POST') return send(res, ...(await wrap(handlers.chatMessage({ body: await readBody(req) }))));
    if (p === '/api/eval/conversations' && req.method === 'POST') return send(res, ...(await wrap(handlers.evalCreate({ body: await readBody(req) }))));
    const m = p.match(/^\/api\/eval\/conversations\/([^/]+)\/messages$/);
    if (m && req.method === 'POST') {
      return send(res, ...(await wrap(handlers.evalMessage({ params: { id: decodeURIComponent(m[1]) }, body: await readBody(req) }))));
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    const file = p === '/' ? 'index.html' : p.slice(1);
    const full = path.join(PUBLIC, file);
    if (!full.startsWith(PUBLIC) || !fs.existsSync(full)) return send(res, 404, 'Not found', 'text/plain');
    const type = full.endsWith('.html') ? 'text/html' : full.endsWith('.js') ? 'text/javascript' : full.endsWith('.css') ? 'text/css' : 'application/octet-stream';
    return send(res, 200, fs.readFileSync(full), type);
  } catch (e) {
    console.error('server_error', e.message);
    return send(res, 500, { error: 'internal error' });
  }
});
async function wrap(promise) { const r = await promise; return [r.status, r.json]; }

server.listen(PORT, () => console.log(`Dellivery NDR Rescue running at http://localhost:${PORT}`));
