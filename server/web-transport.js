// Transport de la passerelle (tauri/web/bridge.js) pour la page affichée sur le serveur.
(() => {
  const windowId = new URLSearchParams(location.search).get('w');
  window.ROBOTCONSOLE_DEFAULT_REMOTE = 'control';
  const socket = new WebSocket(`ws://${location.host}/ws?w=${windowId}`);
  const ready = new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  // Les erreurs de la page sans écran n'ont pas d'autre endroit où apparaître que le journal du démon.
  const report = (error) => ready.then(() => socket.send(JSON.stringify({ type: 'log', text: String(error?.stack || error).slice(0, 4000) })));
  window.addEventListener('error', (event) => report(event.error || event.message));
  window.addEventListener('unhandledrejection', (event) => report(event.reason));
  window.__transport = {
    connect(onLine) { socket.onmessage = (event) => onLine(event.data); return ready; },
    // « then » sur la même promesse : l'ordre des messages est conservé.
    send: (line) => ready.then(() => socket.send(line)),
    syncUrl: (id) => `/__sync?w=${windowId}&id=${id}`,
  };
})();
