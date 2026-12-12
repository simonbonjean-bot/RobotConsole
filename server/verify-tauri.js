// Vérifie la coquille Tauri connectée au démon serveur, sur un profil temporaire et avec un faux « ssh » :
// passation, terminal, sélecteur de chemin, reconnexion, puis fermeture du PC. Windows.
// Usage (après « cargo build » dans tauri/src-tauri) : node server/verify-tauri.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFile, execFileSync } = require('node:child_process');
const WebSocket = require('ws');

const root = path.join(__dirname, '..');
const exe = path.join(root, 'tauri', 'src-tauri', 'target', 'debug', 'robotconsole.exe');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rc-remote-ui-')));
const profile = path.join(temp, 'profile'), work = path.join(temp, 'work');
const env = { ...process.env, ROBOTCONSOLE_USERDATA: profile };
const cli = path.join(__dirname, 'cli.js');
const DEBUG_PORT = 9335;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [cli, ...args], { env }, (error, stdout, stderr) =>
  (error ? reject(new Error(stderr || error.message)) : resolve(stdout))));
const shownBy = async (who) => (await run('list')).trim().endsWith(who);

async function until(check, label, timeout = 40000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    const value = await Promise.resolve().then(check).catch((error) => { last = error; return null; });
    if (value) return value;
    await delay(200);
  }
  throw new Error(`Délai dépassé : ${label}${last ? ` (${last.message})` : ''}`);
}

const problems = [];
async function connect() {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json())
    .find((t) => t.type === 'page' && t.url.includes('app.localhost')), 'page de l’interface');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  let next = 0;
  const waiting = new Map();
  socket.on('message', (raw) => {
    const message = JSON.parse(raw);
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') problems.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
    waiting.get(message.id)?.(message);
  });
  const send = (method, params) => new Promise((resolve) => { const id = ++next; waiting.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable');
  return {
    socket,
    async js(expression) {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    async reload() { await send('Page.reload', {}); },
    async screenshot(file) { fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', {})).result.data, 'base64')); },
  };
}

(async () => {
  fs.mkdirSync(profile);
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'fr', robotVoice: false, robotSounds: false }));
  const daemonLog = path.join(temp, 'daemon.log'), appLog = path.join(temp, 'app.log');
  const daemonOut = fs.openSync(daemonLog, 'w'), appOut = fs.openSync(appLog, 'w');
  const daemon = spawn(process.execPath, [cli, 'start'], { env, stdio: ['ignore', daemonOut, daemonOut] });
  let app, ui, exited = null, ok = false;
  try {
    await until(() => run('add', work), 'démarrage du démon');
    await until(() => shownBy('serveur'), 'page sans écran');

    app = spawn(exe, ['--remote', `essai:${work}`], {
      cwd: root, stdio: ['ignore', appOut, appOut],
      env: { ...env, ROBOTCONSOLE_ROOT: root, ROBOTCONSOLE_NODE: process.execPath, ROBOTCONSOLE_QUIET: '1',
        ROBOTCONSOLE_SSH: JSON.stringify([process.execPath, path.join(__dirname, 'fake-ssh.js')]),
        WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` },
    });
    app.on('exit', (code) => { exited = code; });
    ui = await connect();
    const ready = `!!window.CAI?.activeSpace?.activeTab?.ptyId && (!document.getElementById('boot') || document.getElementById('boot').classList.contains('done'))`;
    const screen = `(() => { const b = CAI.spaces[0].tabs[0].term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join(''); })()`;
    await until(() => ui.js(ready), 'interface prête');
    await until(() => shownBy('pc'), 'passation au PC');
    assert.equal(await ui.js('api.platform'), process.platform);
    assert.equal(await ui.js('window.ROBOTCONSOLE_REMOTE'), true);
    console.log('OK  connexion : le workspace du serveur est affiché sur le PC');

    await until(async () => (await ui.js(screen)).includes('>'), 'invite du shell');
    await ui.js(`api.write(CAI.spaces[0].tabs[0].ptyId, 'echo "distant-$(40+2)"\\r')`);
    await until(async () => (await ui.js(screen)).includes('distant-42'), 'sortie du terminal');
    console.log('OK  terminal : commande exécutée sur le serveur');

    await ui.js(`window.__picked = null; api.pickFolder(${JSON.stringify(work)}).then((value) => { window.__picked = value; }); true`);
    await until(() => ui.js(`!!document.querySelector('.dlg-overlay input')`), 'sélecteur de dossier distant');
    await ui.js(`[...document.querySelectorAll('.dlg-overlay .dlg-actions .primary')].pop().click()`);
    await until(async () => (await ui.js('window.__picked')) === work, 'dossier choisi');
    console.log('OK  sélecteur de chemin affiché dans l’interface');

    // La liaison tombe : on tue « ssh » et ses enfants.
    const ssh = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid}" | Where-Object CommandLine -like '*fake-ssh*').ProcessId`], { encoding: 'utf8', windowsHide: true }).trim();
    assert.match(ssh, /^\d+$/, 'processus ssh');
    await ui.js('window.__avant = true');
    execFileSync('taskkill', ['/pid', ssh, '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    await until(() => ui.js(`window.__avant === undefined && ${ready}`), 'page rechargée après reconnexion');
    await until(() => shownBy('pc'), 'reconnexion');
    await until(async () => (await ui.js(screen)).includes('distant-42'), 'historique retrouvé');
    console.log('OK  coupure : reconnexion automatique, session retrouvée');

    const session = await ui.js('CAI.spaces[0].tabs[0].ptyId');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${app.pid}).CloseMainWindow() | Out-Null`], { windowsHide: true });
    await until(() => exited !== null, 'fermeture de l’application', 15000);
    assert.equal(exited, 0, 'code de sortie');
    await until(() => shownBy('serveur'), 'reprise par le serveur');
    await delay(3000);
    const saved = JSON.parse(fs.readFileSync(path.join(work, '.robot', 'state.json'), 'utf8'));
    assert.equal(saved.spaces[0].tabs[0].sessionId, session, 'le terminal est toujours là');
    console.log('OK  PC fermé : le serveur a repris le workspace');
    ok = true;
  } finally {
    if (app && exited === null) app.kill();
    ui?.socket.close();
    await run('stop').catch(() => {});
    await delay(3000);
    daemon.kill();
    const PtyClient = require('../main/ptyclient');
    await new Promise((resolve) => {
      const socket = net.connect(new PtyClient(profile).pipe);
      socket.once('connect', () => socket.end('{"t":"shutdown"}\n', resolve));
      socket.once('error', resolve);
    });
    if (!ok || problems.length) {
      console.log(`--- démon\n${fs.readFileSync(daemonLog, 'utf8').slice(-3000)}\n--- application\n${fs.readFileSync(appLog, 'utf8').slice(-3000)}`);
      console.log(`--- erreurs de la page\n${[...new Set(problems)].slice(0, 10).join('\n').slice(0, 3000)}`);
    }
    if (ok) { await delay(1500); try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {} }
  }
})().then(() => process.exit(0), (error) => { console.error('ÉCHEC', error.message); process.exit(1); });
