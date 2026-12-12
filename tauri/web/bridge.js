// Fournit à preload.js (inchangé) les objets « contextBridge » et « ipcRenderer » d'Electron, au-dessus de Tauri.
(() => {
  const { encode, decode } = window.__codec;
  const listeners = new Map(), pending = new Map();
  let next = 0;

  // Workspace distant et page du serveur : une seule fenêtre. On bloque côté page, pour que
  // l'interface ne retire pas un espace qui n'arriverait nulle part.
  const UNSUPPORTED = new Set(window.ROBOTCONSOLE_REMOTE || window.__transport
    ? ['win:new', 'win:detachSpace', 'win:dropSpace', 'win:sendSpaces', 'ws:open', 'ws:navigate'] : []);
  const refuse = () => {
    const message = 'Pas encore disponible avec un workspace distant (fenêtres multiples et changement de workspace).';
    window.UI?.toast(message, { kind: 'error' });
    return new Error(message);
  };

  // Tauri par défaut ; la page servie par le démon serveur fournit son propre transport (WebSocket).
  const transport = window.__transport || (() => {
    const { invoke, Channel } = window.__TAURI__.core;
    return {
      connect(onLine) {
        const channel = new Channel();
        channel.onmessage = onLine;
        return invoke('host_connect', { channel });
      },
      send: (line, local) => invoke(local ? 'local_send' : 'host_send', { line }),
      syncUrl: (id) => `/__sync?id=${id}`,
    };
  })();
  // Workspace distant : le micro et la voix sont traités sur le PC (tauri/host/voice.js).
  const LOCAL = /^(stt:|speech:voices?$)/;
  const post = (message) => transport.send(encode(message), !!window.ROBOTCONSOLE_REMOTE && LOCAL.test(message.channel || ''));

  // Le sélecteur de fichiers du PC ne voit pas le serveur : saisie d'un chemin, avec suggestions.
  async function pick({ title, defaultPath, directory }) {
    const separator = '__PLATFORM__' === 'win32' ? '\\' : '/';
    const start = defaultPath ? defaultPath.replace(/[\\/]?$/, separator) : separator;
    const answer = window.UI.prompt(title || 'Chemin sur le serveur', start, { ok: 'Choisir' });
    const input = [...document.querySelectorAll('.dlg-overlay input')].pop();
    const list = document.createElement('datalist');
    list.id = 'rc-remote-paths';
    input.after(list);
    input.setAttribute('list', list.id);
    let shown;
    const suggest = async () => {
      const folder = input.value.slice(0, Math.max(input.value.lastIndexOf('/'), input.value.lastIndexOf('\\')) + 1);
      if (!folder || folder === shown) return;
      shown = folder;
      const entries = await window.api.listDir(folder).catch(() => []);
      list.replaceChildren(...entries.filter((entry) => entry.isDir || !directory).slice(0, 200).map((entry) => new Option('', entry.path)));
    };
    input.addEventListener('input', suggest);
    suggest();
    const value = (await answer)?.trim();
    if (!value) return '';
    if (await window.api.exists(value)) return value.length > 3 ? value.replace(/[\\/]$/, '') : value;
    window.UI.toast(`Introuvable sur le serveur : ${value}`, { kind: 'error' });
    return '';
  }

  // Connexion au serveur perdue : la coquille se reconnecte puis recharge la page.
  const showDisconnected = () => {
    const banner = document.createElement('div');
    banner.textContent = 'Connexion au serveur perdue. Reconnexion…';
    banner.setAttribute('role', 'alert');
    banner.style.cssText = 'position:fixed;inset:0;z-index:100000;display:grid;place-items:center;background:rgba(14,17,23,.82);color:#c9d1d9;font:600 16px system-ui';
    document.body.appendChild(banner);
  };
  const emit = (channel, args) => { for (const listener of [...(listeners.get(channel) || [])]) listener({}, ...args); };

  const receive = (line) => {
    const message = decode(line);
    if (message.type === 'event') emit(message.channel, message.args);
    else if (message.type === 'reply') {
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      if (message.ok) call.resolve(message.value);
      else call.reject(new Error(`Error invoking remote method '${call.channel}': ${message.error}`));
    } else if (message.type === 'pick') {
      pick(message.args).then(
        (value) => post({ type: 'native', id: message.id, ok: true, value }),
        (error) => post({ type: 'native', id: message.id, ok: false, error: String(error.message || error) }),
      );
    } else if (message.type === 'disconnected') {
      for (const call of pending.values()) call.reject(new Error('Connexion au serveur perdue'));
      pending.clear();
      showDisconnected();
    } else if (message.type === 'closing') {
      // La fenêtre va se fermer : les sauvegardes finales de l'interface écoutent « beforeunload ».
      try { window.dispatchEvent(new Event('beforeunload')); } finally { post({ type: 'quit' }); }
    }
  };
  transport.connect(receive).then(() => post({ type: 'connected' }));

  const ipcRenderer = {
    send(channel, ...args) {
      if (UNSUPPORTED.has(channel)) throw refuse();
      post({ type: 'send', channel, args });
    },
    invoke(channel, ...args) {
      if (UNSUPPORTED.has(channel)) return Promise.reject(refuse());
      const id = ++next;
      return new Promise((resolve, reject) => {
        pending.set(id, { channel, resolve, reject });
        post({ type: 'invoke', id, channel, args }).catch((error) => { pending.delete(id); reject(error); });
      });
    },
    // Tauri n'a pas d'appel synchrone : une requête XMLHttpRequest synchrone en tient lieu.
    sendSync(channel, ...args) {
      const id = ++next, url = transport.syncUrl(id), body = encode({ type: 'sync', id, channel, args });
      const request = new XMLHttpRequest();
      try {
        request.open('POST', url, false);
        request.send(body);
      } catch {
        // Interdit pendant le déchargement de la page (rechargement) : envoi sans attendre la réponse.
        return navigator.sendBeacon(url, body);
      }
      return request.status === 200 ? decode(request.responseText) : false;
    },
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
      return ipcRenderer;
    },
    removeListener(channel, listener) { listeners.get(channel)?.delete(listener); return ipcRenderer; },
  };
  const contextBridge = { exposeInMainWorld: (name, value) => Object.defineProperty(window, name, { value }) };

  window.__preload = (source) => source(() => ({ contextBridge, ipcRenderer }), { platform: '__PLATFORM__' });
})();
