// RobotConsole — diffusion d'un onglet navigateur vers le téléphone (local ou via le relais)
// La page tourne dans le webview du PC (donc localhost fonctionne) ; le téléphone reçoit des images JPEG
// (Page.startScreencast) et renvoie toucher, défilement et saisie (Input.*). Un seul téléphone par onglet.
const { webContents } = require('electron');

const casts = new Map(); // guestId -> cast
const ACK_TIMEOUT = 4000; // sans accusé du téléphone, on libère quand même l'image suivante

const KEYS = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};

function startCast({ hostId, guestId, width, height, dpr, mobile }, { onFrame, onEnd }) {
  const wc = webContents.fromId(guestId | 0);
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview' || wc.hostWebContents?.id !== hostId) throw new Error('Navigateur introuvable');
  const prev = casts.get(wc.id);
  prev?.stop('replaced', true); // le débogueur et le webview passent au nouveau téléphone

  const w = Math.max(240, Math.min(1920, width | 0 || 390));
  const h = Math.max(240, Math.min(2400, height | 0 || 780));
  const scale = Math.max(1, Math.min(3, Number(dpr) || 2));
  const metrics = mobile
    ? { width: w, height: h, deviceScaleFactor: scale, mobile: true }
    : { width: 1280, height: Math.min(2400, Math.round(1280 * h / w)), deviceScaleFactor: 1, mobile: false };
  const dbg = wc.debugger;
  let owned = !!prev?.owned;
  try { if (!dbg.isAttached()) { dbg.attach('1.3'); owned = true; } } catch (e) { throw new Error(`Débogueur indisponible (outils de développement ouverts ?) : ${e.message}`); }

  let stopped = false, waiting = null, waitTimer = null, frameN = 0;
  const cmd = (method, params) => dbg.sendCommand(method, params).catch(() => {});
  const ack = () => {
    clearTimeout(waitTimer);
    const sid = waiting;
    waiting = null;
    if (sid != null && !stopped) cmd('Page.screencastFrameAck', { sessionId: sid });
  };
  const onMessage = (_e, method, params) => {
    if (stopped || method !== 'Page.screencastFrame') return;
    waiting = params.sessionId;
    clearTimeout(waitTimer);
    waitTimer = setTimeout(ack, ACK_TIMEOUT);
    const m = params.metadata || {};
    onFrame({ data: params.data, w: m.deviceWidth, h: m.deviceHeight, n: ++frameN });
  };
  const onDetach = () => cast.stop('detached');
  const onGone = () => cast.stop('closed');
  dbg.on('message', onMessage);
  dbg.on('detach', onDetach);
  wc.once('destroyed', onGone);
  // Page considérée visible même si l'onglet est en arrière-plan ou la fenêtre réduite
  try { wc.incrementCapturerCount({ width: metrics.width, height: metrics.height }, false, true); } catch {}
  // La fenêtre donne au webview la taille de l'écran du téléphone (les images suivent la taille réelle du webview)
  const host = wc.hostWebContents;
  const resize = (size) => { if (host && !host.isDestroyed()) host.send('browser:cast', wc.id, size); };
  resize({ width: metrics.width, height: metrics.height });

  const begin = async () => {
    await cmd('Page.enable');
    await cmd('Emulation.setDeviceMetricsOverride', metrics);
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: mobile ? 1 : 0 });
    await cmd('Emulation.setFocusEmulationEnabled', { enabled: true }); // la saisie arrive même si la fenêtre du PC n'a pas le focus
    await cmd('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: Math.round(metrics.width * Math.min(metrics.deviceScaleFactor, 2)), maxHeight: Math.round(metrics.height * Math.min(metrics.deviceScaleFactor, 2)), everyNthFrame: 1 });
  };

  const key = (k) => {
    const code = KEYS[k];
    if (!code) return;
    cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code });
    if (k === 'Enter') cmd('Input.dispatchKeyEvent', { type: 'char', key: k, text: '\r', unmodifiedText: '\r' });
    cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
  };

  const cast = {
    wc,
    get owned() { return owned; },
    ack,
    input(ev) {
      if (stopped || !ev || typeof ev !== 'object') return;
      const x = Math.max(0, Number(ev.x) || 0), y = Math.max(0, Number(ev.y) || 0);
      switch (ev.type) {
        case 'touch': {
          const type = { down: 'touchStart', move: 'touchMove', up: 'touchEnd' }[ev.phase];
          if (!type) return;
          cmd('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
          break;
        }
        case 'click':
          cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
          cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
          cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
          break;
        case 'wheel':
          cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: Number(ev.dx) || 0, deltaY: Number(ev.dy) || 0 });
          break;
        case 'text':
          if (typeof ev.text === 'string' && ev.text) cmd('Input.insertText', { text: ev.text.slice(0, 4000) });
          break;
        case 'key': key(String(ev.key || '')); break;
        case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
        case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
        case 'reload': wc.reload(); break;
        case 'url': {
          let u;
          try { u = new URL(String(ev.url || '')); } catch { return; }
          if (['http:', 'https:'].includes(u.protocol) || u.href === 'about:blank') wc.loadURL(u.href).catch(() => {});
          break;
        }
      }
    },
    stop(reason = 'stopped', handover = false) {
      if (stopped) return;
      stopped = true;
      clearTimeout(waitTimer);
      if (casts.get(wc.id) === cast) casts.delete(wc.id);
      dbg.removeListener('message', onMessage);
      dbg.removeListener('detach', onDetach);
      wc.removeListener('destroyed', onGone);
      if (handover) { if (!wc.isDestroyed()) { try { wc.decrementCapturerCount(false, true); } catch {} } onEnd?.(reason); return; }
      resize(null);
      if (!wc.isDestroyed()) {
        try { wc.decrementCapturerCount(false, true); } catch {}
        if (dbg.isAttached()) {
          const done = Promise.all([
            dbg.sendCommand('Page.stopScreencast').catch(() => {}),
            dbg.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {}),
            dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {}),
            dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {}),
          ]);
          if (owned) done.finally(() => { try { if (dbg.isAttached()) dbg.detach(); } catch {} });
        }
      }
      onEnd?.(reason);
    },
  };
  casts.set(wc.id, cast);
  begin().catch(() => cast.stop('error'));
  return cast;
}

module.exports = { startCast };
