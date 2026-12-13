// RobotConsole — processus principal Electron
// Fenêtres (une par workspace), service des terminaux, workspaces, tests, Docker, services.
const I18n = require('./main/i18n');
const { app, BrowserWindow, ipcMain, clipboard, shell, dialog, screen, Menu, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { StateStore } = require('./main/state-store');
const os = require('os');
const Platform = require('./main/platform');
Platform.initializeEnvironment();
const PtyClient = require('./main/ptyclient');
const TerminalFlow = require('./main/terminal-flow');
const fsGit = require('./main/fs-git');
const Workspace = require('./main/workspace');
const Services = require('./main/services');
const Tests = require('./main/tests');
const Docker = require('./main/docker');
const Prisma = require('./main/prisma');
const Graphify = require('./main/graphify');
const { Subscriptions } = require('./main/subscriptions');
const Remote = require('./main/remote');
const Relay = require('./main/relay');
const { Speech } = require('./main/speech');
const { SpeechVoice } = require('./main/speech-voice');
const { Stt } = require('./main/stt');
const { registerStt, STT_MODELS, STT_LANGS } = require('./main/voice-ipc');
const RobotSkill = require('./scripts/install-robot-skill');
const { RobotActions } = require('./main/robot-actions');
const { PromptStore } = require('./main/prompt-store');
const { PromptAssistant } = require('./main/prompt-assistant');
const PromptText = require('./shared/prompt');
const Shortcuts = require('./shared/shortcuts');
const { createFileSearch } = require('./main/file-search');

const APP_NAME = 'RobotConsole';
// Démon sur un serveur (server/daemon.js) : pas d'écran, et personne devant la machine.
const SERVER = !!process.env.ROBOTCONSOLE_SERVER;
const APP_ID = 'RobotConsole.App';
const ICON_ICO = path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

// ---------- Nom de l'application et dossier de données ----------
app.setName(APP_NAME);
const userData = process.env.ROBOTCONSOLE_USERDATA || path.join(app.getPath('appData'), APP_NAME);
app.setPath('userData', userData);
(function migrate() {
  // Reprend l'état et les réglages de l'ancienne version « Console AI »
  const old = path.join(app.getPath('appData'), 'console-ai');
  if (process.env.ROBOTCONSOLE_USERDATA || !fs.existsSync(old)) return;
  fs.mkdirSync(userData, { recursive: true });
  for (const f of ['state.json', 'settings.json']) {
    const dst = path.join(userData, f);
    if (!fs.existsSync(dst) && fs.existsSync(path.join(old, f))) fs.copyFileSync(path.join(old, f), dst);
  }
})();
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, v) => { try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2)); } catch {} };
const stateStore = new StateStore();
const dataFile = (n) => path.join(app.getPath('userData'), n);
let shortcutOverrides = readJson(dataFile('settings.json'), {})?.shortcuts || {};

// ---------- Shells disponibles ----------
function detectShells() {
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const list = [];
  if (process.platform !== 'win32') {
    return Platform.unixShells();
  }
  const pwsh = [path.join(pf, 'PowerShell', '7', 'pwsh.exe'), path.join(pf, 'PowerShell', '7-preview', 'pwsh.exe')].find(exists);
  if (pwsh) list.push({ id: 'pwsh', label: 'PowerShell 7', file: pwsh, args: ['-NoLogo'] });
  const ps = path.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (exists(ps)) list.push({ id: 'powershell', label: 'Windows PowerShell', file: ps, args: ['-NoLogo'] });
  const cmd = path.join(sys32, 'cmd.exe');
  if (exists(cmd)) list.push({ id: 'cmd', label: 'Invite de commandes', file: cmd, args: [] });
  const gitBash = [path.join(pf, 'Git', 'bin', 'bash.exe'), path.join(process.env['ProgramFiles(x86)'] || '', 'Git', 'bin', 'bash.exe')].find(exists);
  if (gitBash) list.push({ id: 'gitbash', label: 'Git Bash', file: gitBash, args: ['--login', '-i'] });
  const wsl = path.join(sys32, 'wsl.exe');
  if (exists(wsl)) list.push({ id: 'wsl', label: 'WSL', file: wsl, args: [] });
  return list;
}
const SHELLS = detectShells();

// ---------- Fenêtres ----------
// Une fenêtre « principale » par workspace (winId = 'main'), plus des fenêtres secondaires
// (espaces sortis de la fenêtre principale), chacune avec son propre fichier d'état.
const windows = new Map(); // webContents.id -> { win, ws, winId }
const spellchecks = new WeakMap();
let quitting = false;

function spellingStatus(session) {
  return { native: process.platform === 'darwin', languages: [...(spellchecks.get(session) || [])].map(([language, state]) => ({ language, state })) };
}

function configureSpelling(session) {
  if (spellchecks.has(session)) return;
  const languages = process.platform === 'darwin' ? [] : ['fr', 'en-US'].filter((language) => session.availableSpellCheckerLanguages.includes(language));
  const states = new Map(languages.map((language) => [language, 'loading']));
  spellchecks.set(session, states);
  const update = (language, state) => {
    if (!states.has(language)) return;
    states.set(language, state);
    if (state === 'failed') console.warn('[spellcheck] Dictionnaire indisponible : ' + language);
    for (const { win } of windows.values()) {
      if (!win.isDestroyed() && win.webContents.session === session) win.webContents.send('prompts:spellingChanged', spellingStatus(session));
    }
  };
  session.on('spellcheck-dictionary-download-begin', (_event, language) => update(language, 'loading'));
  session.on('spellcheck-dictionary-download-failure', (_event, language) => update(language, 'failed'));
  session.on('spellcheck-dictionary-initialized', (_event, language) => update(language, 'ready'));
  session.setSpellCheckerEnabled(true);
  if (process.platform !== 'darwin') session.setSpellCheckerLanguages(languages);
}

function windowsFile() { return dataFile('windows.json'); }
function rememberWindows() {
  const list = [...windows.values()].filter((entry) => !entry.omitFromSession && !entry.closed).map(({ win, ws, winId }) => ({ ws, winId, bounds: win.isDestroyed() ? undefined : win.getNormalBounds(), maximized: !win.isDestroyed() && win.isMaximized() }));
  writeJson(windowsFile(), list);
}
const sameWs = (a, b) => Platform.pathKey(a) === Platform.pathKey(b);
function statePath(ws, winId = 'main') {
  const name = winId === 'main' ? 'state.json' : `state-${winId}.json`;
  return ws ? Workspace.file(ws, name) : dataFile(name);
}

function recent() { return readJson(dataFile('recent.json'), []).filter((p) => exists(path.join(p, Workspace.DIR))); }
function addRecent(ws) {
  if (!ws) return;
  const list = [ws, ...recent().filter((p) => !sameWs(p, ws))].slice(0, 12);
  writeJson(dataFile('recent.json'), list);
}

