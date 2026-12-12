// Aide vocale d'un workspace distant : le micro, les modèles et les haut-parleurs sont sur le PC,
// alors que main.js tourne sur le serveur. Même protocole que host.js, pour les seuls canaux vocaux.
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const readline = require('node:readline');
const { encode, decode } = require('../web/codec');
const createElectron = require('./electron-shim');

const root = path.join(__dirname, '..', '..');
const write = (message) => process.stdout.write(`M\t\t${encode(message)}\n`);
console.log = console.info = console.debug = (...args) => console.error(...args);

const electron = createElectron({ root, post: () => {}, native: async () => null, exit: () => process.exit(0) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

const { Stt } = require('../../main/stt');
const { SpeechVoice } = require('../../main/speech-voice');
const { registerStt, STT_LANGS } = require('../../main/voice-ipc');

const appData = process.platform === 'win32' ? process.env.APPDATA
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const stt = new Stt({ userData: process.env.ROBOTCONSOLE_USERDATA || path.join(appData, 'RobotConsole-Tauri') });
const speechVoice = new SpeechVoice();
const { ipcMain, internal: { handlers } } = electron;
registerStt(ipcMain, stt);
ipcMain.on('stt:config', (_e, config) => stt.warm(STT_LANGS.includes(config?.language) ? config.language : 'fr'));
ipcMain.handle('speech:voice', (_e, text, volume) => speechVoice.speak(text, volume));
ipcMain.handle('speech:voices', () => speechVoice.listVoices());

const sender = { send: (channel, ...args) => write({ type: 'event', channel, args }), isDestroyed: () => false };
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async (line) => {
  const message = decode(line);
  if (message.type === 'send') return ipcMain.emit(message.channel, { sender }, ...message.args);
  if (message.type !== 'invoke') return;
  try {
    const value = await handlers.get(message.channel)({ sender }, ...message.args);
    write({ type: 'reply', id: message.id, ok: true, value });
  } catch (error) { write({ type: 'reply', id: message.id, ok: false, error: String(error) }); }
});
input.on('close', () => { stt.stop(); speechVoice.stop(); process.exit(0); });
