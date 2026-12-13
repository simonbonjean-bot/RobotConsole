// Vérifie le démon serveur de bout en bout, sur un profil temporaire : un faux téléphone pilote un terminal
// sans aucun PC, un faux PC prend la main puis disparaît brutalement, et la commande tourne toujours.
// Usage : node server/verify.js   (il faut un navigateur Chromium sur la machine)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, execFile } = require('node:child_process');
const WebSocket = require('ws');
const { encode, decode } = require('../tauri/web/codec');

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rc-server-')));
const profile = path.join(temp, 'profile'), work = path.join(temp, 'work');
const env = { ...process.env, ROBOTCONSOLE_USERDATA: profile };
const cli = path.join(__dirname, 'cli.js');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, timeout = 40000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    const value = await Promise.resolve().then(check).catch((error) => { last = error; return null; });
    if (value) return value;
    await delay(200);
  }
  throw new Error(`Délai dépassé : ${label}${last ? ` (${last.message})` : ''}`);
}

const run = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [cli, ...args], { env }, (error, stdout, stderr) =>
  (error ? reject(new Error(stderr || error.message)) : resolve(stdout))));
const shownBy = async (who) => (await run('list')).trim().endsWith(who);
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function phone(port, token) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?k=${token}`);
  const state = { robots: [], output: '', socket };
  socket.on('message', (raw) => {
    const message = JSON.parse(raw);
    if (message.t === 'robots') state.robots = message.robots;
    if (message.t === 'attached') state.output += message.data || '';
    if (message.t === 'data') state.output += message.data;
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  state.send = (message) => socket.send(JSON.stringify(message));
  return state;
}

// Le PC : même protocole que le backend local de la version Tauri, à travers « attach ».
function desktop() {
  const child = spawn(process.execPath, [cli, 'attach', work], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = new Map();
  let hello, next = 0;
  const greeted = new Promise((resolve) => { hello = resolve; });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const [kind, , body] = line.split('\t');
    if (kind === 'H') return hello(JSON.parse(body));
    if (kind !== 'M') return;
    const message = decode(body);
    if (message.type === 'reply') replies.get(message.id)?.(message);
  });
  const send = (message) => child.stdin.write(encode(message) + '\n');
  const invoke = (channel, ...args) => new Promise((resolve, reject) => {
    const id = ++next;
    replies.set(id, (reply) => (reply.ok ? resolve(reply.value) : reject(new Error(reply.error))));
    send({ type: 'invoke', id, channel, args });
  });
  return { child, greeted, send, invoke };
}

(async () => {
  fs.mkdirSync(profile);
  fs.mkdirSync(work);
  const port = await freePort(), token = 'verification'.repeat(4);
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'fr', robotVoice: false, robotSounds: false, remote: { enabled: true, port, token } }));

  const log = path.join(temp, 'daemon.log'), out = fs.openSync(log, 'w');
  const daemon = spawn(process.execPath, [cli, 'start'], { env, stdio: ['ignore', out, out] });
  let ok = false;
  try {
    await until(() => run('add', work), 'démarrage du démon');
    await until(() => shownBy('serveur'), 'page sans écran');
    console.log('✓ workspace ouvert sur le serveur');

    const mobile = await phone(port, token);
    const tab = await until(() => mobile.robots[0]?.tabs.find((t) => t.kind === 'terminal' && t.sessionId), 'robot publié au téléphone');
    assert.equal(mobile.robots[0].mode, 'control');
    mobile.send({ t: 'attach', id: tab.sessionId });
    await until(() => mobile.output, 'invite du terminal');
    await delay(1500);
    // Le shell du terminal peut avoir un autre PATH que ce script : on désigne node par son chemin.
    const node = process.platform === 'win32' ? 'node' : `'${process.execPath}'`;
    mobile.send({ t: 'input', id: tab.sessionId, data: `${node} -e "let i=0;setInterval(()=>console.log('RCTICK '+i++),300)"\r` });
    const ticks = () => Math.max(-1, ...[...mobile.output.matchAll(/RCTICK (\d+)/g)].map((m) => Number(m[1])));
    await until(() => ticks() >= 2, 'commande lancée depuis le téléphone');
    console.log('✓ le téléphone pilote le terminal sans PC');

    const pc = desktop();
    const greeting = await pc.greeted;
    assert.equal(greeting.protocol, 1);
    assert.equal(greeting.platform, process.platform);
    await until(() => shownBy('pc'), 'passation au PC');
    pc.send({ type: 'connected' });
    assert.equal((await pc.invoke('win:context')).ws.root, work);
    const saved = await pc.invoke('state:load');
    assert.equal(saved.spaces[0].tabs[0].sessionId, tab.sessionId, 'le PC retrouve le même terminal');
    const attached = await pc.invoke('pty:attach', { id: tab.sessionId, cols: 100, rows: 30 });
    assert.match(attached.data, /RCTICK/, 'la sortie est rejouée au PC');
    assert.equal(attached.alive, true);
    console.log('✓ le PC prend la main et retrouve la session');

    const before = ticks();
    pc.child.kill('SIGKILL');
    await until(() => shownBy('serveur'), 'reprise par le serveur');
    await until(() => ticks() > before + 5, 'commande toujours en cours');
    await until(() => mobile.robots[0]?.tabs.some((t) => t.sessionId === tab.sessionId), 'robot toujours publié');
    mobile.send({ t: 'input', id: tab.sessionId, data: '\x03' });
    console.log('✓ PC coupé : la commande continue et le téléphone la suit');

    // PC en veille : la connexion reste ouverte mais plus rien ne répond (ce faux PC ignore les « P »).
    const asleep = desktop();
    await asleep.greeted;
    await until(() => shownBy('pc'), 'passation au second PC');
    await until(() => shownBy('serveur'), 'reprise après un PC muet', 60000);
    asleep.child.kill();
    console.log('✓ PC muet : le serveur reprend la main');

    mobile.socket.close();
    await run('stop');
    await until(() => daemon.exitCode !== null, 'arrêt du démon', 20000);
    const errors = fs.readFileSync(log, 'utf8').split('\n').filter((line) => /^\[(page|server|host|headless)\]/.test(line) && !line.startsWith('[server] prêt'));
    assert.deepEqual(errors, [], 'aucune erreur dans le journal');
    console.log('✓ arrêt propre');
    ok = true;
  } finally {
    if (daemon.exitCode === null) { await run('stop').catch(() => {}); await delay(2000); daemon.kill(); }
    // Le service des terminaux survit volontairement au démon : on l'arrête avec ce profil jetable.
    const PtyClient = require('../main/ptyclient');
    const host = new PtyClient(profile);
    await host._tryConnect().then((socket) => { socket.write(JSON.stringify({ t: 'shutdown' }) + '\n'); socket.end(); }).catch(() => {});
    if (!ok) console.error(fs.readFileSync(log, 'utf8'));
    else {
      // Windows libère les fichiers des terminaux arrêtés avec un temps de retard.
      await delay(1500);
      try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
      catch (error) { console.warn(`(dossier temporaire conservé : ${temp} — ${error.code})`); }
    }
  }
})().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