// Workspaces distants : seule la coquille Tauri sait les ouvrir (elle fournit « remoteShell »).
const { remoteShell } = require('electron');
const SshRemote = require('./main/ssh-remote');
const remotes = SshRemote.createStore({
  read: () => readJson(dataFile('remotes.json'), []),
  write: (list) => writeJson(dataFile('remotes.json'), list),
});
const remoteList = () => (remoteShell ? remotes.list() : []);
async function openRemote(entry) {
  if (!remoteShell) throw new Error('Les workspaces distants demandent la version Tauri.');
  const target = SshRemote.checkTarget(entry?.target);
  await remoteShell.open(target, entry.folder);
  return remotes.save({ ...entry, target });
}

function findWindow(ws, winId = 'main') {
  for (const w of windows.values()) if (sameWs(w.ws, ws) && w.winId === winId) return w;
  return null;
}

function createWindow({ ws = null, winId = 'main', bounds, maximized, initialState } = {}) {
  const existing = findWindow(ws, winId);
  if (existing) { existing.win.show(); existing.win.focus(); return existing.win; }
  if (initialState) stateStore.write(statePath(ws, winId), initialState);
  if (ws) { Workspace.ensure(ws); addRecent(ws); }

  // Décale les nouvelles fenêtres pour qu'elles ne se superposent pas exactement
  if (!bounds && windows.size) {
    const last = [...windows.values()].pop().win.getBounds();
    bounds = { ...last, x: last.x + 32, y: last.y + 32 };
  }
  if (bounds && !screen.getAllDisplays().some((d) => bounds.x < d.bounds.x + d.bounds.width && bounds.x + 100 > d.bounds.x && bounds.y < d.bounds.y + d.bounds.height && bounds.y + 50 > d.bounds.y)) bounds = undefined;

  const win = new BrowserWindow({
    width: 1400, height: 900, ...(bounds || {}),
    minWidth: 760, minHeight: 480,
    backgroundColor: '#0e1117',
    title: ws ? `${Workspace.load(ws).name} — ${APP_NAME}` : APP_NAME,
    icon: ICON_ICO,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 18 } } : {
      titleBarOverlay: { color: '#0e1117', symbolColor: '#c9d1d9', height: 58 },
    }),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, webviewTag: true },
  });
  const entry = { win, ws, winId };
  windows.set(win.webContents.id, entry);
  if (maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  if (process.platform === 'win32') {
    win.setAppDetails({
      appId: APP_ID, appIconPath: ICON_ICO, appIconIndex: 0,
      relaunchCommand: `"${process.execPath}" "${__dirname}"`, relaunchDisplayName: APP_NAME,
    });
  }
  if (process.platform !== 'darwin') win.removeMenu();
  win.webContents.on('will-attach-webview', (event, prefs, params) => {
    if (params.src !== 'about:blank' && !/^https?:\/\//i.test(params.src)) { event.preventDefault(); return; }
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true });
  });
  win.webContents.on('did-attach-webview', (_event, guest) => {
    guest.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const action = Shortcuts.match({
        code: input.code, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt,
      }, shortcutOverrides, process.platform === 'darwin');
      if (!action) return;
      event.preventDefault();
      if (!input.isAutoRepeat && !win.isDestroyed()) {
        win.webContents.focus();
        win.webContents.send('shortcuts:run', action);
      }
    });
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    const guard = (event, url) => { if (url !== 'about:blank' && !/^https?:\/\//i.test(url)) event.preventDefault(); };
    guest.on('will-navigate', guard);
    guest.on('will-redirect', guard);
    guest.session.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
    guest.session.setPermissionCheckHandler(() => false);
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  const session = win.webContents.session;
  configureSpelling(session);
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable || !params.spellcheckEnabled) return;
    const suggestions = params.dictionarySuggestions.map((word) => ({
      label: word, click: () => win.webContents.replaceMisspelling(word),
    }));
    if (params.misspelledWord) {
      if (!suggestions.length) suggestions.push({ label: I18n.t('Aucune suggestion'), enabled: false });
      suggestions.push({
        label: I18n.t('Ajouter au dictionnaire'),
        click: () => {
          if (!session.addWordToSpellCheckerDictionary(params.misspelledWord)) {
            dialog.showErrorBox(I18n.t('Correcteur orthographique'), I18n.t('Ajout au dictionnaire impossible'));
          }
        },
      }, { type: 'separator' });
    }
    Menu.buildFromTemplate([...suggestions, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]).popup({ window: win });
  });

  const wcId = win.webContents.id;
  win.webContents.on('render-process-gone', () => { unsubscribeAll(wcId); fileSearch.disposeSender(wcId); });
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) { unsubscribeAll(wcId); fileSearch.disposeSender(wcId); }
  });
  win.on('close', (ev) => {
    // Fenêtre secondaire fermée par l'utilisateur : on lui demande quoi faire de ses espaces
    if (winId !== 'main' && !quitting && !entry.closeOk) {
      ev.preventDefault();
      win.webContents.send('win:closeRequest');
      return;
    }
    // La dernière fenêtre fermée (ou la fermeture de l'app) reste dans la liste à rouvrir
    if (!quitting && (windows.size > 1 || SERVER)) { entry.omitFromSession = true; rememberWindows(); }
    else rememberWindows();
  });
  win.on('closed', () => { windows.delete(wcId); unsubscribeAll(wcId); fileSearch.disposeSender(wcId); remote.dropWindow(wcId); speech.dropWindow(wcId); speechVoice.recheck(); });
  win.on('resized', rememberWindows);
  win.on('moved', rememberWindows);
  rememberWindows();
  return win;
}

const ctxOf = (e) => windows.get(e.sender.id) || { ws: null };

