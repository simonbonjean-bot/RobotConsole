// Sert l'interface au navigateur sans écran, sur 127.0.0.1 uniquement. Celui qui atteint ce serveur
// commande la machine : jeton obligatoire, et en-tête Host vérifié (protection contre le DNS rebinding).
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const root = path.join(__dirname, '..');
const FOLDERS = ['renderer', 'shared', 'node_modules', 'build'];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};
const SCRIPT = MIME['.js'];
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// Même composition que tauri/src-tauri/src/assets.rs, avec un transport WebSocket.
function load(name, port) {
  if (name === '__bridge/codec.js') return [SCRIPT, read('tauri/web/codec.js')];
  if (name === '__bridge/web.js') return [SCRIPT, read('server/web-transport.js')];
  if (name === '__bridge/bridge.js') return [SCRIPT, read('tauri/web/bridge.js').replace('__PLATFORM__', process.platform)];
  if (name === 'preload.js') return [SCRIPT, `window.__preload((require, process) => {\n${read('preload.js')}\n});\n`];
  if (name === 'renderer/index.html') {
    const bridge = ['codec', 'web', 'bridge'].map((file) => `<script src="/__bridge/${file}.js"></script>`).join('\n') + '\n<script src="/preload.js"></script>\n';
    const html = read(name)
      .replace("default-src 'self';", `default-src 'self'; connect-src 'self' ws://127.0.0.1:${port};`)
      .replace('<script', () => bridge + '<script');
    return [MIME['.html'], html];
  }
  let file;
  try { file = fs.realpathSync(path.join(root, name)); } catch { return null; }
  const inside = FOLDERS.some((folder) => {
    try { return file.startsWith(fs.realpathSync(path.join(root, folder)) + path.sep); } catch { return false; }
  });
  if (!inside || !fs.statSync(file).isFile()) return null;
  return [MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', fs.readFileSync(file)];
}

// onPage(windowId, socket) : une page s'est connectée. onSync(windowId, id, ligne, répondre) : appel synchrone.
async function serve({ onPage, onSync }) {
  const token = crypto.randomBytes(32).toString('base64url');
  let port = 0;
  const same = (value) => typeof value === 'string' && value.length === token.length && crypto.timingSafeEqual(Buffer.from(value), Buffer.from(token));
  const allowed = (req, url) => req.headers.host === `127.0.0.1:${port}`
    && (same(url.searchParams.get('k')) || same(/(?:^|;\s*)rc_ui=([^;]+)/.exec(req.headers.cookie || '')?.[1]));

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!allowed(req, url)) { res.writeHead(401); return res.end(); }
    let name;
    try { name = decodeURIComponent(url.pathname.slice(1)); } catch { res.writeHead(400); return res.end(); }
    if (name === '__sync' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const timer = setTimeout(() => { res.writeHead(504); res.end(); }, 5000);
        onSync(Number(url.searchParams.get('w')), url.searchParams.get('id'), Buffer.concat(chunks).toString('utf8'), (value) => {
          clearTimeout(timer);
          if (res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(value);
        });
      });
      return;
    }
    const found = req.method === 'GET' && load(name, port);
    if (!found) { res.writeHead(404); return res.end(); }
    const headers = { 'Content-Type': found[0], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (url.searchParams.has('k')) headers['Set-Cookie'] = `rc_ui=${token}; Path=/; HttpOnly; SameSite=Strict`;
    res.writeHead(200, headers);
    res.end(found[1]);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/ws' || !allowed(req, url)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => onPage(Number(url.searchParams.get('w')), ws));
  });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = server.address().port;
  return {
    pageUrl: (windowId) => `http://127.0.0.1:${port}/renderer/index.html?w=${windowId}&k=${token}`,
    close: () => { for (const ws of wss.clients) ws.terminate(); server.close(); server.closeAllConnections(); },
  };
}

module.exports = serve;
