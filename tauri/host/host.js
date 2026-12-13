// Backend local de la version Tauri. Échange avec Rust, une ligne par message :
//   sortie : « M\t<fenêtre>\t<message pour la page> », « S\t<fenêtre>:<id>\t<réponse synchrone> »,
//            « N\t\t<demande native> », « Q\t\t »
//   entrée : « <fenêtre>\t<message de sa page> », ou un objet JSON venant de Rust.
const path = require('node:path');
const readline = require('node:readline');
const { encode, decode } = require('../web/codec');
const createCore = require('./core');

const write = (kind, id, text) => process.stdout.write(`${kind}\t${id}\t${text}\n`);
// La sortie standard est réservée au protocole.
console.log = console.info = console.debug = (...args) => console.error(...args);

const waiting = new Map();
let nextNative = 0;
const native = (op, args = {}) => new Promise((resolve, reject) => {
  const id = ++nextNative;
  waiting.set(id, { resolve, reject });
  write('N', '', JSON.stringify({ id, op, args }));
});

// Dossier de données distinct : la version Electron peut tourner en même temps sans rien partager.
const appData = process.platform === 'win32' ? process.env.APPDATA
  : process.platform === 'darwin' ? path.join(require('node:os').homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(require('node:os').homedir(), '.config');
if (!process.env.ROBOTCONSOLE_USERDATA) process.env.ROBOTCONSOLE_USERDATA = path.join(appData, 'RobotConsole-Tauri');

// Fenêtres en cours de fermeture : leur page enregistre son état, puis répond « quit ».
const unloading = new Map();
const unload = (window) => new Promise((resolve) => {
  const id = window.webContents.id;
  const done = () => { clearTimeout(timer); unloading.delete(id); resolve(); };
  const timer = setTimeout(done, 5000);
  unloading.set(id, done);
  write('M', id, encode({ type: 'closing' }));
});

const core = createCore({
  post: (windowId, message) => write('M', windowId, encode(message)),
  answer: (windowId, id, text) => write('S', `${windowId}:${id}`, text),
  native,
  unload,
  onWindowOpen: (window) => {
    native('winOpen', { window: String(window.webContents.id), page: window.page, title: window.title, maximized: !!window.maximized, ...window.bounds })
      .catch((error) => console.error('[window]', error.message));
  },
  onWindowClose: (window) => { native('winDestroy', { window: String(window.webContents.id) }).catch(() => {}); },
  exit: () => process.stdout.write('Q\t\t\n', () => process.exit(0)),
  splash: true,
  remoteShell: { open: (target, folder) => native('remoteOpen', { target, folder }) },
});
const { app } = core.electron;
const { windows } = core.electron.internal;

const find = (id) => windows.find((window) => window.webContents.id === Number(id));

// Rust signale chaque déplacement : main.js n'écrit la session qu'une fois le geste terminé.
function moved(message) {
  const window = find(message.window);
  if (!window) return;
  const { x, y, width, height, maximized, minimized } = message;
  window.minimized = minimized;
  if (minimized) return;
  window.maximized = maximized;
  window.bounds = { x, y, width, height };
  if (!maximized) window.normalBounds = window.bounds;
  clearTimeout(window.settled);
  window.settled = setTimeout(() => { if (!window.isDestroyed()) window.emit('moved'); }, 500);
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  const [, from, text] = /^(\d+)\t(.*)$/s.exec(line) || [null, null, line];
  const message = decode(text);
  if (from) {
    if (message.type === 'quit') return unloading.get(Number(from))?.();
    return core.receive(Number(from), message).catch((error) => console.error('[host]', error));
  }
  if (message.type === 'native') {
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    return message.ok ? call.resolve(message.value) : call.reject(new Error(message.error));
  }
  if (message.type === 'bounds') return moved(message);
  if (message.type === 'close') return find(message.window)?.close();
});
// Rust a disparu : on enregistre et on s'arrête.
input.on('close', () => app.quit());