// ---------- Service des terminaux ----------
const ptyHost = new PtyClient(app.getPath('userData'));
let speechSeq = 0;
const speechPending = new Map();
const speechVoice = new SpeechVoice();
const stt = new Stt({ userData });
registerStt(ipcMain, stt);
const robotActions = new RobotActions({ ptyHost, deliver: (target, action) => robotRequest(target, 'robot:action', action) });
function robotRequest(target, channel, ...args) {
  return new Promise((resolve, reject) => {
    const wc = windows.get(target.wcId)?.win.webContents;
    if (!wc || wc.isDestroyed()) { reject(new Error('Fenêtre du robot fermée.')); return; }
    const id = ++speechSeq;
    const timer = setTimeout(() => { speechPending.delete(id); reject(new Error('Le robot ne répond pas.')); }, 7000);
    speechPending.set(id, { wcId: target.wcId, timer, resolve, reject });
    wc.send(channel, id, target.rid, ...args);
  });
}
const speech = new Speech({
  userData,
  command: (target, message) => robotActions.handle(target, message),
  deliver: (target, text, session) => robotRequest(target, 'speech:say', text, session),
  renameTab: (target, session, title) => robotRequest(target, 'robot:renameTab', session, title),
  openFile: (target, file) => {
    const win = windows.get(target.wcId)?.win;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    return robotRequest(target, 'robot:openFile', file);
  },
});
ipcMain.on('speech:publish', (e, robots) => { speech.publish(e.sender.id, robots); speechVoice.recheck(); });
ipcMain.handle('speech:record', async (e, entry) => {
  const recorded = await speech.record(entry);
  const duration = Math.min(15000, Math.max(1000, Number(entry.duration) || 2600));
  remote.speech(e.sender.id, recorded, duration);
  return recorded;
});
ipcMain.handle('speech:history', (_e, rid, options) => speech.historyPage(rid, options));
ipcMain.handle('speech:delete', async (_e, rid, id) => {
  const removed = await speech.remove(rid, id);
  if (removed) remote.speechChanged(rid);
  return removed;
});
ipcMain.handle('speech:voice', (e, text, volume, rid) => {
  const allowed = () => speech.windows.get(e.sender.id)?.some((robot) => robot.rid === rid && robot.voice === true) === true;
  if (!allowed()) throw new Error('Voix non autorisée pour ce robot.');
  const robot = speech.windows.get(e.sender.id).find((item) => item.rid === rid);
  return speechVoice.speak(text, volume, allowed, robot.voiceName || '');
});
ipcMain.handle('speech:voices', () => speechVoice.listVoices());
ipcMain.on('speech:result', (e, id, error, result) => {
  const pending = speechPending.get(id);
  if (!pending || pending.wcId !== e.sender.id) return;
  speechPending.delete(id);
  clearTimeout(pending.timer);
  if (error) pending.reject(new Error(error)); else pending.resolve(result);
});
ipcMain.handle('robot:serviceLogs', (_e, root, service, lines) => robotActions.logs(root, service, lines));
const owners = new Map(); // sessionId -> Set(webContents)
function own(id, wc) {
  if (!owners.has(id)) owners.set(id, new Set());
  owners.get(id).add(wc);
}
function unsubscribeAll(wcId) {
  for (const set of owners.values()) for (const wc of set) if (wc.isDestroyed() || wc.id === wcId) set.delete(wc);
  terminalFlow.detach(wcId);
}
const outBuf = new Map();
const terminalFlow = new TerminalFlow((id, size) => ptyHost.acknowledge(id, size));
let outTimer = null;
function sendTo(id, channel, ...args) {
  for (const wc of owners.get(id) || []) if (!wc.isDestroyed()) wc.send(channel, id, ...args);
}
function flushOutput(id) {
  const data = outBuf.get(id);
  if (!data) return;
  outBuf.delete(id);
  const consumers = [...(owners.get(id) || [])].filter((wc) => !wc.isDestroyed());
  const token = terminalFlow.track(id, data.length, consumers.map((wc) => wc.id));
  const seq = remote.onData(id, data);
  for (const wc of consumers) wc.send('pty:data', id, data, seq, token);
}
ptyHost.onData = (id, data) => {
  outBuf.set(id, (outBuf.get(id) || '') + data);
  if (outBuf.get(id).length >= 32 * 1024) flushOutput(id);
  if (!outTimer) outTimer = setTimeout(() => {
    outTimer = null;
    for (const id of outBuf.keys()) flushOutput(id);
  }, 8);
};
ptyHost.onExit = (id, code) => {
  flushOutput(id);
  sendTo(id, 'pty:exit', code);
  remote.onExit(id, code);
  services.onExit(id, code);
};

ptyHost.onResize = (id, cols, rows) => remote.onResize(id, cols, rows);
// Garde l'ordre sortie → redimensionnement / rattachement (sinon sortie en double ou coupée à la mauvaise largeur)
ptyHost.onFlush = flushOutput;
ptyHost.onDisconnect = (error) => {
  console.error('[pty]', error.message);
  outBuf.clear();
  terminalFlow.pending.clear();
  const consumers = new Set([...owners.values()].flatMap((set) => [...set]));
  for (const wc of consumers) if (!wc.isDestroyed()) wc.send('pty:disconnected');
};

