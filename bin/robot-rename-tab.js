#!/usr/bin/env node
const { request } = require('./robot-say.js');

function parse(args, env = process.env) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { action: 'help' };
  const titles = args[0] === '--' ? args.slice(1) : args;
  if (titles.length !== 1 || !titles[0].trim() || titles[0].length > 4000 ||
    /[\x00-\x1f\x7f]/.test(titles[0]) || (args[0] !== '--' && titles[0].startsWith('--'))) {
    throw new Error('Indiquez un titre de 1 à 4000 caractères sans caractère de contrôle : robot-rename-tab "Titre"');
  }
  if (!env.ROBOTCONSOLE_SESSION || !env.ROBOTCONSOLE_SPEECH_PIPE) {
    throw new Error('Utilisez robot-rename-tab depuis un terminal intégré RobotConsole.');
  }
  return { action: 'rename-tab', session: env.ROBOTCONSOLE_SESSION, title: titles[0] };
}

async function main() {
  const message = parse(process.argv.slice(2));
  if (message.action === 'help') {
    console.log('robot-rename-tab "Titre"\nrobot-rename-tab -- "--titre"\n\nRenomme et mémorise le titre de l’onglet du terminal courant dans RobotConsole.');
    return;
  }
  await request(process.env.ROBOTCONSOLE_SPEECH_PIPE, message);
}

if (require.main === module) main().catch((error) => {
  console.error(`robot-rename-tab : ${['ENOENT', 'ECONNREFUSED'].includes(error.code) ? 'RobotConsole est fermé ou le profil est incorrect.' : error.message}`);
  process.exitCode = 1;
});

module.exports = { parse };
