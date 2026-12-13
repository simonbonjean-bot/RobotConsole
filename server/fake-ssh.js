// Remplace « ssh » pendant les vérifications : exécute les commandes « robotconsole-server » sur la machine locale.
// L'hôte « injoignable » simule une connexion refusée.
// Utilisation : ROBOTCONSOLE_SSH='["node","chemin/server/fake-ssh.js"]'
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const unquote = (text) => text.replaceAll("'\\''", "'");
const command = process.argv.at(-1);
if (process.argv.at(-2) === 'injoignable') {
  console.error('ssh: connect to host injoignable port 22: Connection refused');
  process.exit(255);
}
const parsed = /^(?:mkdir -p -- '(.*)' && )?"\$HOME\/\.local\/bin\/robotconsole-server" (attach|add|list)(?: '(.*)')?$/.exec(command);
if (!parsed) process.exit(2);
const [, made, verb, folder] = parsed;
if (made) fs.mkdirSync(unquote(made), { recursive: true });
spawn(process.execPath, [path.join(__dirname, 'cli.js'), verb, ...(folder ? [unquote(folder)] : [])], { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1));