// ---------- Accès à distance (téléphone / tablette) ----------
// Mise en veille du PC (demandée depuis un téléphone relié par le relais)
function sleepComputer() {
  const { execFile } = require('child_process');
  const done = (err) => { if (err) console.error('[sleep]', err); };
  if (process.platform === 'win32') {
    // SetSuspendState('Suspend') : vraie veille, même si la mise en veille prolongée est activée (contrairement à rundll32)
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"], { windowsHide: true }, done);
  } else if (process.platform === 'darwin') execFile('pmset', ['sleepnow'], done);
  else execFile('systemctl', ['suspend'], done);
}
// Workspaces pilotés à distance (relais) : uniquement des workspaces existants (récents ou déjà ouverts)
const liveWindows = () => [...windows.values()].filter((w) => !w.closed && !w.win.isDestroyed());
const remoteWorkspaces = {
  list() {
    const open = new Set(liveWindows().filter((w) => w.ws).map((w) => Platform.pathKey(w.ws)));
    const seen = new Set();
    const out = [];
    for (const root of [...recent(), ...liveWindows().map((w) => w.ws).filter(Boolean)]) {
      const key = Platform.pathKey(root);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ root, name: Workspace.load(root).name, open: open.has(key) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
  },
  open(root) {
    const known = this.list().find((w) => sameWs(w.root, root));
    if (!known) throw new Error('Workspace inconnu sur ce PC');
    if (splash && !splash.isDestroyed()) leaveSplash(() => createWindow({ ws: known.root }));
    else createWindow({ ws: known.root });
  },
  async close(root) {
    const mine = liveWindows().filter((w) => w.ws && sameWs(w.ws, root));
    if (!mine.length) throw new Error('Ce workspace n\'est pas ouvert');
    // Fermer la dernière fenêtre quitterait l'application… et couperait le relais
    if (!SERVER && !liveWindows().some((w) => !mine.includes(w)) && !(splash && !splash.isDestroyed())) throw new Error('C\'est le dernier workspace ouvert : ouvrez-en un autre avant de le fermer');
    const gone = (w) => new Promise((resolve) => { if (w.win.isDestroyed()) return resolve(); w.win.once('closed', resolve); });
    const within = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(resolve, ms))]);
    // Fenêtres secondaires : leurs espaces repartent dans la fenêtre principale (sans question sur le PC)
    const secondaries = mine.filter((w) => w.winId !== 'main');
    for (const w of secondaries) { w.remoteClose = true; w.win.webContents.send('win:closeRequest', { remote: true }); }
    await within(Promise.all(secondaries.map(gone)), 15000);
    const main = mine.find((w) => w.winId === 'main');
    if (main && !main.win.isDestroyed()) {
      if (secondaries.length) await new Promise((resolve) => setTimeout(resolve, 500)); // laisse la fenêtre principale enregistrer les espaces reçus
      main.win.close();
      await within(gone(main), 15000);
    }
    if (mine.some((w) => !w.win.isDestroyed())) throw new Error('Fermeture incomplète : une fenêtre n\'a pas répondu');
  },
};
let voiceCfg = { model: 'base', language: 'fr', sayEnter: true };
ipcMain.on('stt:config', (_e, c) => { if (c && typeof c === 'object') voiceCfg = { model: STT_MODELS.includes(c.model) ? c.model : 'base', language: STT_LANGS.includes(c.language) ? c.language : 'fr', sayEnter: c.sayEnter !== false }; stt.warm(voiceCfg.language); });
const remote = new Remote({ transcribe: (audio, o, progress) => stt.transcribe(audio, o, progress), voiceConfig: () => voiceCfg, ptyHost, getWc: (id) => windows.get(id)?.win.webContents || null, getSpeechHistory: (rid, options) => speech.historyPage(rid, options), sleep: SERVER ? undefined : sleepComputer, workspaces: remoteWorkspaces, startCast: (...a) => require('./main/browser-cast').startCast(...a) });
function remoteSettings() {
  const s = readJson(dataFile('settings.json'), {}) || {};
  const r = { enabled: false, port: 7777, token: '', ...(s.remote || {}) };
  if (!r.token) { r.token = Remote.newToken(); writeJson(dataFile('settings.json'), { ...s, remote: r }); }
  return r;
}
let remoteKey = '';
async function applyRemote() {
  const r = remoteSettings();
  const key = r.enabled ? `${r.port}|${r.token}` : '';
  if (key === remoteKey) return;
  const prev = remoteKey;
  remoteKey = key;
  if (!r.enabled) return remote.stop();
  if (prev && prev.split('|')[0] === String(r.port) && remote.running) return remote.setToken(r.token);
  await remote.start({ port: r.port, token: r.token });
}
const notifyRemote = () => { for (const w of windows.values()) if (!w.win.isDestroyed()) w.win.webContents.send('remote:changed'); };
ipcMain.on('remote:publish', (e, robots) => remote.publish(e.sender.id, robots));
ipcMain.on('remote:snapshot', (e, tabId, snap) => remote.snapshot(e.sender.id, tabId, snap));
ipcMain.on('remote:actionResult', (_e, reqId, result) => remote.actionResult(reqId, result));
// Relais auto-hébergé : le PC s'y connecte en sortie, les téléphones du même compte passent par lui
const relay = new Relay({
  dataDir: app.getPath('userData'), remote, files: Remote.file, deviceName: os.hostname(),
  onChange: () => notifyRemote(),
  // Nouveau téléphone : approbation sur le PC, avec le code affiché des deux côtés
  approve: SERVER ? require('./server/approvals').request : async ({ name, code, changed }) => {
    const win = BrowserWindow.getFocusedWindow() || [...windows.values()][0]?.win;
    if (win?.isMinimized()) win.restore();
    win?.show(); win?.focus();
    const r = await dialog.showMessageBox(win, {
      type: changed ? 'warning' : 'question',
      title: APP_NAME,
      message: changed ? I18n.t('Un appareil connu se présente avec une nouvelle clé : {0}', name) : I18n.t('Nouvel appareil : {0}', name),
      detail: [
        I18n.t('Un téléphone ou une tablette veut accéder à vos robots ouverts via le relais.'),
        `${I18n.t('Code affiché sur l\'appareil :')}  ${code}`,
        I18n.t('N\'autorisez que si le même code s\'affiche sur votre appareil.'),
      ].join('\n\n'),
      buttons: [I18n.t('Autoriser'), I18n.t('Refuser')], defaultId: 1, cancelId: 1, noLink: true,
    });
    return r.response === 0;
  },
});
ipcMain.handle('relay:status', () => relay.status());
ipcMain.handle('relay:login', async (_e, url) => {
  try { return await relay.login(url, (u) => shell.openExternal(u)); } catch (e) { return { ...relay.status(), error: String(e.message || e) }; }
});
ipcMain.handle('relay:logout', () => relay.logout());
ipcMain.handle('relay:enable', (_e, on) => relay.setEnabled(on));
ipcMain.handle('relay:forgetPhone', (_e, id) => { relay.forgetPhone(String(id || '')); return relay.status(); });

ipcMain.handle('remote:robotInfo', async (_e, rid) => {
  rid = String(rid || '');
  const local = await remote.robotInfo(rid);
  const link = relay.robotLink(rid);
  if (!link) return local;
  const QRCode = require('qrcode');
  const viaRelay = { name: I18n.t('Relais (internet)'), address: new URL(relay.cfg.url).host, url: link, relay: true, qr: await QRCode.toString(link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).catch(() => '') };
  return { ...local, running: true, port: local.port, urls: [viaRelay, ...(local.urls || [])] };
});
ipcMain.handle('remote:info', async () => ({ ...(await remote.info()), enabled: remoteSettings().enabled, relay: relay.status() }));
ipcMain.handle('remote:regen', async () => {
  const s = readJson(dataFile('settings.json'), {}) || {};
  writeJson(dataFile('settings.json'), { ...s, remote: { ...remoteSettings(), token: Remote.newToken() } });
  await applyRemote();
  notifyRemote();
  return remote.info();
});
ipcMain.handle('remote:set', async (_e, patch) => {
  const s = readJson(dataFile('settings.json'), {}) || {};
  const r = { ...remoteSettings(), ...pick(patch || {}, ['enabled', 'port'].filter((k) => k in (patch || {}))) };
  r.port = Math.min(65535, Math.max(1024, r.port | 0 || 7777));
  r.enabled = !!r.enabled;
  writeJson(dataFile('settings.json'), { ...s, remote: r });
  await applyRemote();
  notifyRemote();
  return { ...(await remote.info()), enabled: r.enabled };
});

