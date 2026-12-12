// Vérifie le prototype dans la vraie fenêtre : terminal, onglet navigateur, isolation et superposition.
// Usage (après « cargo build ») : node tauri-proto/verify.js [dossier-des-captures]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const WebSocket = require('../node_modules/ws');

const exe = path.join(__dirname, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'robotconsole-tauri.exe' : 'robotconsole-tauri');
const shots = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'rc-tauri-shots-')));
const DEBUG_PORT = 9333;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check().catch(() => null);
    if (value) return value;
    await delay(200);
  }
  throw new Error(`Délai dépassé : ${label}`);
}

async function connect(match) {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json())
    .find((t) => t.type === 'page' && match(t.url)), 'page WebView2');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  let next = 0;
  const waiting = new Map();
  socket.on('message', (raw) => { const message = JSON.parse(raw); waiting.get(message.id)?.(message); });
  const send = (method, params) => new Promise((resolve) => { const id = ++next; waiting.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  return {
    socket,
    async js(expression) {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
  };
}

// Capture la seule fenêtre du prototype (PrintWindow), sans le reste de l'écran.
function capture(pid, file) {
  const script = `
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rg, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[W]::SetProcessDPIAware() | Out-Null
$h = (Get-Process -Id ${pid}).MainWindowHandle
$r = New-Object W+R
[W]::GetWindowRect($h, [ref]$r) | Out-Null
$bmp = New-Object System.Drawing.Bitmap ($r.Rg - $r.L), ($r.B - $r.T)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$dc = $g.GetHdc(); [W]::PrintWindow($h, $dc, 2) | Out-Null; $g.ReleaseHdc($dc)
$bmp.Save('${file.replace(/'/g, "''")}')`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30000 });
}

(async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>page locale</title><body style="margin:0;background:#fff;color:#000;font:32px sans-serif"><h1>Page web locale</h1></body>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-tauri-data-'));
  const app = spawn(exe, [], {
    cwd: data, stdio: 'ignore',
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` },
  });
  const sockets = [];
  try {
    const ui = await connect((u) => u.includes('tauri.localhost'));
    sockets.push(ui.socket);
    await until(() => ui.js('!!window.proto'), 'terminal démarré');
    const screen = `Array.from({ length: proto.term.buffer.active.length }, (_, i) => proto.term.buffer.active.getLine(i).translateToString(true)).join('\\n')`;
    await until(() => ui.js(`(${screen}).includes('PS ')`), 'invite PowerShell');
    // La somme n'apparaît que si le shell a exécuté la commande (l'écho contient « 40+2 »).
    await ui.js(`window.__TAURI__.core.invoke('pty_write', { id: proto.id, data: 'echo "accents-é€-$(40+2)"\\r' })`);
    await until(() => ui.js(`(${screen}).includes('accents-é€-42')`), 'sortie de commande');
    console.log('OK  terminal : PowerShell répond, accents intacts');

    await ui.js(`document.querySelector('#url').value = ${JSON.stringify(url)}; document.querySelector('#bar').requestSubmit(); void 0`);
    const page = await connect((u) => u === url);
    sockets.push(page.socket);
    await until(() => page.js(`document.title === 'page locale'`), 'page chargée');
    console.log('OK  navigateur : page chargée dans un second webview');

    const denied = await page.js(`(async () => {
      const internals = window.__TAURI_INTERNALS__;
      if (!internals) return 'aucune API';
      try { await internals.invoke('pty_spawn', { cols: 80, rows: 24, output: '__CHANNEL__:1' }); return 'AUTORISÉ'; }
      catch (error) { return 'refusé : ' + error; }
    })()`);
    assert.notEqual(denied, 'AUTORISÉ', 'Une page web ne doit pas pouvoir ouvrir un terminal');
    console.log(`OK  isolation : ${denied}`);

    await delay(1000);
    capture(app.pid, path.join(shots, 'navigateur.png'));
    await ui.js(`document.querySelector('#menu-toggle').click()`);
    await delay(1000);
    capture(app.pid, path.join(shots, 'menu.png'));
    assert.equal(await ui.js(`!document.querySelector('#menu').hidden && document.querySelector('#browser-slot img')?.naturalWidth > 0`), true, 'Menu ouvert avec l’image de la page');
    console.log('OK  menu : la page est remplacée par son image');
    await ui.js(`document.querySelector('#menu-toggle').click()`);
    await until(() => ui.js(`document.querySelector('#menu').hidden && !document.querySelector('#browser-slot img')`), 'page rétablie');
    await delay(500);
    capture(app.pid, path.join(shots, 'retour.png'));
    console.log('OK  menu fermé : la page revient');
    console.log(`Captures : ${shots}`);
  } finally {
    for (const socket of sockets) socket.close();
    app.kill();
    server.close();
    await delay(1000);
    try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
})().catch((error) => { console.error('ÉCHEC', error.message); process.exitCode = 1; });
