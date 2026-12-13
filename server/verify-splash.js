// Vérifie l'écran de démarrage de la version Tauri et les workspaces distants créés depuis l'interface,
// avec un faux « ssh » et des profils temporaires : création, erreur affichée, enregistrement, réouverture.
// Usage (après « cargo build » dans tauri/src-tauri) : node server/verify-splash.js [dossier-des-captures]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile, execFileSync } = require('node:child_process');
const WebSocket = require('ws');

const root = path.join(__dirname, '..');
const exe = path.join(root, 'tauri', 'src-tauri', 'target', 'debug', 'robotconsole.exe');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rc-splash-')));
const shots = path.resolve(process.argv[2] || temp);
const serverProfile = path.join(temp, 'serveur'), pcProfile = path.join(temp, 'pc');
const work = path.join(temp, 'projet été'); // créé par l'application
const serverEnv = { ...process.env, ROBOTCONSOLE_USERDATA: serverProfile };
const cli = path.join(__dirname, 'cli.js');
const DEBUG_PORT = 9336;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [cli, ...args], { env: serverEnv }, (error, stdout, stderr) =>
  (error ? reject(new Error(stderr || error.message)) : resolve(stdout))));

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
// Les deux processus (écran de démarrage, fenêtre distante) partagent le même port de débogage.
async function page(file, label) {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json())
    .find((t) => t.type === 'page' && t.url.endsWith(file)), label);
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
  // Une page détruite ne répond plus : sans délai, la vérification resterait bloquée.
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error(`page sans réponse (${label}) : ${params?.expression || method}`)), 20000);
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  return {
    socket,
    async js(expression) {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    async screenshot(name) { fs.writeFileSync(path.join(shots, name), Buffer.from((await send('Page.captureScreenshot', {})).result.data, 'base64')); },
  };
}

const appEnv = {
  ...process.env, ROBOTCONSOLE_USERDATA: pcProfile, ROBOTCONSOLE_ROOT: root, ROBOTCONSOLE_NODE: process.execPath, ROBOTCONSOLE_QUIET: '1',
  ROBOTCONSOLE_SSH: JSON.stringify([process.execPath, path.join(__dirname, 'fake-ssh.js')]),
  WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}`,
};
// La fenêtre distante est lancée avec « USERDATA » du PC, mais son faux ssh doit joindre le démon d'essai.
appEnv.ROBOTCONSOLE_SSH = JSON.stringify([process.execPath, path.join(temp, 'ssh.js')]);

// Processus « robotconsole.exe » de cet essai uniquement : reconnus à leur dossier temporaire.
const remoteApps = () => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `(Get-CimInstance Win32_Process -Filter "Name='robotconsole.exe'" | Where-Object CommandLine -like '*${path.basename(temp)}*').ProcessId`],
{ encoding: 'utf8', windowsHide: true }).split(/\s+/).filter(Boolean);
const closeApp = (pid) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).CloseMainWindow() | Out-Null`], { windowsHide: true });