ipcMain.handle('shells:list', () => SHELLS.map(({ id, label }) => ({ id, label })));
ipcMain.handle('pty:create', async (e, { id, shellId, cols, rows, cwd, init, scope }) => {
  const def = SHELLS.find((s) => s.id === shellId) || SHELLS[0];
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  Object.assign(env, {
    TERM: 'xterm-256color', COLORTERM: 'truecolor',
    PATH: [path.join(__dirname, 'bin'), process.env.PATH || process.env.Path || ''].join(path.delimiter),
    ROBOTCONSOLE_SESSION: id, ROBOTCONSOLE_SPEECH_PIPE: speech.pipe, ROBOTCONSOLE_USERDATA: userData,
  });
  own(id, e.sender);
  await ptyHost.send({
    t: 'create', id, scope: scope || '', shellId: def.id, file: def.file, args: def.args,
    cols: Math.max(2, cols | 0), rows: Math.max(2, rows | 0),
    cwd: cwd && exists(cwd) ? cwd : (ctxOf(e).ws || os.homedir()),
    env,
    init: init || [],
  });
  return { shellId: def.id, label: def.label };
});
ipcMain.handle('pty:attach', (e, { id, cols, rows }) => { own(id, e.sender); return ptyHost.attach(id, cols, rows); });
ipcMain.handle('pty:sessions', async () => (await ptyHost.sessions()).map((session) => ({
  ...session,
  attachedWindows: [...(owners.get(session.id) || [])].filter((wc) => !wc.isDestroyed()).length,
})));
ipcMain.handle('pty:terminate', async (_e, id) => {
  if (typeof id !== 'string' || !id) throw new Error('Session invalide');
  await services.terminateSession(id);
  // Un ancien hôte peut confirmer le retrait avant son événement natif de fin.
  sendTo(id, 'pty:exit', -1);
  for (const wc of owners.get(id) || []) terminalFlow.detach(wc.id, id);
  owners.delete(id);
});
ipcMain.on('pty:detach', (e, id) => { owners.get(id)?.delete(e.sender); terminalFlow.detach(e.sender.id, id); });
ipcMain.on('pty:ack', (e, id, token) => terminalFlow.consumed(id, token, e.sender.id));
// Nettoyage des terminaux orphelins : on garde aussi ceux des autres fenêtres du même workspace
async function sessionsOfState(file) {
  const st = await stateStore.read(file, null);
  return (st?.spaces || []).flatMap((sp) => (sp.tabs || []).map((t) => t.sessionId).filter(Boolean));
}
ipcMain.on('pty:gc', async (e, scope, keep) => {
  const me = ctxOf(e);
  const all = new Set(keep || []);
  for (const w of windows.values()) {
    if (w.win.webContents.id === e.sender.id || !sameWs(w.ws, me.ws)) continue;
    for (const id of await sessionsOfState(statePath(w.ws, w.winId))) all.add(id);
  }
  for (const [id, set] of owners) for (const wc of set) if (wc.id !== e.sender.id && !wc.isDestroyed()) all.add(id);
  // Fenêtres secondaires mémorisées mais pas encore rouvertes
  for (const w of readJson(windowsFile(), [])) if (sameWs(w.ws, me.ws) && w.winId && w.winId !== me.winId) for (const id of await sessionsOfState(statePath(w.ws, w.winId))) all.add(id);
  ptyHost.send({ t: 'gc', scope: scope || '', keep: [...all] }).catch(() => {});
});
ipcMain.on('pty:write', (_e, id, data) => { ptyHost.send({ t: 'write', id, data }).catch(() => {}); });
ipcMain.handle('pty:injectPrompt', async (e, id, text, options) => {
  if (!owners.get(id)?.has(e.sender)) throw new Error('Ce terminal n’est plus lié à cette fenêtre');
  const data = PromptText.wire(text, options);
  const session = (await ptyHost.sessions()).find((entry) => entry.id === id);
  if (!session?.alive) throw new Error('Le terminal est fermé ou déconnecté');
  await ptyHost.send({ t: 'write', id, data });
});
ipcMain.on('pty:resize', (_e, id, cols, rows) => { ptyHost.send({ t: 'resize', id, cols, rows }).catch(() => {}); });
ipcMain.on('pty:kill', (_e, id) => {
  for (const wc of owners.get(id) || []) terminalFlow.detach(wc.id, id);
  owners.delete(id);
  ptyHost.send({ t: 'kill', id }).catch(() => {});
});

// ---------- Presse-papiers ----------
ipcMain.handle('clip:read', () => clipboard.readText());
ipcMain.on('clip:write', (_e, text) => clipboard.writeText(String(text)));

// ---------- Contexte de la fenêtre, état, réglages ----------
ipcMain.handle('win:context', (e) => {
  const { ws, winId } = ctxOf(e);
  return { winId: winId || 'main', ws: ws ? Workspace.load(ws) : null, recent: recent().map((p) => ({ root: p, ...pick(Workspace.load(p), ['name', 'seed']) })), remoteSupport: !!remoteShell, remotes: remoteList(), home: os.homedir(), appName: APP_NAME };
});
ipcMain.handle('skills:status', (e) => {
  const workspace = ctxOf(e).ws;
  return { user: RobotSkill.inspect(os.homedir()), workspace: workspace ? RobotSkill.inspect(workspace) : null };
});
ipcMain.handle('skills:install', (e, options) => {
  let root;
  if (options?.scope === 'user') root = os.homedir();
  else if (options?.scope === 'workspace') root = ctxOf(e).ws;
  else if (options?.scope === 'folder' && typeof options.root === 'string' && path.isAbsolute(options.root)) root = options.root;
  else throw new Error('Destination du skill invalide.');
  if (!root || !fs.statSync(root).isDirectory()) throw new Error('Ouvrez un workspace ou choisissez un dossier existant.');
  try { return { files: RobotSkill.install(root, options.force === true), conflict: false }; }
  catch (error) {
    if (error.code === 'SKILL_CONFLICT') return { conflict: true, files: error.files };
    throw error;
  }
});
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const statePathFor = (e) => { const { ws, winId } = ctxOf(e); return statePath(ws, winId || 'main'); };
ipcMain.handle('state:load', (e) => stateStore.read(statePathFor(e), null));
ipcMain.on('state:save', (e, state) => {
  const entry = windows.get(e.sender.id);
  if (entry && !entry.closed) stateStore.save(statePathFor(e), state);
});
// beforeunload cannot await invoke: acknowledge only after the async replacement.
ipcMain.on('state:saveFinal', async (e, state) => {
  const entry = windows.get(e.sender.id);
  if (!entry || entry.closed) { e.returnValue = false; return; }
  try { e.returnValue = await stateStore.write(statePathFor(e), state); }
  catch (error) { console.error('[state]', error); e.returnValue = false; }
});
ipcMain.handle('settings:load', () => readJson(dataFile('settings.json'), null));
ipcMain.on('settings:save', (_e, s) => {
  // Les réglages d'accès à distance (jeton…) sont gérés ici, pas par la fenêtre
  const cur = readJson(dataFile('settings.json'), {}) || {};
  writeJson(dataFile('settings.json'), { ...s, remote: cur.remote });
  const nextShortcuts = s.shortcuts || {};
  if (JSON.stringify(shortcutOverrides) !== JSON.stringify(nextShortcuts)) {
    shortcutOverrides = nextShortcuts;
    for (const { win } of windows.values()) {
      if (!win.isDestroyed()) win.webContents.send('shortcuts:changed', shortcutOverrides);
    }
  }
});
ipcMain.handle('app:home', () => os.homedir());
ipcMain.on('app:titlebar', (e, color, symbolColor) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (process.platform !== 'darwin') win?.setTitleBarOverlay({ color, symbolColor });
  win?.setBackgroundColor(color);
});

