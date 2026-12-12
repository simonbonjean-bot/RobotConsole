const fs = require('fs');
const path = require('path');
const { stripVTControlCharacters } = require('util');
const { pathKey } = require('./platform');
const { webUrl } = require('../shared/robot-actions');

const ACTIONS = ['open-url', 'service-logs', 'task-layout'];
const KINDS = ['terminal', 'editor', 'browser', 'explorer', 'services', 'tests'];

function text(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000 || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`${label} invalide.`);
  return value;
}

async function directory(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('Dossier de projet absolu requis.');
  if (!(await fs.promises.stat(root)).isDirectory()) throw new Error('Le projet doit être un dossier.');
  return root;
}

async function json(file) {
  const source = await fs.promises.readFile(file, 'utf8');
  if (Buffer.byteLength(source) > 256 * 1024) throw new Error('Configuration trop volumineuse.');
  return JSON.parse(source);
}

function fields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) throw new Error(`${label} : champs non pris en charge.`);
}

class RobotActions {
  constructor({ ptyHost, deliver }) {
    this.ptyHost = ptyHost;
    this.deliver = deliver;
  }

  async services(root) {
    await directory(root);
    const config = await json(path.join(root, '.robot', 'services.json'));
    if (!config || !Array.isArray(config.services)) throw new Error('services.json doit contenir un tableau services.');
    const ids = new Set();
    const definitions = config.services.map((service, i) => {
      if (!service || typeof service !== 'object' || Array.isArray(service)) throw new Error('Service invalide.');
      const id = text(service.id || `svc${i + 1}`, 'Identifiant du service');
      if (ids.has(id)) throw new Error(`Identifiant de service en double : ${id}`);
      ids.add(id);
      return { id, name: typeof service.name === 'string' ? service.name : id };
    });
    if (!definitions.length) return [];
    const sessions = (await this.ptyHost.sessions()).filter((session) => session.scope === `svc:${pathKey(root)}`);
    return definitions.map((service) => {
      const session = sessions.filter((entry) => entry.id.split('|')[1] === service.id).sort((a, b) => b.started - a.started)[0];
      return { ...service, state: session ? (session.alive ? 'running' : (session.exitCode === 0 ? 'exited' : 'crashed')) : 'stopped',
        sessionId: session?.id, exitCode: session?.exitCode };
    });
  }

  async logs(root, service, lines = 200) {
    text(service, 'Service');
    if (!Number.isInteger(lines) || lines < 1 || lines > 2000) throw new Error('Nombre de lignes invalide (1 à 2000).');
    const services = await this.services(root);
    const matches = services.some((entry) => entry.id === service) ? services.filter((entry) => entry.id === service) : services.filter((entry) => entry.name === service);
    if (matches.length !== 1) throw new Error(matches.length ? 'Nom ambigu : utilisez l’identifiant du service.' : 'Service introuvable.');
    const selected = matches[0];
    if (!selected.sessionId) throw new Error('Aucun journal disponible : le service n’a pas de session conservée. Il ne sera pas démarré automatiquement.');
    const replay = await this.ptyHost.attach(selected.sessionId);
    if (!replay?.found || typeof replay.data !== 'string') throw new Error('Session du service introuvable ou journal indisponible.');
    const plain = stripVTControlCharacters(replay.data).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const bounded = plain.slice(-256 * 1024);
    const all = bounded.replace(/\n$/, '').split('\n');
    return { root, serviceId: selected.id, name: selected.name, state: selected.state, exitCode: replay.exitCode,
      lines, text: all.slice(-lines).join('\n'), truncated: plain.length > bounded.length || all.length > lines };
  }

  async layout(file, root) {
    await directory(root);
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Fichier de disposition absolu requis.');
    const config = await json(file);
    fields(config, ['name', 'tabs', 'activeTab'], 'Disposition');
    if (config.name !== undefined) text(config.name, 'Nom de la disposition');
    if (!Array.isArray(config.tabs) || !config.tabs.length || config.tabs.length > 32) throw new Error('Une disposition contient de 1 à 32 onglets.');
    const activeTab = config.activeTab ?? 0;
    if (!Number.isInteger(activeTab) || activeTab < 0 || activeTab >= config.tabs.length) throw new Error('Onglet actif invalide.');
    const tabs = [];
    for (const tab of config.tabs) {
      fields(tab, ['kind', 'title', 'file', 'url', 'cwd', 'root'], 'Onglet');
      if (!KINDS.includes(tab.kind)) throw new Error(`Type d’onglet non pris en charge : ${tab.kind}`);
      const allowed = { editor: 'file', browser: 'url', terminal: 'cwd' };
      const location = allowed[tab.kind] || 'root';
      if (['file', 'url', 'cwd', 'root'].some((key) => key !== location && tab[key] !== undefined)) throw new Error('Emplacement incompatible avec le type d’onglet.');
      const spec = { kind: tab.kind };
      if (tab.title !== undefined) spec.title = text(tab.title, 'Titre');
      if (tab.kind === 'browser') spec.url = webUrl(tab.url);
      else if (tab.kind === 'editor') {
        spec.file = path.resolve(root, text(tab.file, 'Fichier'));
        if (!(await fs.promises.stat(spec.file)).isFile()) throw new Error('Le chemin de l’éditeur doit désigner un fichier.');
        await fs.promises.access(spec.file, fs.constants.R_OK);
      } else {
        if (tab[location] !== undefined) text(tab[location], 'Dossier');
        spec[location] = await directory(path.resolve(root, tab[location] || '.'));
        if (tab.kind === 'services') spec.autostart = false;
        if (tab.kind === 'tests') spec.watch = false;
      }
      tabs.push(spec);
    }
    return { action: 'task-layout', name: config.name, tabs, activeTab };
  }

  async handle(target, message) {
    if (message.action === 'open-url') return this.deliver(target, { action: 'open-url', url: webUrl(message.url) });
    const root = await directory(message.cwd);
    if (message.action === 'task-layout') return this.deliver(target, await this.layout(message.file, root));
    if (message.action !== 'service-logs') throw new Error('Action inconnue.');
    if (message.list === true) {
      if (message.service !== undefined || message.open || message.lines !== undefined) throw new Error('Options incompatibles avec la liste des services.');
      return { services: await this.services(root) };
    }
    const logs = await this.logs(root, message.service, message.lines ?? 200);
    if (message.open === true) await this.deliver(target, { action: 'service-logs', ...logs });
    return logs;
  }
}

module.exports = { RobotActions, ACTIONS };
