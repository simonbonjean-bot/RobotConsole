// RobotConsole sur un serveur : main.js sans Electron, une « fenêtre » par workspace. Chaque fenêtre est
// affichée soit par le navigateur sans écran du serveur, soit par le RobotConsole d'un PC connecté,
// jamais par les deux. Passer de l'un à l'autre revient à fermer puis rouvrir RobotConsole : l'état
// est enregistré et les terminaux (main/ptyhost.js) continuent de tourner.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { listenLocal } = require('../main/local-socket');
const { userData, endpoint, PROTOCOL } = require('./paths');
const approvals = require('./approvals');

process.env.ROBOTCONSOLE_USERDATA = userData;
process.env.ROBOTCONSOLE_SERVER = '1';
console.log = console.info = console.debug = (...args) => console.error(...args);

const PING_MS = 10000, DEAD_MS = 35000;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sessions = new Map(); // wcId -> session
let core, web, browser, stopping = false, urlListener = null, lastDesktop = null;

function writeLine(socket, kind, id, text) { if (socket?.writable) socket.write(`${kind}\t${id}\t${text}\n`); }

// ---------- Fonctions natives : faites sur place, ou demandées au PC connecté ----------
const nativeWaiting = new Map();
let nextNative = 0;
function askDesktop(op, args) {
  const socket = lastDesktop;
  if (!socket?.writable) return null;
  const id = ++nextNative;
  return new Promise((resolve, reject) => {
    nativeWaiting.set(id, { socket, resolve, reject });
    writeLine(socket, 'N', '', JSON.stringify({ id, op, args }));
  });
}
// Le sélecteur de fichiers est affiché dans l'interface du PC : lui seul peut parcourir le serveur.
async function pick({ title, defaultPath, directory }) {
  const socket = lastDesktop;
  if (!socket?.writable) return [];
  const id = ++nextNative;
  const value = await new Promise((resolve, reject) => {
    nativeWaiting.set(id, { socket, resolve, reject });
    writeLine(socket, 'M', '', encode({ type: 'pick', id, args: { title, defaultPath, directory } }));
  });
  return value ? [value] : [];
}

async function native(op, args = {}) {
  if (op === 'trash') return require('./trash')(args.path);
  if (op === 'openExternal' && urlListener) return urlListener(args.url);
  if (op === 'openDialog') return pick(args);
  if (op === 'messageBox') return (await askDesktop(op, args)) ?? args.cancelId ?? 0;
  if (op === 'clipboardRead') return (await askDesktop(op, args)) ?? '';
  if (op === 'clipboardWrite' || op === 'openExternal') return (await askDesktop(op, args)) ?? null;
  return null; // openPath, showItem, fenêtres : sans objet sur un serveur
}

// ---------- Qui affiche une fenêtre ----------
const alive = (session) => !stopping && sessions.get(session.id) === session && !session.window.isDestroyed();

// Les passations d'une fenêtre se font une par une.
function queue(session, task) {
  const next = session.chain.then(task);
  session.chain = next.catch((error) => console.error('[server]', error));
  return next;
}

async function openPage(session) {
  if (!alive(session) || session.desktop || session.target) return;
  try {
    session.target = await browser.open(web.pageUrl(session.id));
  } catch (error) {
    console.error('[headless]', error.message);
    setTimeout(() => queue(session, () => openPage(session)), 10000);
  }
}

// La page enregistre son état (comme à la fermeture d'une fenêtre), puis est fermée.
async function closePage(session) {
  const { page, target } = session;
  if (page?.readyState === 1) {
    const saved = new Promise((resolve) => { session.saved = resolve; });
    page.send('{"type":"closing"}');
    await Promise.race([saved, delay(5000)]);
  }
  session.saved = null;
  session.page = null;
  session.target = null;
  page?.close();
  if (target) await browser.close(target);
  core.reset(session.id);
}

function onPage(windowId, page) {
  const session = sessions.get(windowId);
  if (!session || session.desktop) return page.close();
  session.page = page;
  page.on('message', (raw) => {
    if (session.page !== page) return;
    const message = decode(String(raw));
    if (message.type === 'quit') return session.saved?.();
    if (message.type === 'log') return console.error('[page]', message.text);
    core.receive(windowId, message).catch((error) => console.error('[server]', error));
  });
  page.on('close', () => {
    if (session.page !== page) return;
    // Page ou navigateur disparu sans qu'on l'ait demandé : on rouvre.
    session.saved?.();
    queue(session, async () => {
      if (session.page !== page) return;
      await closePage(session);
      await delay(2000);
      await openPage(session);
    });
  });
}