// ---------- Workspaces ----------
ipcMain.handle('ws:pick', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { title: I18n.t('Ouvrir un dossier comme workspace'), properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('ws:listOpen', (e) => [...windows.values()]
  .filter((w) => !w.closed && !w.win.isDestroyed())
  .map((w) => ({
    wcId: w.win.webContents.id, winId: w.winId, root: w.ws,
    name: w.ws ? Workspace.load(w.ws).name : 'Fenêtre sans workspace',
    current: w.win.webContents.id === e.sender.id,
  })));
ipcMain.handle('win:focus', (_e, wcId) => {
  const target = windows.get(wcId);
  if (!target || target.closed || target.win.isDestroyed()) throw new Error('Cette fenêtre est fermée');
  if (target.win.isMinimized()) target.win.restore();
  target.win.show();
  target.win.focus();
});
ipcMain.on('ws:open', (_e, root) => { if (root) createWindow({ ws: root }); });
// Sans argument : l'écran de démarrage, où l'on crée un workspace distant.
ipcMain.handle('ws:openRemote', async (_e, entry) => {
  if (entry) { await openRemote(entry); return; }
  if (!remoteShell) throw new Error('Les workspaces distants demandent la version Tauri.');
  if (!splash || splash.isDestroyed()) createSplash();
  else { splash.show(); splash.focus(); }
});
ipcMain.on('ws:navigate', (event, direction) => {
  if (direction !== -1 && direction !== 1) return;
  const current = ctxOf(event).ws;
  const roots = [...new Set(recent().concat(current || []))].sort((a, b) =>
    Workspace.load(a).name.localeCompare(Workspace.load(b).name) || a.localeCompare(b));
  if (!roots.length || (roots.length === 1 && sameWs(roots[0], current))) return;
  const index = roots.findIndex((root) => sameWs(root, current));
  const target = index < 0 ? (direction > 0 ? 0 : roots.length - 1) : (index + direction + roots.length) % roots.length;
  const root = roots[target];
  const existing = findWindow(root);
  if (existing?.win.isMinimized()) existing.win.restore();
  createWindow({ ws: root });
});
ipcMain.on('win:new', () => createWindow({ ws: null }));
// ---------- Fenêtres secondaires : sortir, déplacer, renvoyer des espaces ----------
const newWinId = () => 'w' + Math.random().toString(36).slice(2, 8);
function boundsAt(x, y) {
  if (x == null) return undefined;
  return { x: Math.round(x), y: Math.round(y), width: 1100, height: 720 };
}
function sendSpaces(target, state) {
  target.win.webContents.send('win:receive', state);
  target.win.show();
  target.win.focus();
}
ipcMain.on('win:detachSpace', (e, state, at) => {
  if (!state?.spaces?.length) return;
  createWindow({ ws: ctxOf(e).ws, winId: newWinId(), initialState: state, bounds: boundsAt(at?.x, at?.y) });
});
ipcMain.handle('win:list', (e) => {
  const me = ctxOf(e);
  return [...windows.values()].filter((w) => sameWs(w.ws, me.ws) && w.win.webContents.id !== e.sender.id)
    .map((w) => ({ wcId: w.win.webContents.id, winId: w.winId, title: w.winId === 'main' ? 'Fenêtre principale' : `Fenêtre ${w.winId.slice(1, 4).toUpperCase()}` }));
});
const spaceDrags = new Map();
ipcMain.on('win:beginSpaceDrag', (e, token, state) => {
  spaceDrags.set(e.sender.id, { token, state });
});
ipcMain.on('win:endSpaceDrag', (e) => spaceDrags.delete(e.sender.id));
ipcMain.handle('win:acceptSpaceDrag', (e, token) => {
  for (const [sourceId, drag] of spaceDrags) {
    if (drag.token !== token || sourceId === e.sender.id) continue;
    const source = windows.get(sourceId);
    if (!source || !sameWs(source.ws, ctxOf(e).ws)) return null;
    spaceDrags.delete(sourceId);
    source.win.webContents.send('win:spaceMoved', token);
    return drag.state;
  }
  return null;
});
ipcMain.on('win:sendSpaces', (e, wcId, state) => {
  const t = windows.get(wcId);
  if (t) sendSpaces(t, state);
});
// Espace lâché hors de la fenêtre : dans une autre fenêtre du workspace s'il y en a une sous le pointeur, sinon nouvelle fenêtre
ipcMain.handle('win:dropSpace', (e, state, sx, sy) => {
  const me = ctxOf(e);
  for (const w of windows.values()) {
    if (w.win.webContents.id === e.sender.id || !sameWs(w.ws, me.ws) || w.win.isMinimized()) continue;
    const b = w.win.getBounds();
    if (sx >= b.x && sx <= b.x + b.width && sy >= b.y && sy <= b.y + b.height) { sendSpaces(w, state); return 'moved'; }
  }
  createWindow({ ws: me.ws, winId: newWinId(), initialState: state, bounds: boundsAt(sx - 120, sy - 20) });
  return 'detached';
});
// Fermeture d'une fenêtre secondaire : ses espaces repartent (ou non) dans la fenêtre principale
ipcMain.on('win:closeNow', (e, returnState) => {
  const me = ctxOf(e);
  if (!me.win) return;
  if (returnState?.spaces?.length) {
    const main = findWindow(me.ws, 'main');
    if (main) sendSpaces(main, returnState);
    else {
      stateStore.update(statePath(me.ws, 'main'), (st) => ({
        ...st, pendingSpaces: [...(st.pendingSpaces || []), returnState],
      }), { version: 2, spaces: [] });
      if (!me.remoteClose) createWindow({ ws: me.ws }); // fermeture du workspace à distance : retrouvés à sa prochaine ouverture
    }
  }
  me.closed = true;
  stateStore.remove(statePath(me.ws, me.winId));
  me.closeOk = true;
  rememberWindows();
  me.win.close();
});
ipcMain.handle('ws:update', (e, patch) => {
  const { ws, win } = ctxOf(e);
  if (!ws) return null;
  const cfg = Workspace.update(ws, patch);
  win?.setTitle(`${cfg.name} — ${APP_NAME}`);
  return cfg;
});
ipcMain.on('ws:close', (e) => {
  const entry = ctxOf(e);
  if (!entry.win) return;
  if (!findWindow(null)) createWindow({ ws: null });
  else findWindow(null).win.focus();
  entry.win.close();
});
ipcMain.on('ws:reveal', (e) => { const { ws } = ctxOf(e); if (ws) shell.openPath(Workspace.robotDir(ws)); });

// ---------- Abonnements IA (comptes locaux, indépendants du workspace) ----------
const subscriptions = new Subscriptions({ userData });
ipcMain.handle('subscriptions:read', (_e, force) => subscriptions.read(force === true));
ipcMain.handle('subscriptions:claudeInstall', () => subscriptions.installClaude());

// Les prompts restent dans les données locales, jamais dans un dépôt de workspace.
const prompts = new PromptStore(dataFile('prompts.json'));
const promptAssistant = new PromptAssistant({ file: dataFile('prompt-assistant.json'), safeStorage });
ipcMain.handle('prompts:assistantSettings', () => promptAssistant.settings());
ipcMain.handle('prompts:saveAssistantSettings', (_e, value) => promptAssistant.save(value));
ipcMain.handle('prompts:improve', (_e, text) => promptAssistant.improve(text));
ipcMain.handle('prompts:saveDraft', (e, id, draft) => prompts.saveDraft(id, draft, ctxOf(e).ws));
ipcMain.on('prompts:saveDraftFinal', async (e, id, draft) => {
  try { await prompts.saveDraft(id, draft, ctxOf(e).ws); e.returnValue = true; }
  catch (error) { console.error('[prompt draft]', error); e.returnValue = false; }
});
ipcMain.handle('prompts:spelling', (e) => spellingStatus(e.sender.session));
ipcMain.handle('prompts:list', () => prompts.list());
ipcMain.handle('prompts:readDocument', (_e, file) => fsGit.readPromptDocument(file));
ipcMain.handle('prompts:add', (e, kind, draft) => prompts.add(kind, draft, ctxOf(e).ws));
ipcMain.handle('prompts:remove', (_e, kind, id) => prompts.remove(kind, id));
ipcMain.handle('prompts:clearHistory', (e, all) => prompts.clearHistory(ctxOf(e).ws, all === true));
ipcMain.handle('prompts:pickDocuments', async (e, start) => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: I18n.t('Référencer des documents'), defaultPath: start || ctxOf(e).ws || os.homedir(),
    properties: ['openFile', 'multiSelections'],
  });
  return result.canceled ? [] : result.filePaths;
});

