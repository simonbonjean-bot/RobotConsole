// Exécute main.js sans Electron et traite les messages des interfaces. Partagé par la version Tauri
// (host.js, une fenêtre) et par le démon serveur (server/daemon.js, une fenêtre par workspace).
const path = require('node:path');
const Module = require('node:module');
const { encode } = require('../web/codec');
const createElectron = require('./electron-shim');

const root = path.join(__dirname, '..', '..');

// post(windowId, message) et answer(windowId, id, texte) envoient vers l'interface d'une fenêtre.
// « splash » : affiche l'écran de démarrage ; « remoteShell » : sait ouvrir un workspace distant.
module.exports = function createCore({ post, answer, native, exit, unload, onWindowOpen, onWindowClose, remoteShell, splash }) {
  const electron = createElectron({ root, post, native, exit, unload, onWindowOpen, onWindowClose, remoteShell });
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

  if (!splash) process.env.ROBOTCONSOLE_NO_SPLASH = '1';
  process.on('uncaughtException', (error) => console.error('[host]', error));
  process.on('unhandledRejection', (error) => console.error('[host]', error));
  require(path.join(root, 'main.js'));

  const { ipcMain } = electron;
  const { handlers, windows } = electron.internal;
  const contents = (id) => windows.find((window) => window.webContents.id === id)?.webContents;
  const connected = new Set();

  // L'interface d'une fenêtre a disparu : ses abonnements (terminaux, surveillances) n'existent plus.
  const reset = (id) => contents(id)?.emit('did-start-navigation', {}, '', false, true);

  async function receive(windowId, message) {
    const sender = contents(windowId);
    if (!sender) return;
    if (message.type === 'connected') {
      if (connected.has(windowId)) reset(windowId);
      connected.add(windowId);
      return;
    }
    const event = { sender };
    if (message.type === 'invoke') {
      try {
        const handler = handlers.get(message.channel);
        if (!handler) throw new Error(`No handler registered for '${message.channel}'`);
        post(windowId, { type: 'reply', id: message.id, ok: true, value: await handler(event, ...message.args) });
      } catch (error) { post(windowId, { type: 'reply', id: message.id, ok: false, error: String(error) }); }
    } else if (message.type === 'send') {
      ipcMain.emit(message.channel, event, ...message.args);
    } else if (message.type === 'sync') {
      let answered = false;
      const reply = (value) => { if (!answered) { answered = true; answer(windowId, message.id, encode(value)); } };
      Object.defineProperty(event, 'returnValue', { set: reply });
      if (!ipcMain.emit(message.channel, event, ...message.args)) reply(false);
    }
  }

  return { root, electron, receive, reset };
};
