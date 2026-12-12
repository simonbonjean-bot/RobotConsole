// RobotConsole — worker de reconnaissance vocale (Whisper local via Transformers.js).
// Tourne dans un processus séparé (utilityProcess ou child_process) pour ne jamais bloquer la fenêtre.
// Protocole : { type: 'init', cacheDir } puis { type: 'transcribe', id, model, language, audio: ArrayBuffer(Float32 16 kHz) }.
const port = process.parentPort || { on: (e, cb) => process.on('message', (m) => cb({ data: m })), postMessage: (m) => process.send(m) };

const MODELS = { tiny: 'Xenova/whisper-tiny', base: 'Xenova/whisper-base', small: 'Xenova/whisper-small' };
const LANGUAGES = { fr: 'french', en: 'english', es: 'spanish', de: 'german', it: 'italian', pt: 'portuguese', nl: 'dutch' };
let cacheDir = null;
let lib = null;
const pipelines = new Map();

async function load(model, id) {
  if (!MODELS[model]) throw new Error(`Modèle inconnu : ${model}`);
  if (!pipelines.has(model)) {
    pipelines.set(model, (async () => {
      lib = lib || await import('@huggingface/transformers');
      if (cacheDir) lib.env.cacheDir = cacheDir;
      lib.env.allowLocalModels = false;
      const files = new Map();
      return lib.pipeline('automatic-speech-recognition', MODELS[model], {
        dtype: 'q8',
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) {
            files.set(p.file, { loaded: p.loaded, total: p.total });
            let loaded = 0, total = 0;
            for (const f of files.values()) { loaded += f.loaded; total += f.total; }
            port.postMessage({ type: 'progress', id, loaded, total });
          }
        },
      });
    })().catch((error) => { pipelines.delete(model); throw error; }));
  }
  return pipelines.get(model);
}

async function transcribe({ id, model, language, audio }) {
  const pipe = await load(model, id);
  const options = { task: 'transcribe', chunk_length_s: 30, stride_length_s: 5, return_timestamps: false };
  if (LANGUAGES[language]) options.language = LANGUAGES[language];
  const result = await pipe(new Float32Array(audio), options);
  return String(result.text || '').trim();
}

// --- Streaming temps réel (sherpa-onnx, Kroko zipformer) -------------------------------------------
const STREAM_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';
const STREAM_LANGS = new Set(['fr', 'en', 'de', 'es']);
const recognizers = new Map();
const sessions = new Map();

