// Exécute main.js sans Electron. Échange avec Rust, une ligne par message :
//   sortie : « M\t\t<message pour la page> », « S\t<id>\t<réponse synchrone> », « N\t\t<demande native> », « Q\t\t »
//   entrée : un objet JSON par ligne.
const path = require('node:path');
const Module = require('node:module');
const readline = require('node:readline');
const { encode, decode } = require('../web/codec');
const createElectron = require('./electron-shim');

const root = path.join(__dirname, '..', '..');
const write = (kind, id, text) => process.stdout.write(`${kind}\t${id}\t${text}\n`);
// La sortie standard est réservée au protocole.
console.log = console.info = console.debug = (...args) => console.error(...args);

const post = (message) => write('M', '', encode(message));
const waiting = new Map();
let nextNative = 0;
const native = (op, args = {}) => new Promise((resolve, reject) => {
  const id = ++nextNative;
  waiting.set(id, { resolve, reject });
  write('N', '', JSON.stringify({ id, op, args }));
});
const exit = () => process.stdout.write('Q\t\t\n', () => process.exit(0));

const electron = createElectron({ root, post, native, exit });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

// Dossier de données distinct : la version Electron peut tourner en même temps sans rien partager.
if (!process.env.ROBOTCONSOLE_USERDATA) process.env.ROBOTCONSOLE_USERDATA = path.join(electron.app.getPath('appData'), 'RobotConsole-Tauri');
process.env.ROBOTCONSOLE_NO_SPLASH = '1';

process.on('uncaughtException', (error) => console.error('[host]', error));
process.on('unhandledRejection', (error) => console.error('[host]', error));
require(path.join(root, 'main.js'));

const { ipcMain, app } = electron;
const { handlers, windows } = electron.internal;
const sender = () => windows[0]?.webContents;
let connected = false;

async function receive(message) {
  if (message.type === 'native') {
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    return message.ok ? call.resolve(message.value) : call.reject(new Error(message.error));
  }
  if (message.type === 'connected') {
    // Après un rechargement de la page, ses anciens abonnements n'existent plus.
    if (connected) sender()?.emit('did-start-navigation', {}, '', false, true);
    connected = true;
    return;
  }
  if (message.type === 'quit') return app.quit();
  const event = { sender: sender() };
  if (message.type === 'invoke') {
    try {
      const handler = handlers.get(message.channel);
      if (!handler) throw new Error(`No handler registered for '${message.channel}'`);
      post({ type: 'reply', id: message.id, ok: true, value: await handler(event, ...message.args) });
    } catch (error) { post({ type: 'reply', id: message.id, ok: false, error: String(error) }); }
  } else if (message.type === 'send') {
    ipcMain.emit(message.channel, event, ...message.args);
  } else if (message.type === 'sync') {
    let answered = false;
    const answer = (value) => { if (!answered) { answered = true; write('S', message.id, encode(value)); } };
    Object.defineProperty(event, 'returnValue', { set: answer });
    if (!ipcMain.emit(message.channel, event, ...message.args)) answer(false);
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => { receive(decode(line)).catch((error) => console.error('[host]', error)); });
// Rust a disparu : on enregistre et on s'arrête.
input.on('close', () => app.quit());
