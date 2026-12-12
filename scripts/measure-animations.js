// Mesure le coût CPU des animations sur une instance temporaire et isolée de RobotConsole.
// Accélération matérielle active, terminaux simulés (aucun shell ni ptyhost n'est lancé).
// Usage : node scripts/measure-animations.js [--spaces=4] [--rounds=3] [--seconds=8]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const options = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--(spaces|rounds|seconds)=(\d+)$/.exec(arg);
  return match ? [match[1], Number(match[2])] : [];
}).filter((entry) => entry.length));
const SPACES = options.spaces || 4, ROUNDS = options.rounds || 3, SECONDS = options.seconds || 8;

if (!process.versions.electron) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'robotconsole-anim-'));
  const env = { ...process.env, ROBOTCONSOLE_USERDATA: temp, ROBOTCONSOLE_NO_SPLASH: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  let status = 1;
  try {
    const result = require('node:child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { env, stdio: 'inherit', timeout: 600000 });
    if (result.error) throw result.error;
    status = result.status ?? 1;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  process.exit(status);
}

const { app, BrowserWindow } = require('electron');
const root = path.join(__dirname, '..');
const profile = process.env.ROBOTCONSOLE_USERDATA;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const home = path.join(profile, 'home'), cwd = path.join(profile, 'work');
fs.mkdirSync(home);
fs.mkdirSync(cwd);
os.homedir = () => home;
app.setPath('sessionData', path.join(profile, 'chromium'));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
fs.writeFileSync(path.join(profile, 'state.json'), JSON.stringify({
  version: 2, active: 0,
  spaces: Array.from({ length: SPACES }, (_, n) => ({
    name: `Space ${n}`, seed: `anim-${n}`, rid: `anim000${n}`, activeTab: 0, voice: false, sound: false,
    tabs: [{ kind: 'terminal', cwd }],
  })),
}));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
  showSplash: false, language: 'fr', robotVoice: false, robotSounds: false,
}));

const PtyClient = require(path.join(root, 'main', 'ptyclient'));
let ptyClient;
PtyClient.prototype.send = async function () { ptyClient = this; };
PtyClient.prototype.sessions = async () => [];
PtyClient.prototype.attach = async () => ({ found: true, data: '', cols: 80, rows: 24, alive: true });
require(path.join(root, 'main', 'subscriptions')).Subscriptions.prototype.read = async () => [];
require(path.join(root, 'main.js'));

// avant : tous les robots animés en permanence (la classe awake sur body lève le repos).
// apres : comportement de l'application. coupees : réglage « animations des robots » désactivé.
const VARIANTS = { avant: 'awake', apres: null, coupees: 'no-robot-anim' };
// Nombre de terminaux qui réécrivent un indicateur de CLI dix fois par seconde.
const LOADS = { repos: 0, unRobotActif: 1, tousActifs: SPACES };

async function cpu() {
  const read = () => new Map(app.getAppMetrics().map((m) => [m.pid, { type: m.type, seconds: m.cpu.cumulativeCPUUsage }]));
  const before = read(), start = process.hrtime.bigint();
  await delay(SECONDS * 1000);
  const after = read(), elapsed = Number(process.hrtime.bigint() - start) / 1e9;
  const out = { total: 0, Browser: 0, GPU: 0, Tab: 0 };
  for (const [pid, m] of after) {
    if (!before.has(pid)) continue;
    const percent = (m.seconds - before.get(pid).seconds) / elapsed * 100;
    out.total += percent;
    if (m.type in out) out[m.type] += percent;
  }
  return out;
}

const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const watchdog = setTimeout(() => { console.error('Mesure interrompue : délai dépassé'); app.exit(1); }, 590000);
watchdog.unref();

app.whenReady().then(async () => {
  let status = 0;
  try {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    const js = (code) => win.webContents.executeJavaScript(code);
    const deadline = Date.now() + 60000;
    while (!(await js(`!!window.CAI && CAI.spaces.length === ${SPACES} && CAI.spaces.every((s) => s.activeTab?.ptyId)
      && (!document.getElementById('boot') || document.getElementById('boot').classList.contains('done'))`).catch(() => false))) {
      if (Date.now() > deadline) throw new Error('Interface non prête');
      await delay(100);
    }
    win.maximize();
    win.show();
    await delay(8000);
    const ids = await js('CAI.spaces.map((s) => s.activeTab.ptyId)');
    const results = {};
    for (let round = 0; round < ROUNDS; round++) {
      // Ordre alterné pour limiter le biais d'échauffement.
      const names = Object.keys(VARIANTS);
      if (round % 2) names.reverse();
      for (const [load, busy] of Object.entries(LOADS)) {
        for (const name of names) {
          const toggle = (on) => VARIANTS[name] && js(`document.body.classList.toggle('${VARIANTS[name]}', ${on}); void 0;`);
          await toggle(true);
          await js('CAI.spaces.forEach((s) => s.clearSpeech?.()); void 0;');
          let tick = 0;
          const timer = busy && setInterval(() => {
            for (const id of ids.slice(0, busy)) { ptyClient.onData(id, `\r${'|/-\\'[tick % 4]} travail en cours ${tick}`); ptyClient.onFlush?.(id); }
            tick++;
          }, 100);
          try {
            await delay(4000); // laisse les robots précédents retourner au repos
            const animations = await js("document.getAnimations().filter((a) => a.playState === 'running').length");
            (results[`${load} / ${name}`] ||= []).push({ ...(await cpu()), animations });
          } finally { clearInterval(timer); }
          await toggle(false);
        }
      }
      console.log(`Série ${round + 1}/${ROUNDS} terminée`);
    }
    const gpu = app.getGPUFeatureStatus();
    console.log(`\nElectron ${process.versions.electron}, ${SPACES} robots, ${ROUNDS} séries de ${SECONDS} s, GPU compositing : ${gpu.gpu_compositing}`);
    console.log('CPU médian en % d’un cœur logique');
    console.table(Object.fromEntries(Object.entries(results).map(([name, runs]) => [name, {
      total: Math.round(median(runs.map((r) => r.total))),
      gpu: Math.round(median(runs.map((r) => r.GPU))),
      renderer: Math.round(median(runs.map((r) => r.Tab))),
      main: Math.round(median(runs.map((r) => r.Browser))),
      etendueTotal: `${Math.round(Math.min(...runs.map((r) => r.total)))}-${Math.round(Math.max(...runs.map((r) => r.total)))}`,
      animations: median(runs.map((r) => r.animations)),
    }])));
  } catch (error) {
    console.error(error);
    status = 1;
  } finally {
    clearTimeout(watchdog);
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    app.exit(status);
  }
});
