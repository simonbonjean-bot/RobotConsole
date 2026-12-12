// Diffusion d'un onglet navigateur vers le téléphone : images reçues, toucher et saisie transmis au webview du PC
// (fenêtre cachée, page servie sur localhost, comme une application en développement)
if (!process.versions.electron) require('./electron-test')(__filename);
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { startCast } = require('../main/browser-cast');

app.setPath('userData', path.join(process.env.ROBOTCONSOLE_TEST_TEMP, 'profile'));
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width">
<body style="margin:0"><button id="b" style="position:absolute;left:0;top:0;width:200px;height:120px">tap</button>
<input id="i" style="position:absolute;left:0;top:200px;width:200px;height:40px">
<script>document.getElementById('b').addEventListener('click', () => { document.body.dataset.clicked = '1'; document.getElementById('i').focus(); });</script>`;

const wait = (fn, ms = 10000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = async () => {
    try { const v = await fn(); if (v) return resolve(v); } catch {}
    if (Date.now() - t0 > ms) return reject(new Error('timeout ' + fn));
    setTimeout(tick, 50);
  };
  tick();
});

app.whenReady().then(async () => {
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${server.address().port}/`;
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { webviewTag: true, nodeIntegration: true, contextIsolation: false } });
  const guest = new Promise((r) => win.webContents.once('did-attach-webview', (_e, wc) => r(wc)));
  await win.loadURL(`data:text/html,<webview src="${url}" style="display:flex;width:400px;height:400px"></webview><script>
require('electron').ipcRenderer.on('browser:cast', (_e, id, size) => { const v = document.querySelector('webview'); v.style.cssText = size ? ('position:fixed;left:0;top:0;clip-path:inset(100%);pointer-events:none') : ''; v.style.display = 'flex'; v.style.width = (size ? size.width : 400) + 'px'; v.style.height = (size ? size.height : 400) + 'px'; });
</script>`);
  const wc = await guest;
  await wait(() => wc.getURL() === url && !wc.isLoading());

  assert.throws(() => startCast({ hostId: wc.id, guestId: wc.id }, {}), /introuvable/, 'the guest must belong to the window');

  const frames = [];
  let ended = null;
  const cast = startCast({ hostId: win.webContents.id, guestId: wc.id, width: 390, height: 700, dpr: 2, mobile: true }, {
    onFrame: (f) => { frames.push(f); if (process.env.DBG) console.log('frame', f.w, f.h); cast.ack(); },
    onEnd: (reason) => { ended = reason; },
  });
  await wait(() => frames.some((x) => x.w === 390));
  const f = frames.find((x) => x.w === 390);
  assert.equal(f.h, 700, 'phone screen height');
  assert.equal(f.w, 390, 'mobile viewport width');
  assert.ok(Buffer.from(f.data, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), 'JPEG frame');
  assert.equal(await wc.executeJavaScript('innerWidth'), 390);

  cast.input({ type: 'touch', phase: 'down', x: 50, y: 50 });
  cast.input({ type: 'touch', phase: 'up', x: 50, y: 50 });
  await wait(() => wc.executeJavaScript('document.body.dataset.clicked === "1"'));
  cast.input({ type: 'text', text: 'héllo' });
  cast.input({ type: 'key', key: 'Backspace' });
  await wait(async () => (await wc.executeJavaScript('document.getElementById("i").value')) === 'héll');

  // Un second téléphone remplace le premier ; l'arrêt rend la taille normale à la page
  const other = startCast({ hostId: win.webContents.id, guestId: wc.id, width: 360, height: 640, dpr: 1, mobile: false }, { onFrame: () => other.ack(), onEnd() {} });
  assert.equal(ended, 'replaced');
  await wait(async () => (await wc.executeJavaScript('innerWidth')) === 1280);
  other.stop();
  await wait(async () => (await wc.executeJavaScript('innerWidth')) === 400);
  await wait(() => !wc.debugger.isAttached());

  console.log('browser cast: OK');
  server.close();
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
