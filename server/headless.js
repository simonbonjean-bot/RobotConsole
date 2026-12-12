// Navigateur sans écran qui affiche les workspaces quand aucun PC n'est connecté.
// Piloté par --remote-debugging-pipe (descripteurs 3 et 4) : aucun port de débogage n'est ouvert.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function findBrowser() {
  if (process.env.ROBOTCONSOLE_BROWSER) return process.env.ROBOTCONSOLE_BROWSER;
  const candidates = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
      .flatMap((dir) => [path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe')])
    : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['google-chrome', 'chromium', 'chromium-browser'].flatMap((name) => (process.env.PATH || '').split(':').map((dir) => path.join(dir, name)));
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) throw new Error('Aucun navigateur Chromium trouvé : installez chromium ou définissez ROBOTCONSOLE_BROWSER.');
  return found;
}

class Headless {
  constructor({ profile }) {
    this.profile = profile;
    this.child = null;
    this.waiting = new Map();
    this.next = 0;
  }

  start() {
    if (this.child) return this.child;
    const extra = (process.env.ROBOTCONSOLE_BROWSER_ARGS || '').split(' ').filter(Boolean);
    const child = spawn(findBrowser(), [
      '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check',
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--force-prefers-reduced-motion', '--mute-audio', ...extra, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-4000); });
    let acc = '';
    child.stdio[4].setEncoding('utf8');
    child.stdio[4].on('data', (chunk) => {
      acc += chunk;
      let i;
      while ((i = acc.indexOf('\0')) >= 0) {
        const message = JSON.parse(acc.slice(0, i));
        acc = acc.slice(i + 1);
        const call = this.waiting.get(message.id);
        if (!call) continue;
        this.waiting.delete(message.id);
        if (message.error) call.reject(new Error(message.error.message));
        else call.resolve(message.result);
      }
    });
    child.stdio[3].on('error', () => {});
    const gone = (error) => {
      if (this.child !== child) return;
      this.child = null;
      for (const call of this.waiting.values()) call.reject(error);
      this.waiting.clear();
      console.error('[headless]', error.message, errors.trim());
    };
    child.on('error', gone);
    child.on('exit', (code) => gone(new Error(`Navigateur arrêté (code ${code})`)));
    this.child = child;
    return child;
  }

  command(method, params) {
    const child = this.start();
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      child.stdio[3].write(JSON.stringify({ id, method, params }) + '\0');
    });
  }

  async open(url) {
    const { targetId } = await this.command('Target.createTarget', { url, newWindow: true, width: 1400, height: 900 });
    return targetId;
  }

  async close(targetId) {
    if (this.child) await this.command('Target.closeTarget', { targetId }).catch(() => {});
  }

  // Fermeture demandée au navigateur, pour qu'il range ses processus et son profil ; de force sinon.
  async stop() {
    const child = this.child;
    if (!child) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const closing = this.command('Browser.close', {}).catch(() => {});
    this.child = null;
    const timer = setTimeout(() => child.kill(), 3000);
    await Promise.all([exited, Promise.race([closing, exited])]);
    clearTimeout(timer);
  }
}

module.exports = Headless;
