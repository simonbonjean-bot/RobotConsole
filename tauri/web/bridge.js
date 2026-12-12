// Fournit à preload.js (inchangé) les objets « contextBridge » et « ipcRenderer » d'Electron, au-dessus de Tauri.
(() => {
  const { invoke, Channel } = window.__TAURI__.core;
  const { encode, decode } = window.__codec;
  const listeners = new Map(), pending = new Map();
  let next = 0;

  // Pas encore portées : les fenêtres multiples. On bloque côté page, pour que l'interface
  // ne retire pas un espace qui n'arriverait nulle part.
  const UNSUPPORTED = new Set(['win:new', 'win:detachSpace', 'win:dropSpace', 'win:sendSpaces', 'ws:open', 'ws:navigate']);
  const refuse = () => {
    const message = 'Pas encore disponible dans la version Tauri (fenêtres multiples et changement de workspace).';
    window.UI?.toast(message, { kind: 'error' });
    return new Error(message);
  };

  const post = (message) => invoke('host_send', { line: encode(message) });
  const emit = (channel, args) => { for (const listener of [...(listeners.get(channel) || [])]) listener({}, ...args); };

  const output = new Channel();
  output.onmessage = (line) => {
    const message = decode(line);
    if (message.type === 'event') emit(message.channel, message.args);
    else if (message.type === 'reply') {
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      if (message.ok) call.resolve(message.value);
      else call.reject(new Error(`Error invoking remote method '${call.channel}': ${message.error}`));
    } else if (message.type === 'closing') {
      // La fenêtre va se fermer : les sauvegardes finales de l'interface écoutent « beforeunload ».
      try { window.dispatchEvent(new Event('beforeunload')); } finally { post({ type: 'quit' }); }
    }
  };
  invoke('host_connect', { channel: output }).then(() => post({ type: 'connected' }));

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
      const id = ++next, url = `/__sync?id=${id}`, body = encode({ type: 'sync', id, channel, args });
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
