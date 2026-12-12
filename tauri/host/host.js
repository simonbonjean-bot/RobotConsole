// Backend local de la version Tauri. Échange avec Rust, une ligne par message :
//   sortie : « M\t\t<message pour la page> », « S\t<id>\t<réponse synchrone> », « N\t\t<demande native> », « Q\t\t »
//   entrée : un objet JSON par ligne.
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

const core = createCore({
  post: (_windowId, message) => write('M', '', encode(message)),
  answer: (_windowId, id, text) => write('S', id, text),
  native,
  exit: () => process.stdout.write('Q\t\t\n', () => process.exit(0)),
});
const { app } = core.electron;
const { windows } = core.electron.internal;

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  const message = decode(line);
  if (message.type === 'native') {
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    return message.ok ? call.resolve(message.value) : call.reject(new Error(message.error));
  }
  if (message.type === 'quit') return app.quit();
  core.receive(windows[0]?.webContents.id, message).catch((error) => console.error('[host]', error));
});
// Rust a disparu : on enregistre et on s'arrête.
input.on('close', () => app.quit());
