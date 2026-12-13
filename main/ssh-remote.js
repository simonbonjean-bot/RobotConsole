// Workspaces distants connus de ce PC : liste enregistrée, et commandes « robotconsole-server » lancées
// par ssh pour les créer depuis l'interface. L'ouverture elle-même est faite par la coquille Tauri.
const { execFile } = require('node:child_process');

const SERVER_BIN = '"$HOME/.local/bin/robotconsole-server"';
const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;

// Mêmes règles que tauri/src-tauri/src/remote.rs : un hôte commençant par « - » serait une option de ssh.
function checkTarget(target) {
  const value = String(target || '').trim();
  if (!value || value.startsWith('-') || /[\s:]/.test(value)) throw new Error('Serveur invalide : attendu « utilisateur@serveur ».');
  return value;
}

// « ~/projet » et « projet » partent du dossier personnel : ssh y démarre ses commandes.
function checkFolder(folder) {
  const value = String(folder || '').trim().replace(/^~\//, '');
  if (!value || value === '~' || value.startsWith('-') || /[\r\n]/.test(value)) throw new Error('Indiquez un dossier du serveur.');
  return value;
}

function run(target, command) {
  let words = ['ssh'];
  try { words = JSON.parse(process.env.ROBOTCONSOLE_SSH) || words; } catch {}
  const [program, ...before] = words;
  const args = [...before, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-T', checkTarget(target), command];
  return new Promise((resolve, reject) => {
    execFile(program, args, { windowsHide: true, timeout: 45000, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout);
    });
  });
}

/** Workspaces ouverts sur le serveur. */
async function list(target) {
  const output = await run(target, `${SERVER_BIN} list`);
  return output.split(/\r?\n/).filter(Boolean).map((line) => {
    const [root, name] = line.split('\t');
    return { root, name };
  });
}

/** Ouvre le dossier comme workspace sur le serveur ; renvoie son chemin absolu. */
async function add(target, folder, create) {
  const path = quote(checkFolder(folder));
  const output = await run(target, `${create ? `mkdir -p -- ${path} && ` : ''}${SERVER_BIN} add ${path}`).catch((error) => {
    if (!/ENOENT/.test(error.message)) throw error;
    throw new Error('Ce dossier n’existe pas sur le serveur. Cochez « Créer le dossier » pour le créer.');
  });
  const root = /^Ouvert : (.+)$/m.exec(output)?.[1].trim();
  if (!root) throw new Error(`Réponse inattendue du serveur : ${output.trim()}`);
  return root;
}

const same = (a, b) => a.target === b.target && a.folder === b.folder;

function createStore({ read, write }) {
  const all = () => (read() || []).filter((entry) => entry?.target && entry?.folder);
  return {
    list: all,
    // Le plus récemment utilisé en premier.
    save({ target, folder, name }) {
      const known = all().find((entry) => same(entry, { target, folder }));
      const entry = {
        target, folder,
        name: String(name || '').trim() || known?.name || folder.split(/[\\/]/).filter(Boolean).pop() || folder,
        used: Date.now(),
      };
      write([entry, ...all().filter((other) => !same(other, entry))]);
      return entry;
    },
    forget(entry) { write(all().filter((other) => !same(other, entry))); },
  };
}

module.exports = { checkTarget, checkFolder, list, add, createStore };
