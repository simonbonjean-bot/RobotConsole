// Canaux de la dictée, partagés par main.js et par l'aide vocale locale d'un workspace distant
// (tauri/host/voice.js) : le micro et les modèles restent sur le PC.
const { Stt } = require('./stt');

const STT_MODELS = ['tiny', 'base', 'small'];
const STT_LANGS = ['auto', 'fr', 'en', 'es', 'de', 'it', 'pt', 'nl'];

function registerStt(ipcMain, stt) {
  const progress = (e) => (loaded, total) => { if (!e.sender.isDestroyed()) e.sender.send('stt:progress', loaded, total); };
  const model = (value) => (STT_MODELS.includes(value) ? value : 'base');
  const language = (value) => (STT_LANGS.includes(value) ? value : 'fr');
  ipcMain.handle('stt:transcribe', (e, audio, options = {}) => stt.transcribe(audio, { model: model(options.model), language: language(options.language) }, progress(e)));
  ipcMain.handle('stt:stream-supports', (_e, value) => Stt.streamSupports(value));
  ipcMain.handle('stt:stream-open', (e, value) => stt.streamOpen(language(value),
    (text) => { if (!e.sender.isDestroyed()) e.sender.send('stt:partial', text); }, progress(e)));
  ipcMain.on('stt:stream-chunk', (_e, sid, audio) => stt.streamChunk(sid, audio));
  ipcMain.handle('stt:stream-close', (_e, sid) => stt.streamClose(sid));
  ipcMain.handle('stt:preload', (e, value) => stt.preload(model(value), progress(e)));
}

module.exports = { registerStt, STT_MODELS, STT_LANGS };