// ---------- Services du workspace ----------
const services = new Services({ ptyHost, shells: SHELLS });
ipcMain.handle('svc:open', (e, root, options) => services.open(root, e.sender, options));
ipcMain.handle('svc:start', (e, root, id) => services.start(root, id).then((sid) => { if (sid) own(sid, e.sender); return sid; }));
ipcMain.handle('svc:stop', (_e, root, id) => services.stop(root, id));
ipcMain.handle('svc:restart', (e, root, id) => services.restart(root, id).then((sid) => { if (sid) own(sid, e.sender); return sid; }));
ipcMain.handle('svc:save', (_e, root, defs) => services.saveDefs(root, defs));
ipcMain.handle('svc:reload', (_e, root) => services.reload(root));
ipcMain.handle('svc:suggest', (_e, root) => services.suggestions(root));

// ---------- Tests ----------
ipcMain.handle('tests:discover', (_e, root) => Tests.discover(root));
ipcMain.handle('tests:run', (e, root, scope, runId) => Tests.run(root, scope, (chunk) => { if (!e.sender.isDestroyed()) e.sender.send('tests:out', runId, chunk); }, runId));
ipcMain.on('tests:stop', (_e, runId) => Tests.stop(runId));
ipcMain.handle('tests:generate', (_e, root) => Tests.writeGenerated(root));
ipcMain.handle('tests:updateSuite', (_e, root, id, patch) => Tests.updateSuite(root, id, patch));
ipcMain.handle('tests:categories', () => Tests.CATEGORIES);

// ---------- Docker ----------
ipcMain.handle('docker:status', (_e, root, opts) => Docker.status(root, opts));
ipcMain.handle('docker:action', (_e, root, opts) => Docker.action(root, opts));
ipcMain.handle('docker:execCommand', (_e, root, opts) => Docker.execCommand(root, opts));
ipcMain.on('docker:logs', (e, id, root, opts) => Docker.startLogs(id, root, opts,
  (d) => { if (!e.sender.isDestroyed()) e.sender.send('docker:logs', id, d); },
  () => { if (!e.sender.isDestroyed()) e.sender.send('docker:logsEnd', id); }));
ipcMain.on('docker:stopLogs', (_e, id) => Docker.stopLogs(id));

// ---------- Graphify ----------
ipcMain.handle('graphify:version', (_e, force) => Graphify.version(force));
ipcMain.handle('graphify:status', (_e, root) => Graphify.status(root));
ipcMain.handle('graphify:serve', (_e, root) => Graphify.serve(root));
ipcMain.on('graphify:run', (e, id, root, mode) => Graphify.run(id, root, mode,
  (d) => { if (!e.sender.isDestroyed()) e.sender.send('graphify:out', id, d); },
  (r) => { if (!e.sender.isDestroyed()) e.sender.send('graphify:end', id, r); }));
ipcMain.on('graphify:stop', (_e, id) => Graphify.stop(id));

// ---------- Prisma / base de données ----------
ipcMain.handle('prisma:info', (_e, root, id) => Prisma.info(root, id));
ipcMain.handle('prisma:ping', (_e, root, id) => Prisma.ping(root, id));
ipcMain.handle('prisma:tables', (_e, root, id) => Prisma.tables(root, id));
ipcMain.handle('prisma:rows', (_e, root, id, opts) => Prisma.rows(root, id, opts));
ipcMain.handle('prisma:query', (_e, root, id, sql, opts) => Prisma.query(root, id, sql, opts));
ipcMain.handle('prisma:migrations', (_e, root, id) => Prisma.migrations(root, id));
ipcMain.handle('prisma:migrationSql', (_e, file) => Prisma.migrationSql(file));
ipcMain.handle('prisma:close', (_e, root, id) => Prisma.close(root, id));
ipcMain.handle('prisma:diagramLoad', (_e, root, id) => Prisma.diagramLoad(root, id));
ipcMain.handle('prisma:diagramSave', (_e, root, id, data) => Prisma.diagramSave(root, id, data));
ipcMain.handle('prisma:diagramSaveImage', (_e, root, dataUrl) => Prisma.diagramSaveImage(root, dataUrl));

fsGit.register();
const fileSearch = createFileSearch({
  getRoots: (senderId) => {
    if (!windows.has(senderId)) return [];
    return [...new Set([...windows.values()].filter((entry) => !entry.closed).map((entry) => entry.ws).concat(recent()).filter(Boolean))];
  },
});
ipcMain.handle('palette:searchFiles', (event, options) => fileSearch.search(event.sender.id, options));
ipcMain.on('palette:cancelSearch', (event, requestId) => fileSearch.cancel(event.sender.id, requestId));

// ---------- Démarrage ----------
const single = app.requestSingleInstanceLock();
if (!single) app.quit();
app.on('second-instance', () => {
  const w = splash || [...windows.values()][0]?.win;
  if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
});

