#!/usr/bin/env node
// robotconsole-server : démarre le démon et lui parle.
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { endpoint } = require('./paths');

const HELP = `Usage : robotconsole-server <commande>
  start                 démarre le démon (au premier plan, pour systemd)
  stop | status | list
  add <dossier>         ouvre un workspace sur le serveur
  remove <dossier>      le ferme (les terminaux continuent jusqu'à sa réouverture)
  attach <dossier>      connexion d'un PC (lancée par RobotConsole à travers ssh)
  relay login <url>     relie le serveur à un relais
  relay logout
  approve <code>        autorise le téléphone qui affiche ce code
  deny <code>`;

function connect() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(endpoint);
    socket.once('connect', () => resolve(socket));
    socket.once('error', (error) => reject(['ENOENT', 'ECONNREFUSED'].includes(error.code)
      ? new Error('Le démon n’est pas démarré (robotconsole-server start).') : error));
  });
}

async function request(message, onEvent = () => {}) {
  const socket = await connect();
  socket.write(JSON.stringify(message) + '\n');
  for await (const line of readline.createInterface({ input: socket, crlfDelay: Infinity })) {
    const reply = JSON.parse(line);
    if (!reply.done) { onEvent(reply); continue; }
    socket.end();
    if (!reply.ok) throw new Error(reply.error);
    return reply.value;
  }
  throw new Error('Le démon a fermé la connexion.');
}

// Relie l'entrée et la sortie standard au démon : le RobotConsole du PC parle à travers ssh.
async function attach(dir) {
  const socket = await connect();
  socket.write(JSON.stringify({ cmd: 'attach', dir }) + '\n');
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  await new Promise((resolve) => socket.on('close', resolve));
  process.stdin.destroy();
}

function loginHint(address) {
  const port = new URL(new URL(address).searchParams.get('redirect_uri')).port;
  console.log(`1. Sur votre PC, ouvrez un tunnel et laissez-le ouvert :\n     ssh -N -L ${port}:127.0.0.1:${port} <ce serveur>\n2. Puis ouvrez dans votre navigateur :\n     ${address}\nEn attente de l'autorisation (5 minutes)…`);
}

async function main(args) {
  const [command, first, second] = args;
  const need = (value) => { if (!value) throw new Error(HELP); return value; };
  switch (command) {
    case 'start': return require('./daemon')();
    case 'stop': await request({ cmd: 'stop' }); return console.log('Arrêt demandé.');
    case 'status': return console.log(JSON.stringify(await request({ cmd: 'status' }), null, 2));
    case 'list': {
      for (const ws of await request({ cmd: 'list' })) console.log(`${ws.root}\t${ws.name}\t${ws.shownBy}`);
      return;
    }
    case 'add': return console.log('Ouvert : ' + (await request({ cmd: 'add', dir: path.resolve(need(first)) })).root);
    case 'remove': await request({ cmd: 'remove', dir: path.resolve(need(first)) }); return console.log('Fermé.');
    case 'attach': return attach(path.resolve(need(first)));
    case 'approve': case 'deny':
      // Le code peut être saisi en deux morceaux (« 123 456 »).
      await request({ cmd: command, code: need(args.slice(1).join('')) });
      return console.log(command === 'approve' ? 'Appareil autorisé.' : 'Appareil refusé.');
    case 'relay': {
      if (first === 'logout') { await request({ cmd: 'relay-logout' }); return console.log('Serveur délié.'); }
      if (first !== 'login') throw new Error(HELP);
      const status = await request({ cmd: 'relay-login', url: need(second) }, (event) => loginHint(event.url));
      return console.log(`Serveur relié à ${status.url}.`);
    }
    default: console.log(HELP);
  }
}

main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exit(1); });
