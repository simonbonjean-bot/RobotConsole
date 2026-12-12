// RobotConsole — dictée depuis le téléphone : le micro est capté sur l'appareil (PCM 16 kHz, Int16 en base64),
// la transcription Whisper tourne sur le PC (aperçu en direct + résultat final).
const VoiceText = require('../shared/voice');

const RATE = 16000;
const MAX_SAMPLES = RATE * 110;
const MAX_CHUNK = 96 * 1024; // octets base64 par message

function dispose(ws) {
  if (ws.voice) { clearInterval(ws.voice.timer); ws.voice = null; }
}

function snapshot(v) {
  const pcm = new Float32Array(v.samples);
  let o = 0;
  for (const c of v.chunks) { pcm.set(c, o); o += c.length; }
  return pcm.buffer;
}

// Retourne true si le message a été traité
function handle(ws, m, { transcribe, config, send }) {
  const options = () => {
    const c = config() || {};
    return { model: c.model || 'base', language: c.language || 'fr' };
  };
  switch (m.t) {
    case 'sttStart': {
      dispose(ws);
      const v = ws.voice = { chunks: [], samples: 0, heard: false, busy: false, last: 0, timer: null };
      v.timer = setInterval(async () => {
        if (ws.voice !== v || v.busy || !v.heard || v.samples < RATE * 0.8 || v.samples === v.last) return;
        v.busy = true; v.last = v.samples;
        try {
          const text = VoiceText.clean(await transcribe(snapshot(v), options(), (loaded, total) => send(ws, { t: 'sttProgress', loaded, total })));
          if (ws.voice === v && !VoiceText.isGhost(text)) send(ws, { t: 'sttPartial', text });
        } catch {} finally { v.busy = false; }
      }, 1300);
      send(ws, { t: 'sttReady' });
      return true;
    }
    case 'sttChunk': {
      const v = ws.voice;
      if (!v || typeof m.data !== 'string' || m.data.length > MAX_CHUNK || v.samples > MAX_SAMPLES) return true;
      const raw = Buffer.from(m.data, 'base64');
      const n = raw.length >> 1;
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) f[i] = raw.readInt16LE(i * 2) / 32768;
      v.chunks.push(f); v.samples += n;
      if (VoiceText.rms(f) > 0.02) v.heard = true;
      return true;
    }
    case 'sttCancel': dispose(ws); return true;
    case 'sttStop': {
      const v = ws.voice;
      if (!v) return true;
      clearInterval(v.timer);
      ws.voice = null;
      (async () => {
        if (!v.heard || v.samples < RATE * 0.4) return send(ws, { t: 'sttFinal', empty: true });
        try {
          const text = VoiceText.clean(await transcribe(snapshot(v), options(), (loaded, total) => send(ws, { t: 'sttProgress', loaded, total })));
          if (VoiceText.isGhost(text)) return send(ws, { t: 'sttFinal', empty: true });
          const parsed = VoiceText.parse(text, { allowSubmit: (config() || {}).sayEnter !== false });
          send(ws, parsed.text ? { t: 'sttFinal', text: parsed.text, submit: parsed.submit } : { t: 'sttFinal', empty: true });
        } catch (error) { send(ws, { t: 'sttFinal', error: String(error.message || error) }); }
      })();
      return true;
    }
  }
  return false;
}

module.exports = { handle, dispose };
