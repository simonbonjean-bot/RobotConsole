const path = require('path');
const { request } = require('./robot-say.js');
const { webUrl } = require('../shared/robot-actions');

const USAGE = {
  'open-url': 'robot-open-url "http://localhost:3000"',
  'service-logs': 'robot-service-logs --list [--root "projet"]\nrobot-service-logs "service-id" [--lines 200] [--open] [--root "projet"]',
  'task-layout': 'robot-task-layout "disposition.json" [--root "projet"]',
};

function parse(action, args, env = process.env, cwd = process.cwd()) {
  if (!USAGE[action]) throw new Error('Commande inconnue.');
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { action: 'help' };
  const message = { action, session: env.ROBOTCONSOLE_SESSION, cwd: path.resolve(cwd) };
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { words.push(...args.slice(i + 1)); break; }
    if (arg === '--root' || (action === 'service-logs' && arg === '--lines')) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`${arg} nécessite une valeur.`);
      if (arg === '--root') message.cwd = path.resolve(cwd, value);
      else {
        if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2000) throw new Error('--lines doit être compris entre 1 et 2000.');
        message.lines = Number(value);
      }
    } else if (action === 'service-logs' && ['--list', '--open'].includes(arg)) {
      message[arg.slice(2)] = true;
    } else if (arg.startsWith('--')) throw new Error(`Option inconnue : ${arg}`);
    else words.push(arg);
  }
  if (action === 'service-logs' && message.list) {
    if (words.length || message.open || message.lines !== undefined) throw new Error('--list ne prend ni service, ni --open, ni --lines.');
  } else {
    if (words.length !== 1 || !words[0].trim() || /[\x00-\x1f\x7f]/.test(words[0])) throw new Error(USAGE[action]);
    if (action === 'open-url') message.url = webUrl(words[0]);
    else if (action === 'service-logs') message.service = words[0];
    else message.file = path.resolve(cwd, words[0]);
  }
  if (!env.ROBOTCONSOLE_SESSION || !env.ROBOTCONSOLE_SPEECH_PIPE) throw new Error('Utilisez cette commande depuis un terminal intégré RobotConsole.');
  return message;
}

async function run(action) {
  const message = parse(action, process.argv.slice(2));
  if (message.action === 'help') { console.log(USAGE[action]); return; }
  const result = await request(process.env.ROBOTCONSOLE_SPEECH_PIPE, message);
  console.log(JSON.stringify(result, null, 2));
}

function main(action) {
  run(action).catch((error) => {
    console.error(`robot-${action} : ${['ENOENT', 'ECONNREFUSED'].includes(error.code) ? 'RobotConsole est fermé ou un fichier requis est introuvable.' : error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parse, main };
