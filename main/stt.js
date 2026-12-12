// RobotConsole — reconnaissance vocale locale (Whisper) : le modèle tourne dans un processus séparé.
const fs = require('fs');
const path = require('path');
const { utilityProcess } = require('electron');

class Stt {
  constructor({ userData }) {
    this.cacheDir = path.join(userData, 'stt-models');
    this.child = null;
    this.seq = 0;
    this.pending = new Map();
    this.partials = new Map();
    this.sid = 0;
  }

  // Dictée en streaming : renvoie un identifiant de session ; onPartial reçoit le texte courant.
  async streamOpen(language, onPartial, onProgress) {
    const sid = ++this.sid;
    await this.request({ type: 'sOpen', sid, language }, onProgress);
    this.partials.set(sid, onPartial);
    return sid;
  }
  streamChunk(sid, audio) { if (this.partials.has(sid)) this.ensure().postMessage({ type: 'sChunk', sid, audio }); }
  async streamClose(sid) {
    try { return await this.request({ type: 'sClose', sid }); } finally { this.partials.delete(sid); }
  }
  // Précharge le moteur temps réel (plusieurs secondes) s'il est déjà téléchargé ; jamais de téléchargement ici.
  warm(language) {
    const tokens = path.join(this.cacheDir, 'sherpa', `sherpa-onnx-streaming-zipformer-${language}-kroko-2025-08-06`, 'tokens.txt');
    if (Stt.streamSupports(language) && fs.existsSync(tokens)) this.request({ type: 'sWarm', language }).catch(() => {});
  }
  static streamSupports(language) { return ['fr', 'en', 'de', 'es'].includes(language); }

  ensure() {
    if (this.child) return this.child;
    const child = utilityProcess.fork(path.join(__dirname, 'stt-worker.js'), [], { serviceName: 'RobotConsole STT' });
    child.on('message', (m) => {
      if (m.type === 'partial') { this.partials.get(m.sid)?.(m.text); return; }
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.onProgress?.(m.loaded, m.total); return; }
      this.pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.error)); else p.resolve(m.text ?? true);
    });
    child.on('exit', () => {
      if (this.child === child) this.child = null;
      for (const p of this.pending.values()) p.reject(new Error('Le moteur vocal s’est arrêté.'));
      this.pending.clear();
    });
    child.postMessage({ type: 'init', cacheDir: this.cacheDir });
    this.child = child;
    return child;
  }

  request(message, onProgress) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.ensure().postMessage({ ...message, id });
    });
  }

  transcribe(audio, { model = 'base', language = 'fr' } = {}, onProgress) {
    if (!(audio instanceof ArrayBuffer) && !ArrayBuffer.isView(audio)) throw new Error('Audio invalide.');
    const buffer = ArrayBuffer.isView(audio) ? audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) : audio;
    if (buffer.byteLength < 3200 || buffer.byteLength > 16000 * 4 * 120 || buffer.byteLength % 4) throw new Error('Enregistrement vide ou trop long (2 minutes maximum).');
    return this.request({ type: 'transcribe', model, language, audio: buffer }, onProgress);
  }

  preload(model, onProgress) { return this.request({ type: 'preload', model }, onProgress); }
  stop() { this.child?.kill(); this.child = null; }
}

module.exports = { Stt };
