// Emplacements partagés par le démon et la commande robotconsole-server.
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { socketPath } = require('../main/local-socket');
const { pathKey } = require('../main/platform');

const appData = process.platform === 'win32' ? process.env.APPDATA
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const userData = path.resolve(process.env.ROBOTCONSOLE_USERDATA || path.join(appData, 'RobotConsole-Server'));

const hash = crypto.createHash('sha1').update(pathKey(userData)).digest('hex').slice(0, 12);
const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\robotconsole-server-${hash}` : socketPath(`server-${hash}`);

// Version du protocole entre le démon et le RobotConsole du PC.
const PROTOCOL = 1;

module.exports = { userData, endpoint, PROTOCOL };