function onSync(windowId, id, line, reply) {
  const session = sessions.get(windowId);
  if (!session) return reply('false');
  session.sync.set(String(id), reply);
  core.receive(windowId, { ...decode(line), id }).catch((error) => console.error('[server]', error));
}

function post(windowId, message) {
  const session = sessions.get(windowId);
  if (!session) return;
  if (session.desktop) writeLine(session.desktop, 'M', '', encode(message));
  else if (session.page?.readyState === 1) session.page.send(encode(message));
}

function answer(windowId, id, text) {
  const session = sessions.get(windowId);
  const reply = session?.sync.get(String(id));
  if (reply) { session.sync.delete(String(id)); return reply(text); }
  writeLine(session?.desktop, 'S', id, text);
}

// Le PC prend la main sur un workspace ; il la rend en se déconnectant, proprement ou non.
function attach(session, socket, lines) {
  let released = false, seen = Date.now();
  // Un PC mis en veille laisse une connexion à moitié ouverte : ses terminaux, faute d'accusés de
  // réception, finiraient par se bloquer. Sans réponse, le serveur reprend la main.
  const heartbeat = setInterval(() => {
    if (Date.now() - seen > DEAD_MS) { release(); socket.destroy(); } else writeLine(socket, 'P', '', '');
  }, PING_MS);
  const release = () => {
    if (released) return;
    released = true;
    clearInterval(heartbeat);
    for (const [id, call] of nativeWaiting) if (call.socket === socket) { nativeWaiting.delete(id); call.reject(new Error('PC déconnecté')); }
    if (lastDesktop === socket) lastDesktop = null;
    queue(session, async () => {
      if (session.desktop !== socket) return;
      session.desktop = null;
      core.reset(session.id);
      await openPage(session);
    });
    socket.end();
  };
  const receive = (line) => {
    if (!line) return;
    seen = Date.now();
    let message;
    try { message = decode(line); } catch { return; }
    if (message.type === 'pong') return;
    if (message.type === 'quit') return release();
    if (message.type === 'native') {
      const call = nativeWaiting.get(message.id);
      if (!call) return;
      nativeWaiting.delete(message.id);
      return message.ok ? call.resolve(message.value) : call.reject(new Error(message.error));
    }
    if (session.desktop !== socket) return;
    lastDesktop = socket;
    core.receive(session.id, message).catch((error) => console.error('[server]', error));
  };
  const ready = queue(session, async () => {
    if (session.desktop) {
      writeLine(session.desktop, 'X', '', 'Un autre PC a pris la main sur ce workspace.');
      session.desktop.end();
      session.desktop = null;
      core.reset(session.id);
    }
    await closePage(session);
    if (released) return openPage(session);
    seen = Date.now();
    session.desktop = lastDesktop = socket;
    writeLine(socket, 'H', '', JSON.stringify({ protocol: PROTOCOL, platform: process.platform, root: session.root }));
  });
  lines.on('line', (line) => ready.then(() => receive(line)));
  lines.on('close', release);
  socket.on('error', release);
}

// ---------- Workspaces ----------
const openList = () => core.electron.internal.handlers.get('ws:listOpen')({ sender: { id: 0 } });
const sameDir = (a, b) => require('../main/platform').pathKey(a) === require('../main/platform').pathKey(b);

function findSession(dir) {
  const root = path.resolve(dir);
  return [...sessions.values()].find((session) => session.root && sameDir(session.root, root) && session.main);
}

async function openWorkspace(dir) {
  const root = path.resolve(dir);
  if (!fs.statSync(root).isDirectory()) throw new Error(`Ce n'est pas un dossier : ${root}`);
  core.electron.ipcMain.emit('ws:open', { sender: { id: 0 } }, root);
  await new Promise(setImmediate); // la fenêtre s'enregistre à son premier « loadFile »
}

