// Ce que main.js utilise d'Electron, réalisé avec Node. Les fonctions natives (dialogues, presse-papiers,
// corbeille…) sont demandées à Rust par « native ».
const { EventEmitter } = require('node:events');
const { fork } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

// « unload(window) » laisse la page enregistrer son état avant la destruction (version Tauri).
module.exports = function createElectron({ root, post, native, exit, unload, onWindowOpen = () => {}, onWindowClose = () => {}, remoteShell }) {
  const windows = [];
  let ids = 0;

  const paths = { home: os.homedir(), temp: os.tmpdir(), exe: process.execPath };
  paths.appData = process.platform === 'win32' ? process.env.APPDATA
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');

  const app = Object.assign(new EventEmitter(), {
    setName() {}, setAppUserModelId() {},
    setPath(name, value) { paths[name] = value; },
    getPath(name) {
      if (!(name in paths)) throw new Error(`Chemin inconnu : ${name}`);
      return paths[name];
    },
    getVersion: () => require(path.join(root, 'package.json')).version,
    getLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
    requestSingleInstanceLock: () => true,
    whenReady: () => new Promise((resolve) => setImmediate(resolve)),
    quit() {
      if (!this.closing) {
        this.closing = true;
        this.emit('before-quit', { preventDefault() {} });
        for (const window of windows) window.emit('close', { preventDefault() {} });
      }
      // main.js retarde la sortie tant que l'état n'est pas écrit, puis rappelle quit().
      let prevented = false;
      this.emit('will-quit', { preventDefault() { prevented = true; } });
      if (!prevented) exit();
    },
  });

  const handlers = new Map();
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: (channel, handler) => { handlers.set(channel, handler); },
    removeHandler: (channel) => { handlers.delete(channel); },
  });

  const session = Object.assign(new EventEmitter(), {
    availableSpellCheckerLanguages: [], // le correcteur est celui de WebView2
    setSpellCheckerEnabled() {}, setSpellCheckerLanguages() {}, addWordToSpellCheckerDictionary: () => false,
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
  });

  class BrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      const window = this;
      const { x, y, width = 1400, height = 900, title = 'RobotConsole' } = options;
      this.title = title;
      this.bounds = { x, y, width, height };
      this.normalBounds = this.bounds;
      this.webContents = Object.assign(new EventEmitter(), {
        id: ++ids, session,
        send: (channel, ...args) => { if (!window.isDestroyed()) post(window.webContents.id, { type: 'event', channel, args }); },
        isDestroyed: () => window.isDestroyed(),
        focus() {}, toggleDevTools() {}, replaceMisspelling() {}, setWindowOpenHandler() {},
      });
      windows.push(this);
    }
    static getAllWindows() { return [...windows]; }
    static getFocusedWindow() { return windows.find((window) => window.focused) || windows[0] || null; }
    static fromWebContents(contents) { return windows.find((window) => window.webContents === contents) || null; }
    // Version Tauri : Rust charge déjà l'interface. Serveur : le démon ouvre la page de cette fenêtre.
    loadFile(file) {
      this.page = path.basename(file, '.html');
      setImmediate(() => { onWindowOpen(this); this.opened = true; this.emit('ready-to-show'); });
    }
    // Avant « loadFile », la fenêtre n'existe pas encore côté natif : ses réglages partiront avec elle.
    native(op, args) { if (this.opened && !this.destroyed) native(op, { window: String(this.webContents.id), ...args }).catch(() => {}); }
    show() { this.native('winShow'); }
    focus() { this.native('winShow'); }
    restore() { this.native('winShow'); }
    maximize() { this.maximized = true; this.native('winMaximize'); }
    minimize() { this.native('winMinimize'); }
    setTitle(title) { this.title = title; this.native('winTitle', { title }); }
    close() {
      if (this.destroyed || this.unloading) return;
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (prevented) return;
      if (!unload) return this.destroy();
      this.unloading = true;
      unload(this).finally(() => this.destroy());
    }
    destroy() {
      this.destroyed = true;
      windows.splice(windows.indexOf(this), 1);
      onWindowClose(this);
      this.webContents.emit('destroyed');
      this.emit('closed');
      if (!windows.length) app.emit('window-all-closed');
    }
    isDestroyed() { return !!this.destroyed; }
    isVisible() { return true; }
    isMinimized() { return !!this.minimized; }
    isMaximized() { return !!this.maximized; }
    getBounds() { return { x: 0, y: 0, ...JSON.parse(JSON.stringify(this.bounds)) }; }
    getNormalBounds() { return { ...this.normalBounds }; }
    setAppDetails() {} removeMenu() {} setTitleBarOverlay() {} setBackgroundColor() {}
  }

  const dialog = {
    async showOpenDialog(...args) {
      const options = args.at(-1) || {}, properties = options.properties || [];
      const filePaths = await native('openDialog', {
        title: options.title, defaultPath: options.defaultPath, filters: options.filters || [],
        directory: properties.includes('openDirectory'), multiple: properties.includes('multiSelections'),
      });
      return { canceled: !filePaths.length, filePaths };
    },
    async showMessageBox(...args) {
      const options = args.at(-1);
      const response = await native('messageBox', {
        title: options.title || '', message: [options.message, options.detail].filter(Boolean).join('\n\n'),
        buttons: options.buttons || ['OK'], cancelId: options.cancelId ?? 0,
      });
      return { response };
    },
    showErrorBox: (title, message) => { native('messageBox', { title, message: String(message), buttons: ['OK'], cancelId: 0 }).catch(() => {}); },
  };

  return {
    app, ipcMain, BrowserWindow, dialog, remoteShell,
    clipboard: { readText: () => native('clipboardRead'), writeText: (text) => native('clipboardWrite', { text }) },
    shell: {
      openExternal: (url) => native('openExternal', { url }),
      openPath: (file) => native('openPath', { path: file }).then(() => '', (error) => error.message),
      showItemInFolder: (file) => { native('showItem', { path: file }).catch((error) => console.error('[shell]', error.message)); },
      trashItem: (file) => native('trash', { path: file }),
    },
    // Rust vérifie, à l'ouverture, que la position demandée est sur un écran branché.
    screen: { getAllDisplays: () => [{ bounds: { x: -1e6, y: -1e6, width: 2e6, height: 2e6 } }] },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({ popup() {} }) },
    safeStorage: { isEncryptionAvailable: () => false },
    powerMonitor: new EventEmitter(),
    webContents: { fromId: () => null },
    utilityProcess: {
      fork(file) {
        // « advanced » conserve les tampons audio ; stt-worker.js accepte déjà ce mode.
        const child = fork(file, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        child.postMessage = (message) => child.send(message);
        return child;
      },
    },
    internal: { handlers, windows },
  };
};
