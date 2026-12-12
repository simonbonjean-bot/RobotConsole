// Corbeille sur un serveur Linux (spécification freedesktop.org), sans dépendre d'un bureau.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function trash(file) {
  const base = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Trash');
  const files = path.join(base, 'files'), info = path.join(base, 'info');
  await fs.promises.mkdir(files, { recursive: true });
  await fs.promises.mkdir(info, { recursive: true });
  const source = path.resolve(file);
  await fs.promises.lstat(source);
  const parsed = path.parse(source);
  let name = parsed.base, record;
  // La fiche est créée en premier, en exclusivité : elle réserve le nom.
  for (let i = 2; ; i++) {
    record = path.join(info, name + '.trashinfo');
    const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19);
    try {
      await fs.promises.writeFile(record, `[Trash Info]\nPath=${encodeURI(source)}\nDeletionDate=${date}\n`, { flag: 'wx' });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      name = `${parsed.name}.${i}${parsed.ext}`;
    }
  }
  const target = path.join(files, name);
  try {
    try { await fs.promises.rename(source, target); }
    catch (error) {
      if (error.code !== 'EXDEV') throw error;
      // Autre système de fichiers : copie complète avant de retirer l'original.
      await fs.promises.cp(source, target, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      await fs.promises.rm(source, { recursive: true });
    }
  } catch (error) {
    await fs.promises.rm(record, { force: true });
    throw error;
  }
}

module.exports = trash;