async function ensureStreamModel(language, id) {
  const fs = require('fs'), path = require('path'), { execFile } = require('child_process');
  const name = `sherpa-onnx-streaming-zipformer-${language}-kroko-2025-08-06`;
  const dir = path.join(cacheDir || __dirname, 'sherpa', name);
  if (fs.existsSync(path.join(dir, 'tokens.txt')) && fs.existsSync(path.join(dir, 'encoder.onnx'))) return dir;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const archive = path.join(path.dirname(dir), `${name}.tar.bz2.part`);
  const res = await fetch(`${STREAM_BASE}${name}.tar.bz2`);
  if (!res.ok || !res.body) throw new Error(`Téléchargement du modèle vocal impossible (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  let loaded = 0;
  const out = fs.createWriteStream(archive);
  for await (const chunk of res.body) {
    loaded += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    if (total) port.postMessage({ type: 'progress', id, loaded, total });
  }
  await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  await new Promise((resolve, reject) => execFile('tar', ['xjf', archive, '-C', path.dirname(dir)], { windowsHide: true }, (e) => (e ? reject(new Error('Extraction du modèle vocal impossible : ' + e.message)) : resolve())));
  fs.rmSync(archive, { force: true });
  return dir;
}

async function recognizerFor(language, id) {
  if (!recognizers.has(language)) {
    recognizers.set(language, (async () => {
      const dir = await ensureStreamModel(language, id);
      const sherpa = require('sherpa-onnx-node');
      const r = new sherpa.OnlineRecognizer({
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: { transducer: { encoder: `${dir}/encoder.onnx`, decoder: `${dir}/decoder.onnx`, joiner: `${dir}/joiner.onnx` }, tokens: `${dir}/tokens.txt`, numThreads: 2, provider: 'cpu', debug: 0 },
        decodingMethod: 'greedy_search', enableEndpoint: true,
        rule1MinTrailingSilence: 2.4, rule2MinTrailingSilence: 1.0, rule3MinUtteranceLength: 30,
      });
      return { sherpa, r };
    })().catch((error) => { recognizers.delete(language); throw error; }));
  }
  return recognizers.get(language);
}

function toFloat32(raw) {
  if (raw instanceof ArrayBuffer) return new Float32Array(raw);
  const b = Buffer.from(raw.data || raw);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

function pump(sess) {
  const { r, stream } = sess;
  while (r.isReady(stream)) r.decode(stream);
  const text = String(r.getResult(stream).text || '').trim();
  if (r.isEndpoint(stream)) {
    if (text) sess.done = (sess.done + ' ' + text).trim();
    r.reset(stream);
    return sess.done;
  }
  return (sess.done + ' ' + text).trim();
}

async function handleStream(message) {
  if (message.type === 'sWarm') {
    try { await recognizerFor(message.language, message.id); port.postMessage({ type: 'ready', id: message.id }); }
    catch (error) { port.postMessage({ type: 'error', id: message.id, error: error.message }); }
  } else if (message.type === 'sOpen') {
    try {
      const { r } = await recognizerFor(message.language, message.id);
      sessions.set(message.sid, { r, stream: r.createStream(), done: '', last: '' });
      port.postMessage({ type: 'result', id: message.id, text: 'ok' });
    } catch (error) { port.postMessage({ type: 'error', id: message.id, error: error.message }); }
  } else if (message.type === 'sChunk') {
    const sess = sessions.get(message.sid);
    if (!sess) return;
    sess.stream.acceptWaveform({ sampleRate: 16000, samples: toFloat32(message.audio) });
    const text = pump(sess);
    if (text !== sess.last) { sess.last = text; port.postMessage({ type: 'partial', sid: message.sid, text }); }
  } else if (message.type === 'sClose') {
    const sess = sessions.get(message.sid);
    sessions.delete(message.sid);
    if (!sess) { port.postMessage({ type: 'result', id: message.id, text: '' }); return; }
    try {
      sess.stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(16000 * 0.6) });
      sess.stream.inputFinished();
      const text = pump(sess);
      const tail = String(sess.r.getResult(sess.stream).text || '').trim();
      port.postMessage({ type: 'result', id: message.id, text: (tail && !text.endsWith(tail) ? `${text} ${tail}` : text).trim() });
    } catch (error) { port.postMessage({ type: 'error', id: message.id, error: error.message }); }
  }
}

let queue = Promise.resolve();
port.on('message', (event) => { queue = queue.then(() => handle(event.data)).catch(() => {}); });

async function handle(message) {
  if (message.type === 'sWarm' || message.type === 'sOpen' || message.type === 'sChunk' || message.type === 'sClose') return handleStream(message);
  if (message.type === 'init') { cacheDir = message.cacheDir; return; }
  if (message.type === 'preload') {
    try { await load(message.model, message.id); port.postMessage({ type: 'ready', id: message.id }); }
    catch (error) { port.postMessage({ type: 'error', id: message.id, error: error.message }); }
    return;
  }
  if (message.type === 'transcribe') {
    try {
      const raw = message.audio;
      const audio = raw instanceof ArrayBuffer ? raw : (() => { const b = Buffer.from(typeof raw === 'string' ? raw : raw.data || raw, typeof raw === 'string' ? 'base64' : undefined); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); })();
      port.postMessage({ type: 'result', id: message.id, text: await transcribe({ ...message, audio }) });
    } catch (error) {
      port.postMessage({ type: 'error', id: message.id, error: error.message });
    }
  }
}
