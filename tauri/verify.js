// Vérifie la version Tauri de bout en bout, sur un profil temporaire : l'interface actuelle démarre,
// les terminaux, les fichiers et la sauvegarde fonctionnent, puis la fermeture enregistre l'état.
// Usage (après « cargo build ») : node tauri/verify.js [dossier-des-captures]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const WebSocket = require('../node_modules/ws');

const root = path.join(__dirname, '..');
const exe = path.join(__dirname, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'robotconsole.exe' : 'robotconsole');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-tauri-app-'));
const shots = path.resolve(process.argv[2] || temp);
const profile = path.join(temp, 'profile'), work = path.join(temp, 'work');
const DEBUG_PORT = 9334;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  fs.writeFileSync(path.join(work, 'exemple été.txt'), 'bonjour\n');
  execFileSync('git', ['init', '--quiet'], { cwd: work });
  fs.writeFileSync(path.join(profile, 'state.json'), JSON.stringify({
    version: 2, active: 0,
    spaces: [{ name: 'Essai', seed: 'tauri', rid: 'tauri001', activeTab: 0, voice: false, sound: false,
      tabs: [{ kind: 'terminal', cwd: work }, { kind: 'explorer', root: work, view: 'tree' }] }],
  }));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'fr', showSplash: false, robotVoice: false, robotSounds: false }));

  const log = path.join(temp, 'app.log'), out = fs.openSync(log, 'w');
  const app = spawn(exe, [], {
    cwd: root, stdio: ['ignore', out, out],
    env: { ...process.env, ROBOTCONSOLE_USERDATA: profile, ROBOTCONSOLE_ROOT: root, WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` },
  });
  let exited = null;
  app.on('exit', (code) => { exited = code; });
  let ui, ptyId;
  try {
    ui = await connect();
    await until(() => ui.js(`!!window.CAI?.activeSpace?.activeTab?.ptyId && (!document.getElementById('boot') || document.getElementById('boot').classList.contains('done'))`), 'interface prête');
    console.log('OK  démarrage : interface actuelle affichée, terminal attaché');

    ptyId = await ui.js('CAI.activeSpace.activeTab.ptyId');
    const screen = `(() => { const b = CAI.spaces[0].tabs[0].term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join(''); })()`;
    await until(async () => (await ui.js(screen)).includes('>'), 'invite du shell');
    await ui.js(`api.write(CAI.spaces[0].tabs[0].ptyId, 'echo "essai-é€-$(40+2)"\\r')`);
    await until(async () => (await ui.js(screen)).includes('essai-é€-42'), 'sortie du terminal');
    console.log('OK  terminal : commande exécutée par le ptyhost actuel');

    const names = await ui.js(`api.listDir(${JSON.stringify(work)}).then((list) => list.map((e) => e.name))`);
    assert.ok(names.includes('exemple été.txt'), `liste : ${names}`);
    const git = await ui.js(`api.gitStatus(${JSON.stringify(work)}).then((s) => JSON.stringify(s))`);
    assert.ok(git.includes('exemple'), `git : ${git}`);
    console.log('OK  fichiers et Git : liste et état du dépôt');

    // Appel synchrone, utilisé à la fermeture.
    assert.equal(await ui.js(`api.saveState({ version: 2, active: 0, spaces: [], marque: 'synchrone' }, true)`), true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'state.json'), 'utf8')).marque, 'synchrone');
    console.log('OK  sauvegarde synchrone');

    await ui.js(`api.writeClipboard('presse-papiers é')`);
    await delay(500);
    assert.equal(await ui.js('api.readClipboard()'), 'presse-papiers é');
    console.log('OK  presse-papiers (fonction native en Rust)');

    await assert.rejects(() => ui.js(`api.listDir(${JSON.stringify(path.join(work, 'absent'))})`), /Error invoking remote method 'fs:list'/);
    console.log('OK  erreurs transmises à l’interface');

    await ui.reload();
    await until(() => ui.js(`!!window.CAI?.activeSpace?.activeTab?.ptyId`), 'interface rechargée');
    await until(async () => (await ui.js(screen)).includes('essai-é€-42'), 'historique du terminal rejoué');
    console.log('OK  rechargement : le terminal est rattaché avec son historique');

    await delay(1500);
    await ui.screenshot(path.join(shots, 'interface.png'));

    await ui.js(`api.terminatePtySession(CAI.spaces[0].tabs[0].ptyId)`);
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${app.pid}).CloseMainWindow() | Out-Null`], { windowsHide: true });
    await until(() => exited !== null, 'fermeture de l’application', 15000);
    assert.equal(exited, 0, 'code de sortie');
    assert.ok(JSON.parse(fs.readFileSync(path.join(profile, 'state.json'), 'utf8')).spaces.length === 1, 'état enregistré à la fermeture');
    console.log('OK  fermeture : état enregistré, application arrêtée');
  } finally {
    if (exited === null) app.kill();
    ui?.socket.close();
    // Les terminaux survivent à l'application : on arrête l'hôte de ce profil temporaire.
    const PtyClient = require('../main/ptyclient');
    await new Promise((resolve) => {
      const socket = require('node:net').connect(new PtyClient(profile).pipe);
      socket.once('connect', () => socket.end('{"t":"shutdown"}\n', resolve));
      socket.once('error', resolve);
    });
    fs.closeSync(out);
    const journal = fs.readFileSync(log, 'utf8').trim();
    if (journal) console.log(`--- journal de l'application\n${journal.slice(-3000)}`);
    if (problems.length) console.log(`--- erreurs de la page (${problems.length})\n${[...new Set(problems)].slice(0, 12).join('\n').slice(0, 3000)}`);
  }
})().catch((error) => { console.error('ÉCHEC', error.message); process.exitCode = 1; });