(async () => {
  fs.mkdirSync(serverProfile);
  fs.mkdirSync(pcProfile);
  fs.mkdirSync(shots, { recursive: true });
  const settings = JSON.stringify({ language: 'fr', robotVoice: false, robotSounds: false });
  fs.writeFileSync(path.join(serverProfile, 'settings.json'), settings);
  fs.writeFileSync(path.join(pcProfile, 'settings.json'), settings);
  fs.writeFileSync(path.join(temp, 'ssh.js'), `process.env.ROBOTCONSOLE_USERDATA = ${JSON.stringify(serverProfile)};\nrequire(${JSON.stringify(path.join(__dirname, 'fake-ssh.js'))});\n`);
  const logs = ['demon.log', 'app.log'].map((name) => path.join(temp, name));
  const [daemonOut, appOut] = logs.map((file) => fs.openSync(file, 'w'));
  const daemon = spawn(process.execPath, [cli, 'start'], { env: serverEnv, stdio: ['ignore', daemonOut, daemonOut] });
  const launch = () => {
    const app = spawn(exe, [], { cwd: root, stdio: ['ignore', appOut, appOut], env: appEnv });
    const state = { app, exited: null };
    app.on('exit', (code) => { state.exited = code; });
    return state;
  };
  let first, second, third, ok = false;
  const remoteStore = () => JSON.parse(fs.readFileSync(path.join(pcProfile, 'remotes.json'), 'utf8'));
  try {
    await until(() => run('list').then(() => true), 'démarrage du démon');

    first = launch();
    const splash = await page('renderer/splash.html', 'écran de démarrage');
    await until(() => splash.js(`!!document.querySelector('#sp-remote:not([hidden])')`), 'bouton « Workspace distant »');
    console.log('OK  écran de démarrage affiché dans Tauri');

    const fill = (target, folder, create) => splash.js(`(() => {
      document.querySelector('#sp-remote').click();
      document.querySelector('#sp-remote-target').value = ${JSON.stringify(target)};
      document.querySelector('#sp-remote-folder').value = ${JSON.stringify(folder)};
      document.querySelector('#sp-remote-mkdir').checked = ${create};
      document.querySelector('#sp-remote-form').requestSubmit();
      return true;
    })()`);
    const error = () => splash.js(`document.querySelector('#sp-remote-status.error')?.textContent || ''`);
    await fill('injoignable', work, false);
    await until(async () => (await error()).includes('Connection refused'), 'erreur de connexion affichée');
    await fill('essai', work, false);
    await until(async () => (await error()).includes('n’existe pas sur le serveur'), 'dossier absent signalé');
    assert.ok(!fs.existsSync(path.join(pcProfile, 'remotes.json')), 'rien n’est enregistré après un échec');
    console.log('OK  erreurs affichées dans le dialogue, rien d’enregistré');

    await splash.screenshot('dialogue.png');
    await fill('essai', work, true);
    const remote = await page('renderer/index.html', 'fenêtre du workspace distant');
    await until(() => remote.js(`window.ROBOTCONSOLE_REMOTE === true && !!window.CAI?.activeSpace?.activeTab?.ptyId`), 'interface distante prête');
    assert.ok(fs.statSync(work).isDirectory(), 'le dossier est créé sur le serveur');
    assert.equal(await remote.js(`window.api.context().then((c) => c.ws.root)`), work);
    assert.deepEqual(remoteStore().map((w) => [w.target, w.folder, w.name]), [['essai', work, 'projet été']]);
    await until(() => first.exited !== null, 'l’écran de démarrage laisse la place');
    await delay(1000);
    assert.equal(remoteApps().length, 1, 'la fenêtre distante reste ouverte');
    console.log('OK  création : dossier créé, workspace enregistré et ouvert dans sa fenêtre');
    await remote.screenshot('distant.png');
    remote.socket.close();
    splash.socket.close();
    closeApp(remoteApps()[0]);
    await until(() => !remoteApps().length, 'fermeture de la fenêtre distante');
    await until(async () => (await run('list')).trim().endsWith('serveur'), 'reprise par le serveur');

    second = launch();
    const again = await page('renderer/splash.html', 'écran de démarrage au relancement');
    await until(() => again.js(`!!document.querySelector('.sp-ws-badge')`), 'workspace distant dans la liste');
    assert.equal(await again.js(`document.querySelector('.sp-ws-name').firstChild.textContent`), 'projet été');
    await again.screenshot('liste.png');
    await again.js(`document.querySelector('.sp-ws').click(), true`);
    const reopened = await page('renderer/index.html', 'réouverture depuis la liste');
    await until(() => reopened.js(`window.ROBOTCONSOLE_REMOTE === true && !!window.CAI?.activeSpace`), 'interface distante prête');
    await until(() => second.exited !== null, 'l’écran de démarrage laisse la place');
    console.log('OK  relancement : le workspace distant est dans la liste et se rouvre');

    // Sans écran de démarrage, on y revient depuis le menu des workspaces d'une fenêtre.
    again.socket.close();
    reopened.socket.close();
    closeApp(remoteApps()[0]);
    await until(() => !remoteApps().length, 'fermeture de la fenêtre distante');
    fs.writeFileSync(path.join(pcProfile, 'settings.json'), JSON.stringify({ ...JSON.parse(settings), showSplash: false }));
    third = launch();
    const local = await page('renderer/index.html', 'fenêtre locale');
    await until(() => local.js(`!!window.CAI?.activeSpace`), 'interface locale prête');
    assert.ok(await local.js(`document.querySelector('#ws-badge').getBoundingClientRect().width > 0`), 'bouton du workspace visible');
    await local.js(`document.querySelector('#ws-badge').click(), true`);
    await delay(500);
    await local.screenshot('menu.png');
    await until(() => local.js(`document.body.innerText.includes('Nouveau workspace distant…')`), 'entrées du menu');
    assert.ok(await local.js(`document.body.innerText.includes('Workspaces distants')`), 'liste des distants dans le menu');
    await local.js(`window.api.openRemoteWorkspace().then(() => true)`);
    const fromMenu = await page('renderer/splash.html', 'écran de démarrage depuis le menu');
    await until(() => fromMenu.js(`!!document.querySelector('.sp-ws-badge')`), 'liste affichée');
    local.socket.close();
    fromMenu.socket.close();
    console.log('OK  menu d’une fenêtre : workspaces distants et retour à l’écran de démarrage');
    ok = true;
  } finally {
    await run('stop').catch(() => {});
    await delay(3000);
    daemon.kill();
    // Les services de terminaux survivent volontairement aux applications : ceux des deux profils jetables.
    const PtyClient = require('../main/ptyclient');
    for (const profile of [serverProfile, pcProfile]) await new Promise((resolve) => {
      const socket = net.connect(new PtyClient(profile).pipe);
      socket.once('connect', () => socket.end('{"t":"shutdown"}\n', resolve));
      socket.once('error', resolve);
    });
    for (const pid of remoteApps()) closeApp(pid);
    for (const state of [first, second, third]) if (state && state.exited === null) state.app.kill();
    if (!ok || problems.length) {
      for (const file of logs) console.log(`--- ${path.basename(file)}\n${fs.readFileSync(file, 'utf8').slice(-3000)}`);
      console.log(`--- erreurs des pages\n${[...new Set(problems)].slice(0, 10).join('\n').slice(0, 3000)}`);
    }
  }
})().then(() => process.exit(0), (error) => { console.error('ÉCHEC', error.message); process.exit(1); });
