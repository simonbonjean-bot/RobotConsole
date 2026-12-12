// Remplace « ssh » pendant les vérifications : exécute « attach » sur la machine locale.
// Utilisation : ROBOTCONSOLE_SSH='["node","chemin/server/fake-ssh.js"]'
const { spawn } = require('node:child_process');
const path = require('node:path');

const folder = /attach '(.*)'$/.exec(process.argv.at(-1))?.[1]?.replaceAll("'\\''", "'");
if (!folder) process.exit(2);
spawn(process.execPath, [path.join(__dirname, 'cli.js'), 'attach', folder], { stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 1));