function register(window) {
  const id = window.webContents.id;
  const session = { id, window, page: null, target: null, desktop: null, saved: null, chain: Promise.resolve(), sync: new Map(), root: null, main: true };
  sessions.set(id, session);
  const entry = openList().find((item) => item.wcId === id);
  Object.assign(session, { root: entry?.root || null, main: entry?.winId === 'main' });
  queue(session, () => openPage(session));
}

function unregister(window) {
  const session = sessions.get(window.webContents.id);
  if (!session) return;
  sessions.delete(window.webContents.id);
  if (session.desktop) { writeLine(session.desktop, 'Q', '', ''); session.desktop.end(); }
  if (session.target) browser.close(session.target);
}

async function shutdown() {
  if (stopping) return;
  await Promise.all([...sessions.values()].map((session) => queue(session, async () => {
    if (session.desktop) { writeLine(session.desktop, 'M', '', '{"type":"closing"}'); await delay(1000); }
    else await closePage(session);
  }).catch(() => {})));
  stopping = true;
  core.electron.app.quit();
}

// ---------- Commandes (robotconsole-server) ----------
const relayCall = (channel, ...args) => core.electron.internal.handlers.get(channel)({ sender: { id: 0 } }, ...args);

const commands = {
  async status() {
    return { pid: process.pid, userData, relay: await relayCall('relay:status'), approvals: approvals.list(), workspaces: await commands.list() };
  },
  async list() {
    return [...sessions.values()].filter((s) => s.root && s.main)
      .map((s) => ({ root: s.root, name: require('../main/workspace').load(s.root).name, shownBy: s.desktop ? 'pc' : s.page ? 'serveur' : 'démarrage' }));
  },
  async add({ dir }) { await openWorkspace(dir); return { root: path.resolve(dir) }; },
  async remove({ dir }) {
    const session = findSession(dir);
    if (!session) throw new Error('Ce workspace n’est pas ouvert');
    if (session.desktop) throw new Error('Ce workspace est affiché sur un PC : fermez-le là-bas d’abord.');
    await queue(session, () => closePage(session));
    session.window.close();
    return {};
  },
  approve: ({ code }) => { if (!approvals.answer(code, true)) throw new Error('Aucune demande avec ce code'); return {}; },
  deny: ({ code }) => { if (!approvals.answer(code, false)) throw new Error('Aucune demande avec ce code'); return {}; },
  async 'relay-login'({ url }, emit) {
    urlListener = (address) => { emit({ url: address }); };
    try {
      const status = await relayCall('relay:login', url);
      if (status.error && !status.linked) throw new Error(status.error);
      return status;
    } finally { urlListener = null; }
  },
  'relay-logout': () => relayCall('relay:logout'),
  stop() { setImmediate(shutdown); return {}; },
};

let decode, encode;

function connection(socket) {
  const lines = readline.createInterface({ input: socket, crlfDelay: Infinity });
  socket.on('error', () => {});
  lines.once('line', async (first) => {
    const emit = (value) => { if (socket.writable) socket.write(JSON.stringify(value) + '\n'); };
    try {
      const request = JSON.parse(first);
      if (request.cmd === 'attach') {
        if (!findSession(request.dir)) await openWorkspace(request.dir);
        const session = findSession(request.dir);
        if (!session) throw new Error('Workspace impossible à ouvrir');
        return attach(session, socket, lines);
      }
      if (!Object.hasOwn(commands, request.cmd)) throw new Error(`Commande inconnue : ${request.cmd}`);
      emit({ done: true, ok: true, value: await commands[request.cmd](request, emit) });
    } catch (error) {
      emit({ done: true, ok: false, error: String(error.message || error) });
    }
    socket.end();
  });
}

async function start() {
  // Le socket d'abord : il refuse un second démon avant que main.js ne démarre quoi que ce soit.
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const control = net.createServer((socket) => ready.then(() => connection(socket)));
  await listenLocal(control, endpoint);

  ({ encode, decode } = require('../tauri/web/codec'));
  const Headless = require('./headless');
  browser = new Headless({ profile: path.join(userData, 'headless') });
  web = await require('./web')({ onPage, onSync });
  core = require('../tauri/host/core')({
    post, answer, native, multiWindow: true, onWindowOpen: register, onWindowClose: unregister,
    exit: async () => { await browser.stop(); web.close(); control.close(); setTimeout(() => process.exit(0), 100); },
  });
  setImmediate(started);
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  console.error(`[server] prêt (données : ${userData})`);
}

module.exports = start;