// ---------- Écran de démarrage : workspaces connus, nouveau workspace, infos ----------
let splash = null;
const savedSession = () => readJson(windowsFile(), []).filter((w) => (w.ws ? exists(w.ws) : !SERVER));
function restoreSession() {
  const saved = savedSession();
  if (!saved.length) return SERVER ? null : createWindow({ ws: null });
  return saved.map((w) => createWindow(w))[0];
}
function wsInfo(root) {
  const cfg = Workspace.load(root);
  let used = 0;
  for (const f of ['state.json', 'workspace.json']) { try { used = Math.max(used, fs.statSync(Workspace.file(root, f)).mtimeMs); } catch {} }
  return { root, name: cfg.name, seed: cfg.seed, robot: cfg.robot, used };
}
function createSplash() {
  splash = new BrowserWindow({
    width: 980, height: 620, minWidth: 760, minHeight: 500, center: true, frame: false, resizable: true,
    backgroundColor: '#0e1117', icon: ICON_ICO, title: APP_NAME, show: false,
    webPreferences: { preload: path.join(__dirname, 'splash-preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  if (process.platform !== 'darwin') splash.removeMenu();
  splash.once('ready-to-show', () => splash.show());
  splash.on('closed', () => { splash = null; });
  splash.loadFile(path.join(__dirname, 'renderer', 'splash.html'));
}
// Ouvre la fenêtre choisie, puis ferme l'écran de démarrage (dans cet ordre pour ne pas quitter l'application)
// La fenêtre apparaît dès son premier rendu (avec son écran de chargement) : on ferme l'écran de démarrage à ce moment-là.
function leaveSplash(open) {
  const close = () => { if (splash && !splash.isDestroyed()) splash.close(); };
  const win = open();
  if (!win || win.isDestroyed() || win.isVisible()) return close();
  win.once('show', close);
  win.once('closed', close);
  setTimeout(close, 10000);
}
ipcMain.handle('splash:info', () => {
  const session = savedSession();
  const settings = readJson(dataFile('settings.json'), {}) || {};
  const pkg = readJson(path.join(__dirname, 'package.json'), {});
  return {
    appName: APP_NAME, version: app.getVersion(), description: pkg.description || '',
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    platform: `${os.type()} ${os.release()} · ${process.arch}`,
    dataDir: userData, theme: settings.theme || 'minuit', showSplash: settings.showSplash !== false, language: settings.language || 'auto',
    recent: recent().map(wsInfo),
    remoteSupport: !!remoteShell, remotes: remoteList(),
    session: session.map((w) => ({ name: w.ws ? Workspace.load(w.ws).name : 'Sans workspace', secondary: w.winId && w.winId !== 'main' })),
  };
});
ipcMain.on('splash:open', (_e, root) => { if (root && exists(root)) leaveSplash(() => createWindow({ ws: root })); });
ipcMain.on('splash:blank', () => leaveSplash(() => createWindow({ ws: null })));
ipcMain.on('splash:restore', () => leaveSplash(restoreSession));
ipcMain.handle('splash:pick', async (_e, mode) => {
  const r = await dialog.showOpenDialog(splash, {
    title: I18n.t(mode === 'new' ? 'Choisir ou créer le dossier du nouveau workspace' : 'Ouvrir un dossier comme workspace'),
    buttonLabel: I18n.t(mode === 'new' ? 'Créer le workspace ici' : 'Ouvrir'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const root = r.filePaths[0];
  return { root, isWorkspace: Workspace.isWorkspace(root), name: path.basename(root) };
});
ipcMain.handle('splash:create', (_e, root, name) => {
  if (!root || !exists(root)) return false;
  const already = Workspace.isWorkspace(root);
  Workspace.ensure(root);
  if (!already && name && name.trim()) Workspace.update(root, { name: name.trim() });
  leaveSplash(() => createWindow({ ws: root }));
  return true;
});
ipcMain.on('splash:forget', (_e, root) => writeJson(dataFile('recent.json'), recent().filter((p) => !sameWs(p, root))));
ipcMain.on('splash:reveal', (_e, root) => { if (root && exists(root)) shell.openPath(root); });
ipcMain.on('splash:setShow', (_e, show) => {
  const s = readJson(dataFile('settings.json'), {}) || {};
  writeJson(dataFile('settings.json'), { ...s, showSplash: !!show });
});
// Les erreurs sont renvoyées à l'écran de démarrage, qui les affiche dans son dialogue.
const answer = (task) => task.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error: String(error.message || error) }));
const openRemoteFromSplash = async (entry) => {
  const saved = await openRemote(entry);
  if (splash && !splash.isDestroyed()) splash.close();
  return saved;
};
ipcMain.handle('splash:remoteList', (_e, target) => answer(SshRemote.list(target)));
ipcMain.handle('splash:remoteCreate', (_e, entry) => answer((async () => {
  const target = SshRemote.checkTarget(entry?.target);
  const folder = await SshRemote.add(target, entry.folder, !!entry.create);
  // Enregistré dès sa création : un échec d'ouverture ne doit pas le faire perdre.
  return openRemoteFromSplash(remotes.save({ target, folder, name: entry.name }));
})()));
ipcMain.handle('splash:remoteOpen', (_e, entry) => answer(openRemoteFromSplash(entry)));
ipcMain.on('splash:remoteForget', (_e, entry) => { if (entry) remotes.forget(entry); });
ipcMain.on('splash:quit', () => app.quit());
ipcMain.on('splash:minimize', () => splash?.minimize());

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    const { Menu } = require('electron');
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
    ]));
    app.dock?.setIcon(ICON_ICO);
  }
  speech.start().catch((error) => { console.error('[speech]', error); dialog.showErrorBox('robot-say', error.message); });
  applyRemote().catch(() => {});
  relay.start();
  // Après une veille, la connexion au relais est souvent morte sans que le PC le sache
  const { powerMonitor } = require('electron');
  powerMonitor.on('resume', () => setTimeout(() => relay.reconnect(), 2000));
  powerMonitor.on('unlock-screen', () => { if (!relay.connected) relay.reconnect(); });
  const settings = readJson(dataFile('settings.json'), {}) || {};
  if (settings.showSplash === false || process.env.ROBOTCONSOLE_NO_SPLASH) restoreSession();
  else createSplash();
});
app.on('before-quit', () => { quitting = true; speech.stop(); speechVoice.stop(); stt.stop(); remote.stop(); relay.stop(true); if (windows.size) rememberWindows(); Prisma.closeAll(); Graphify.stopAll(); });
let stateQuitReady = false;
app.on('will-quit', (event) => {
  if (stateQuitReady || !stateStore.files.size) return;
  event.preventDefault();
  stateStore.flush().then(() => { stateQuitReady = true; app.quit(); });
});
app.on('activate', () => { if (!windows.size && !splash) createSplash(); });
app.on('window-all-closed', () => { if (!SERVER && process.platform !== 'darwin') app.quit(); });
