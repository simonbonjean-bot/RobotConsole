const test = require('node:test');
const assert = require('node:assert/strict');
const RemoteVoice = require('../main/remote-voice');

const chunk = (amp, n = 8000) => {
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 10) * amp * 32767), i * 2);
  return b.toString('base64');
};
function setup(config = {}) {
  const ws = {}, sent = [], calls = [];
  const deps = {
    transcribe: async (audio, options) => { calls.push({ bytes: audio.byteLength, options }); return calls.length === 1 && deps.partialFirst ? 'lance les' : 'lance les tests, envoie'; },
    config: () => config, send: (_w, m) => sent.push(m),
  };
  return { ws, sent, calls, deps };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('dictée : aperçu puis résultat final avec mot de validation', async () => {
  const { ws, sent, calls, deps } = setup({ model: 'tiny', language: 'en' });
  deps.partialFirst = true;
  RemoteVoice.handle(ws, { t: 'sttStart' }, deps);
  for (let i = 0; i < 3; i++) RemoteVoice.handle(ws, { t: 'sttChunk', data: chunk(0.4) }, deps);
  await wait(1500);
  assert.ok(sent.some((m) => m.t === 'sttPartial' && m.text === 'lance les'));
  RemoteVoice.handle(ws, { t: 'sttStop' }, deps);
  await wait(50);
  const final = sent.find((m) => m.t === 'sttFinal');
  assert.deepEqual({ text: final.text, submit: final.submit }, { text: 'lance les tests', submit: true });
  assert.deepEqual(calls[0].options, { model: 'tiny', language: 'en' });
  assert.equal(ws.voice, null);
});

test('silence : rien n’est transcrit', async () => {
  const { ws, sent, calls, deps } = setup();
  RemoteVoice.handle(ws, { t: 'sttStart' }, deps);
  RemoteVoice.handle(ws, { t: 'sttChunk', data: chunk(0.001) }, deps);
  RemoteVoice.handle(ws, { t: 'sttStop' }, deps);
  await wait(30);
  assert.deepEqual(sent.find((m) => m.t === 'sttFinal'), { t: 'sttFinal', empty: true });
  assert.equal(calls.length, 0);
});

test('« envoie » ignoré si désactivé, messages hors session et trop gros ignorés', async () => {
  const { ws, sent, deps } = setup({ sayEnter: false });
  assert.equal(RemoteVoice.handle(ws, { t: 'sttChunk', data: chunk(0.4) }, deps), true);
  RemoteVoice.handle(ws, { t: 'sttStart' }, deps);
  RemoteVoice.handle(ws, { t: 'sttChunk', data: 'A'.repeat(200 * 1024) }, deps);
  assert.equal(ws.voice.samples, 0);
  RemoteVoice.handle(ws, { t: 'sttChunk', data: chunk(0.4) }, deps);
  RemoteVoice.handle(ws, { t: 'sttStop' }, deps);
  await wait(30);
  assert.deepEqual(sent.find((m) => m.t === 'sttFinal'), { t: 'sttFinal', text: 'lance les tests, envoie', submit: false });
  assert.equal(RemoteVoice.handle(ws, { t: 'autre' }, deps), false);
});
