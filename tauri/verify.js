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
const pages = async () => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json())
  .filter((t) => t.type === 'page' && t.url.includes('app.localhost'));
async function connect(known = []) {
  const target = await until(async () => (await pages()).find((t) => !known.includes(t.id)), 'page de l’interface');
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
    id: target.id,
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
  let app, exited = null;
  const launch = () => {
    exited = null;
    app = spawn(exe, [], {
      cwd: root, stdio: ['ignore', out, out],
      env: { ...process.env, ROBOTCONSOLE_USERDATA: profile, ROBOTCONSOLE_ROOT: root, WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` },
    });
    app.on('exit', (code) => { exited = code; });
  };
  launch();
  let ui, ptyId;
  const sockets = [];
  const win32 = (...args) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'windows.ps1'), '-ProcessId', String(app.pid), ...args.map(String)], { encoding: 'utf8', windowsHide: true });
  const nativeWindows = () => win32().split(/\r?\n/).filter(Boolean).map((line) => { const [handle, title] = line.split('\t'); return { handle, title }; });
  const session = () => JSON.parse(fs.readFileSync(path.join(profile, 'windows.json'), 'utf8'));
  const spaceNames = (page) => page.js('CAI.spaces.map((s) => s.name).join()');
  const ready = `!!window.CAI?.activeSpace?.activeTab?.ptyId && (!document.getElementById('boot') || document.getElementById('boot').classList.contains('done'))`;
  // Ouvre une page de plus et attend que son interface soit prête.
  const opened = async (action) => {
    const known = (await pages().catch(() => [])).map((t) => t.id);
    await action();
    const page = await connect(known);
    sockets.push(page.socket);
    await until(() => page.js(ready), 'nouvelle fenêtre prête').catch(async (error) => {
      const state = await page.js(`new Promise((done) => { const t = setTimeout(() => done(false), 3000); requestAnimationFrame(() => { clearTimeout(t); done(true); }); }).then((raf) => JSON.stringify({ raf, espaces: CAI.spaces.length, hidden: document.hidden, focus: document.hasFocus(), taille: [innerWidth, innerHeight], position: [screenX, screenY] }))`);
      await page.screenshot(path.join(shots, "bloque.png"));
      throw new Error(`${error.message} ${state}`);
    });
    return page;
  };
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

    if (process.platform === 'win32') {
      const press = (action) => ui.js(`document.querySelector('.win-controls [data-action="${action}"]').click()`);
      const icon = () => ui.js(`document.querySelector('.win-controls [data-action="maximize"]').title`);
      assert.ok(await ui.js(`(() => { const last = document.getElementById('btn-help').getBoundingClientRect(); return last.right <= document.querySelector('.win-controls').getBoundingClientRect().left; })()`), 'boutons de l’en-tête recouverts');
      await press('maximize');
      await until(async () => (await icon()) === 'Restaurer', 'fenêtre agrandie');
      await press('maximize');
      await until(async () => (await icon()) === 'Agrandir', 'fenêtre restaurée');
      console.log('OK  barre de titre : intégrée à l’en-tête, boutons fonctionnels');
    }

    // ---------- Workspaces et fenêtres multiples ----------
    const blank = nativeWindows()[0].handle;
    const folder = path.join(temp, 'projet');
    fs.mkdirSync(folder);
    const ws = await opened(() => ui.js(`api.openWorkspace(${JSON.stringify(folder)})`));
    assert.equal(await ws.js('api.context().then((c) => c.ws.root)'), folder);
    assert.equal(await ui.js('api.context().then((c) => c.ws)'), null);
    assert.equal(await ui.js('api.listOpenWorkspaces().then((l) => l.length)'), 2);
    await until(() => session().length === 2, 'session à deux fenêtres');
    await ws.js(`api.write(CAI.spaces[0].tabs[0].ptyId, 'echo "projet-$(6*7)"\\r')`);
    const wsScreen = `(() => { const b = CAI.spaces[0].tabs[0].term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join(''); })()`;
    await until(async () => (await ws.js(wsScreen)).includes('projet-42'), 'terminal de la seconde fenêtre');
    assert.ok(!(await ui.js(screen)).includes('projet-42'), 'sortie dans la mauvaise fenêtre');
    console.log('OK  workspace : ouvert dans sa fenêtre, terminaux séparés');

    const wsHandle = nativeWindows().find((w) => w.handle !== blank).handle;
    const payload = { version: 2, active: 0, maximized: null, layout: null, spaces: [{ name: 'Détaché', seed: 'detache', rid: 'det00001', activeTab: 0, voice: false, sound: false, tabs: [{ kind: 'terminal', cwd: folder }] }] };
    const detached = await opened(() => ws.js(`api.detachSpace(${JSON.stringify(payload)}, { x: 120, y: 140 })`));
    assert.equal(await spaceNames(detached), 'Détaché');
    assert.equal(await ws.js('api.listWindows().then((l) => l.length)'), 1);
    await until(() => session().some((w) => w.winId !== 'main' && Math.abs(w.bounds.x - 120) < 20 && Math.abs(w.bounds.y - 140) < 20), 'position de la fenêtre détachée');
    console.log('OK  espace détaché : fenêtre secondaire à la position demandée');

    const handle = nativeWindows().find((w) => ![blank, wsHandle].includes(w.handle)).handle;
    win32('-Action', 'close', '-Handle', handle);
    await until(() => detached.js(`!!document.querySelector('.close-choice')`), 'question à la fermeture');
    detached.js(`document.querySelector('.close-choice .primary').click()`).catch(() => {});
    await until(async () => (await pages()).length === 2, 'fenêtre secondaire fermée');
    await until(async () => (await spaceNames(ws)).includes('Détaché'), 'espace revenu');
    assert.equal(session().length, 2);
    console.log('OK  fenêtre secondaire : ses espaces reviennent dans la principale');

    const moved = () => session().find((w) => w.ws === folder)?.bounds;
    const before = moved();
    win32('-Action', 'move', '-Handle', wsHandle, '-X', 320, '-Y', 260);
    await until(() => moved() && (moved().x !== before.x || moved().y !== before.y), 'déplacement enregistré');
    win32('-Action', 'close', '-Handle', wsHandle);
    await until(async () => (await pages()).length === 1, 'fenêtre du workspace fermée');
    await until(() => session().length === 1, 'session à une fenêtre');
    assert.equal(exited, null, 'l’application reste ouverte');
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, '.robot', 'state.json'), 'utf8')).spaces.length, 2, 'état du workspace');
    console.log('OK  fermeture d’une fenêtre : état enregistré, l’autre reste');

    const again = await opened(() => ui.js(`api.openWorkspace(${JSON.stringify(folder)})`));
    assert.equal((await spaceNames(again)).split(',').length, 2);
    win32('-Action', 'close', '-Handle', blank);
    await until(async () => (await pages()).length === 1, 'fenêtre vide fermée');
    await again.js(`api.terminatePtySession(CAI.spaces[0].tabs[0].ptyId)`);
    const last = nativeWindows()[0].handle;
    // La fenêtre rouverte a sa propre position (en cascade) : c'est elle qui doit être reprise.
    await until(() => session().length === 1 && moved()?.x > 0, 'position de la dernière fenêtre');
    const bounds = moved();
    win32('-Action', 'close', '-Handle', last);
    await until(() => exited !== null, 'fermeture de l’application', 15000);
    assert.equal(exited, 0, 'code de sortie');
    assert.deepEqual(session().map((w) => w.ws), [folder], 'dernière fenêtre à rouvrir');
    console.log('OK  dernière fenêtre fermée : application arrêtée, session gardée');

    const restored = await opened(launch);
    assert.equal(await restored.js('api.context().then((c) => c.ws.root)'), folder);
    assert.ok(Math.abs(session()[0].bounds.x - bounds.x) < 10 && Math.abs(session()[0].bounds.y - bounds.y) < 10, `position : ${JSON.stringify([session()[0].bounds, bounds])}`);
    win32('-Action', 'close', '-Handle', nativeWindows()[0].handle);
    await until(() => exited !== null, 'seconde fermeture', 15000);
    assert.equal(exited, 0, 'code de sortie');
    console.log('OK  relancement : workspace et position retrouvés');
  } finally {
    if (exited === null) app.kill();
    ui?.socket.close();
    for (const socket of sockets) socket.close();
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
