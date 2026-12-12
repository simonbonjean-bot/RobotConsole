// RobotConsole — page mobile d'accès à distance (téléphone / tablette)
// Robots ouverts → onglets → terminal (xterm) ou aperçu interactif selon le type d'onglet.
(() => {
  const EN = !/^fr\b/i.test(navigator.language || '');
  const T = (fr, en) => (EN ? en : fr);
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  function tabIcon(item) {
    const icon = h('span', 'tabicon');
    if (typeof item.iconImage === 'string' && item.iconImage.startsWith('data:image/svg+xml;')) {
      const img = h('img');
      img.src = item.iconImage;
      img.alt = '';
      icon.appendChild(img);
    } else icon.textContent = item.icon || (item.kind === 'terminal' ? '>_' : '•');
    return icon;
  }

  const view = $('#view'), tabsEl = $('#tabs'), titleEl = $('#title'), backBtn = $('#back'), connEl = $('#conn');
  let ws = null, robots = [], route = parseRoute(), reqSeq = 0, gotList = false;
  const pending = new Map(); // req -> callback
  let term = null; // terminal affiché : { id, xterm, mode }
  let watching = null; // onglet dont on reçoit l'aperçu
  let sheetLog = null; // journal ouvert en plein écran : { id, xterm }
  const speechPanel = h('aside', 'speech-panel hidden');
  view.before(speechPanel);
  const liveSpeech = new Map();
  let speechRobot = null, historyVersion = 0, speechCursor = null, speechCount = 0;

  const speechKey = (r) => `${r.wcId}:${r.key}`;
  function updateSpeechBubbles() {
    for (const el of document.querySelectorAll('[data-speech-key]')) {
      const message = liveSpeech.get(el.dataset.speechKey);
      el.textContent = message?.text || '';
      el.classList.toggle('hidden', !message);
    }
  }
  function showSpeech(m) {
    if (!robots.some((r) => r.wcId === m.wcId && r.key === m.key) || typeof m.entry?.text !== 'string') return;
    const key = speechKey(m), message = { text: m.entry.text };
    liveSpeech.set(key, message);
    updateSpeechBubbles();
    const duration = Math.min(15000, Math.max(1000, Number(m.duration) || 2600));
    setTimeout(() => {
      if (liveSpeech.get(key) !== message) return;
      liveSpeech.delete(key);
      updateSpeechBubbles();
    }, duration);
    if (speechRobot && speechKey(speechRobot) === key) loadSpeechHistory();
  }
  function loadSpeechHistory(older = false) {
    if (!speechRobot) return;
    const version = ++historyVersion;
    const body = $('.speech-history', speechPanel);
    const more = $('.speech-older', speechPanel), refresh = $('.speech-refresh', speechPanel);
    const status = $('.speech-status', speechPanel);
    more.disabled = refresh.disabled = true;
    status.setAttribute('role', 'status');
    status.textContent = T('Chargement des messages…', 'Loading messages…');
    const finish = (result) => {
      if (version !== historyVersion) return;
      more.disabled = refresh.disabled = false;
      if (result.error) {
        status.textContent = result.error;
        status.setAttribute('role', 'alert');
        return;
      }
      status.textContent = '';
      body.classList.remove('error');
      if (!older) { body.innerHTML = ''; speechCount = 0; }
      const entries = result.entries || [];
      if (!speechCount) body.innerHTML = '';
      for (const entry of [...entries].reverse()) {
        const item = h('div', 'speech-entry');
        const meta = h('small');
        meta.textContent = `${new Date(entry.at).toLocaleString()} · ${entry.source || 'app'}`;
        const text = h('div');
        text.textContent = entry.text;
        item.append(meta, text);
        body.appendChild(item);
      }
      speechCount += entries.length;
      speechCursor = result.nextCursor;
      if (!speechCount && !speechCursor) body.textContent = T('Aucun message pour ce robot.', 'No messages for this robot.');
      more.hidden = !speechCursor;
    };
    if (ws?.readyState !== 1) return finish({ error: T('Connexion interrompue', 'Disconnected') });
    const req = ++reqSeq;
    const timer = setTimeout(() => {
      pending.delete(req);
      finish({ error: T('Pas de réponse', 'No response') });
    }, 10000);
    pending.set(req, (result) => { clearTimeout(timer); finish(result); });
    send({ t: 'speechHistory', wcId: speechRobot.wcId, key: speechRobot.key, cursor: older ? speechCursor : null, req });
  }
  function renderSpeech(r, force) {
    for (const key of liveSpeech.keys()) if (!robots.some((robot) => speechKey(robot) === key)) liveSpeech.delete(key);
    if (!r) {
      speechRobot = null;
      historyVersion++;
      speechPanel.innerHTML = '';
      speechPanel.classList.add('hidden');
      return;
    }
    if (speechRobot && speechKey(speechRobot) === speechKey(r)) {
      if (force) loadSpeechHistory();
      return;
    }
    speechRobot = r;
    speechCursor = null;
    speechCount = 0;
    speechPanel.innerHTML = '';
    speechPanel.classList.remove('hidden');
    const bubble = h('div', 'robot-message hidden');
    bubble.dataset.speechKey = speechKey(r);
    bubble.setAttribute('role', 'status');
    const details = h('details', 'speech-details');
    const summary = h('summary');
    summary.textContent = T('Messages du robot', 'Robot messages');
    const refresh = h('button', 'btn small speech-refresh');
    refresh.textContent = T('Actualiser', 'Refresh');
    refresh.addEventListener('click', () => loadSpeechHistory());
    const older = h('button', 'btn small speech-older');
    older.textContent = T('Messages plus anciens', 'Older messages');
    older.hidden = true;
    older.addEventListener('click', () => loadSpeechHistory(true));
    const status = h('div', 'speech-status');
    status.setAttribute('role', 'status');
    details.append(summary, refresh, h('div', 'speech-history'), older, status);
    speechPanel.append(bubble, details);
    updateSpeechBubbles();
    loadSpeechHistory();
  }

  // ---------- Connexion ----------
  function connect() {
    if (ws && ws.readyState <= 1) return;
    // Via le relais, la page reçoit un transport chiffré à la place du WebSocket local
    ws = window.RCTransport ? window.RCTransport() : new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { connEl.classList.add('on'); lastView = null; send({ t: 'list' }); render(true); };
    ws.onclose = (e) => {
      connEl.classList.remove('on');
      for (const cb of pending.values()) cb({ error: T('Connexion perdue', 'Connection lost') });
      pending.clear();
      if (e.code === 4003) { view.innerHTML = `<div class="empty">${T('Jeton changé : rescannez le QR code dans RobotConsole.', 'Token changed: scan the QR code again in RobotConsole.')}</div>`; return; }
      setTimeout(connect, 1500);
    };
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } onMessage(m); };
  }
  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  function action(robot, tabId, act, args = {}) {
    return new Promise((resolve) => {
      if (ws?.readyState !== 1) { resolve({ error: T('Non connecté', 'Not connected') }); return; }
      const req = ++reqSeq;
      const timer = setTimeout(() => {
        pending.delete(req);
        resolve({ error: T('Pas de réponse', 'No response') });
      }, 65000);
      pending.set(req, (result) => { clearTimeout(timer); resolve(result); });
      send({ t: 'action', wcId: robot.wcId, tabId, action: act, args, req });
    });
  }

  function onMessage(m) {
    switch (m.t) {
      case 'robots': robots = m.robots || []; gotList = true; render(); break;
      case 'speech': showSpeech(m); break;
      case 'sttPartial': case 'sttProgress': case 'sttFinal': voiceMessage(m); break;
      case 'speechChanged':
        liveSpeech.delete(speechKey(m));
        updateSpeechBubbles();
        if (speechRobot && speechKey(speechRobot) === speechKey(m)) loadSpeechHistory();
        break;
      case 'attached':
        if (term?.id === m.id) attachedTerm(term, m);
        if (sheetLog?.id === m.id) replayInto(sheetLog, m);
        if (m.denied) toast(T('Accès refusé', 'Access denied'), true);
        break;
      case 'data':
        if (term?.id === m.id) mirrorData(term, m);
        if (sheetLog?.id === m.id) writeLive(sheetLog, m.data);
        break;
      case 'resized':
        if (term?.id === m.id) requestTermSnapshot(term);
        if (sheetLog?.id === m.id) resizeLive(sheetLog, m.cols, m.rows);
        break;
      case 'exit':
        if (term?.id === m.id) {
          if (m.revoked) {
            term.failed = true;
            term.xterm.options.disableStdin = true;
            toast(T('Accès retiré', 'Access revoked'), true);
          } else requestTermSnapshot(term);
        }
        break;
      case 'snapshot':
        if (watching && watching.wcId === m.wcId && watching.tabId === m.tabId) renderSnapshot(m.snap);
        break;
      case 'castStart': case 'castEnd': case 'castFrame': onCast(m); break;
      case 'actionResult': {
        const cb = pending.get(m.req);
        pending.delete(m.req);
        cb?.(m.result || {});
        break;
      }
    }
  }

  // ---------- Navigation : #/r/<robot>/<onglet> (le lien / QR code d'un robot ouvre directement ses onglets) ----------
  function parseRoute() {
    const [r, key, tabId] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    return r === 'r' && key ? { key, tabId: tabId || null } : { key: null, tabId: null };
  }
  function go(key, tabId) {
    location.hash = key == null ? '' : `/r/${encodeURIComponent(key)}${tabId ? '/' + encodeURIComponent(tabId) : ''}`;
  }
  addEventListener('hashchange', () => { route = parseRoute(); render(true); });
  backBtn.addEventListener('click', () => { if (route.key) go(null); });
  const curRobot = () => robots.find((r) => r.key === route.key);

  // ---------- Icône de l'onglet / de l'écran d'accueil : le robot affiché ----------
  const APP_ICON = '/icon.png';
  const iconCache = new Map();
  let iconFor = '';
  function setIcon(svg, name) {
    document.title = name ? `${name} · RobotConsole` : 'RobotConsole';
    const key = svg || '';
    if (key === iconFor) return;
    iconFor = key;
    if (!svg) return applyIcon(APP_ICON);
    if (iconCache.has(svg)) return applyIcon(iconCache.get(svg));
    let src = svg.includes('xmlns=') ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 180;
        const g = c.getContext('2d');
        g.fillStyle = '#0e1117';
        g.beginPath(); g.roundRect ? g.roundRect(0, 0, 180, 180, 36) : g.rect(0, 0, 180, 180); g.fill();
        g.drawImage(img, 14, 14, 152, 152);
        const url = c.toDataURL('image/png');
        iconCache.set(svg, url);
        if (iconFor === key) applyIcon(url);
      } catch { applyIcon('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src)); }
    };
    img.onerror = () => applyIcon(APP_ICON);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
  }
  function applyIcon(href) {
    for (const rel of ['icon', 'apple-touch-icon']) {
      let l = document.querySelector(`link[rel="${rel}"]`);
      if (!l) { l = document.createElement('link'); l.rel = rel; document.head.appendChild(l); }
      l.href = href;
    }
  }

  // ---------- Rendu ----------
  let shown = ''; // ce qui est affiché (évite de tout reconstruire à chaque mise à jour)
  // Indique au PC quel robot est affiché ici (son robot montre qu'il est utilisé sur un autre appareil)
  let lastView = null;
  function reportView() {
    const r = document.visibilityState === 'hidden' ? null : curRobot();
    const v = r ? `${r.wcId}:${r.key}` : '';
    if (v === lastView || ws?.readyState !== 1) return;
    lastView = v;
    send(r ? { t: 'view', wcId: r.wcId, key: r.key } : { t: 'view', key: null });
  }
  document.addEventListener('visibilitychange', reportView);
  function render(force) {
    reportView();
    const r = curRobot();
    renderSpeech(r, force);
    if (!route.key || !r) {
      closeTerm(); unwatch();
      backBtn.classList.toggle('hidden', !route.key);
      tabsEl.classList.add('hidden');
      titleEl.textContent = 'RobotConsole';
      titleEl.classList.remove('editable');
      setIcon(null);
      shown = 'list';
      // Lien d'un robot qui n'est (plus) ouvert à distance
      if (route.key && gotList) { view.innerHTML = `<div class="empty"><div style="font-size:48px">🔒</div>${T('Ce robot n\'est pas ouvert à distance.<br><small>Dans RobotConsole : clic sur le robot → 📡 Partage.</small>', 'This robot is not open for remote access.<br><small>In RobotConsole: click the robot → 📡 Sharing.</small>')}</div>`; return; }
      return renderList();
    }
    setIcon(r.svg, r.name);
    backBtn.classList.remove('hidden');
    titleEl.innerHTML = `<span class="mini">${r.svg || ''}</span><span class="tname">${esc(r.name)}</span>${r.mode === 'control' ? '<span class="tedit" aria-hidden="true">✎</span>' : ''}<span class="pill ${r.mode}">${r.mode === 'control' ? T('contrôle', 'control') : T('lecture', 'read-only')}</span>`;
    titleEl.classList.toggle('editable', r.mode === 'control');
    renderTabs(r);
    const tab = r.tabs.find((t) => t.id === route.tabId) || r.tabs.find((t) => t.active) || r.tabs[0];
    if (!tab) { closeTerm(); unwatch(); shown = ''; view.innerHTML = `<div class="empty">${T('Aucun onglet', 'No tabs')}</div>`; return; }
    const sig = `${r.key}/${tab.id}/${tab.sessionId || ''}/${r.mode}`;
    if (!force && sig === shown) return;
    shown = sig;
    if (tab.kind === 'terminal') { unwatch(); openTerm(r, tab); }
    else { closeTerm(); openSnapshot(r, tab); }
  }

  function renderList() {
    view.innerHTML = '';
    if (!robots.length) {
      view.innerHTML = `<div class="empty"><div style="font-size:48px">📡</div>${ws?.readyState === 1
        ? T('Aucun robot ouvert.<br><small>Dans RobotConsole : clic sur un robot → 📡 Partage.</small>', 'No open robot.<br><small>In RobotConsole: click a robot → 📡 Sharing.</small>')
        : T('Connexion…', 'Connecting…')}</div>`;
      return;
    }
    const groups = new Map();
    for (const r of robots) {
      const key = r.workspace?.root || '';
      if (!groups.has(key)) groups.set(key, { key, name: r.workspace?.name || T('Sans workspace', 'No workspace'), svg: r.workspace?.svg, robots: [] });
      groups.get(key).robots.push(r);
    }
    const compare = (a, b) => a.localeCompare(b, EN ? 'en' : 'fr', { numeric: true, sensitivity: 'base' });
    const sorted = [...groups.values()].sort((a, b) => {
      if (!a.key !== !b.key) return a.key ? -1 : 1;
      return compare(a.name, b.name) || compare(a.key, b.key);
    });
    for (const group of sorted) {
      const section = h('section', 'workspace-group');
      const heading = h('h2', 'workspace-title');
      if (group.key && group.svg) {
        const bot = h('span', 'robot workspace-robot', group.svg);
        bot.setAttribute('aria-hidden', 'true');
        heading.appendChild(bot);
      }
      const name = h('span', 'workspace-name');
      name.textContent = group.name;
      heading.appendChild(name);
      const grid = h('div', 'robots');
      for (const r of group.robots) {
        const c = h('div', 'rcard');
        c.innerHTML = `<div class="robot${r.body ? ' body' : ''}">${r.body || r.svg || ''}</div><b>${esc(r.name)}</b><small>${r.tabs.length} ${T('onglet(s)', 'tab(s)')}</small><span class="pill ${r.mode}">${r.mode === 'control' ? T('contrôle', 'control') : T('lecture seule', 'read-only')}</span>`;
        const bubble = h('div', 'robot-message hidden');
        bubble.dataset.speechKey = speechKey(r);
        bubble.setAttribute('role', 'status');
        c.appendChild(bubble);
        c.addEventListener('click', () => go(r.key));
        grid.appendChild(c);
      }
      section.append(heading, grid);
      view.appendChild(section);
    }
    updateSpeechBubbles();
  }

  function renderTabs(r) {
    tabsEl.classList.remove('hidden');
    const cur = route.tabId || (r.tabs.find((t) => t.active) || r.tabs[0])?.id;
    tabsEl.innerHTML = '';
    for (const t of r.tabs) {
      const b = h('button', 'tabbtn' + (t.id === cur ? ' on' : '') + (t.exited ? ' exited' : ''));
      b.append(tabIcon(t), h('span', 't', esc(t.title)));
      b.addEventListener('click', (e) => {
        if (b.longPressed) { e.preventDefault(); b.longPressed = false; return; }
        go(r.key, t.id);
      });
      if (r.mode === 'control') onLongPress(b, () => tabMenu(r, t));
      tabsEl.appendChild(b);
      if (r.mode === 'control') {
        const close = h('button', 'tabclose', '×');
        close.setAttribute('aria-label', T(`Fermer ${t.title}`, `Close ${t.title}`));
        close.addEventListener('click', async () => {
          if (!confirm(T(`Fermer « ${t.title} » sur le PC ?`, `Close "${t.title}" on the PC?`))) return;
          const result = await action(r, t.id, 'tab:close');
          if (result.error) toast(result.error, true);
        });
        tabsEl.appendChild(close);
      }
      if (t.id === cur) requestAnimationFrame(() => b.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
    }
    if (r.mode === 'control' && (r.kinds?.length || r.models?.length)) {
      const select = h('select', 'btn small tabadd');
      select.setAttribute('aria-label', T('Nouvel onglet : choisir un type', 'New tab: choose a type'));
      const placeholder = h('option');
      placeholder.textContent = T('+ Nouvel onglet…', '+ New tab…');
      placeholder.value = '';
      select.appendChild(placeholder);
      const types = h('optgroup');
      types.label = T('Types d’onglets', 'Tab types');
      for (const kind of r.kinds || []) {
        const option = h('option');
        option.value = kind.id;
        option.textContent = `${kind.icon || ''} ${kind.label}`;
        types.appendChild(option);
      }
      if (types.children.length) select.appendChild(types);
      const models = h('optgroup');
      models.label = T('Modèles', 'Templates');
      for (const [index, model] of (r.models || []).entries()) {
        const option = h('option');
        option.value = `model:${index}`;
        option.textContent = `${model.iconImage ? '' : model.icon || ''} ${model.name}${model.fromWs ? ' · workspace' : ''}`;
        models.appendChild(option);
      }
      if (models.children.length) select.appendChild(models);
      select.addEventListener('change', async () => {
        const model = select.value.startsWith('model:') ? r.models?.[Number(select.value.slice(6))] : null;
        const kind = model || r.kinds?.find((k) => k.id === select.value);
        select.value = '';
        if (!kind) return;
        const args = model ? { robotKey: r.key, modelId: model.id, fromWs: !!model.fromWs } : { robotKey: r.key, kind: kind.id };
        if (kind.needsRoot) {
          args.root = r.workspace?.root || prompt(T('Chemin du dossier sur le PC', 'Folder path on the PC'));
          if (!args.root?.trim()) return;
        }
        if (kind.needsFile) {
          args.file = prompt(T('Chemin du fichier sur le PC', 'File path on the PC'));
          if (!args.file?.trim()) return;
        }
        select.disabled = true;
        const result = await action(r, '', 'tab:create', args);
        select.disabled = false;
        if (result.error) toast(result.error, true);
        else if (result.tabId) go(r.key, result.tabId);
      });
      tabsEl.appendChild(select);
    }
  }

  // ---------- Appui long sur un onglet : renommer, icône, déplacer, fermer ----------
  const LONG_PRESS_MS = 500;
  function onLongPress(el, fn) {
    let timer = null, x = 0, y = 0;
    const cancel = () => { clearTimeout(timer); timer = null; };
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      x = e.clientX; y = e.clientY;
      cancel();
      timer = setTimeout(() => { timer = null; el.longPressed = true; navigator.vibrate?.(15); fn(); }, LONG_PRESS_MS);
    });
    el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel(); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, cancel);
    // Android et souris : le menu contextuel natif devient notre menu
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (el.longPressed) return;
      cancel();
      el.longPressed = true;
      fn();
    });
  }

  // Feuille d'actions en bas de l'écran ; items : { label, icon, danger, action } ou { title }
  function actionSheet(title, items) {
    document.querySelector('.asheet-layer')?.remove();
    const layer = h('div', 'asheet-layer');
    const panel = h('div', 'asheet');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', title);
    const head = h('div', 'asheet-title');
    head.textContent = title;
    panel.appendChild(head);
    const close = () => { layer.remove(); for (const b of tabsEl.querySelectorAll('.tabbtn')) b.longPressed = false; };
    for (const it of items) {
      if (it.title) { const s = h('div', 'asheet-sub'); s.textContent = it.title; panel.appendChild(s); continue; }
      const b = h('button', 'asheet-item' + (it.danger ? ' danger' : '') + (it.current ? ' current' : ''));
      const ic = h('span', 'asheet-icon');
      ic.textContent = it.icon || '';
      const lb = h('span', 'asheet-label');
      lb.textContent = it.label;
      b.append(ic, lb);
      b.disabled = !!it.disabled;
      b.addEventListener('click', () => { close(); it.action?.(); });
      panel.appendChild(b);
    }
    const cancel = h('button', 'asheet-item asheet-cancel', T('Annuler', 'Cancel'));
    cancel.addEventListener('click', close);
    panel.appendChild(cancel);
    layer.addEventListener('click', (e) => { if (e.target === layer) close(); });
    layer.appendChild(panel);
    document.body.appendChild(layer);
    return close;
  }

  // ---------- Nom et apparence du robot (ouvert en contrôle) ----------
  const freshRobot = (r) => robots.find((x) => x.wcId === r.wcId && x.key === r.key) || null;
  titleEl.addEventListener('click', () => {
    const r = curRobot();
    if (!r || r.mode !== 'control' || !route.key) return;
    actionSheet(r.name, [
      { label: T('Renommer…', 'Rename…'), icon: '✎', action: async () => {
        const v = prompt(T('Nom du robot (vide : nom automatique)', 'Robot name (empty: automatic name)'), r.name);
        if (v == null) return;
        const res = await action(r, '', 'robot:rename', { robotKey: r.key, name: v.trim() });
        if (res.error) toast(res.error, true); else toast(T(`Renommé en « ${res.name} »`, `Renamed to "${res.name}"`));
      } },
      { label: T('Changer l’apparence…', 'Change appearance…'), icon: '🎨', action: () => lookPicker(r) },
    ]);
  });
  function lookPicker(r) {
    const s = sheet(T(`Apparence de « ${r.name} »`, `Appearance of "${r.name}"`));
    const help = h('div', 'look-help', T('Touchez un robot pour l’adopter. L’icône choisie sur le PC est conservée.', 'Tap a robot to adopt it. The icon chosen on the PC is kept.'));
    const grid = h('div', 'look-grid');
    const foot = h('div', 'look-foot');
    const more = h('button', 'btn', T('🎲 Autres robots', '🎲 More robots'));
    foot.appendChild(more);
    s.body.append(help, grid, foot);
    let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      more.disabled = true;
      grid.innerHTML = `<div class="empty">${T('Chargement…', 'Loading…')}</div>`;
      const robot = freshRobot(r);
      const res = robot ? await action(robot, '', 'robot:looks', { robotKey: robot.key }) : { error: T('Robot introuvable', 'Robot not found') };
      busy = false;
      more.disabled = false;
      grid.innerHTML = '';
      if (res.error) { grid.appendChild(h('div', 'empty', esc(res.error))); return; }
      for (const look of res.looks || []) {
        const cell = h('button', 'look-cell' + (look.current ? ' current' : ''));
        cell.innerHTML = `<div class="robot">${look.svg}</div>`;
        const name = h('span', 'look-name');
        name.textContent = look.current ? T(`${look.name} (actuel)`, `${look.name} (current)`) : look.name;
        cell.appendChild(name);
        cell.addEventListener('click', async () => {
          if (look.current || busy) return;
          busy = true;
          for (const b of grid.querySelectorAll('button')) b.disabled = true;
          const target = freshRobot(r);
          const out = target ? await action(target, '', 'robot:look', { robotKey: target.key, seed: look.seed }) : { error: T('Robot introuvable', 'Robot not found') };
          busy = false;
          if (out.error) { toast(out.error, true); for (const b of grid.querySelectorAll('button')) b.disabled = false; return; }
          toast(T(`Salut, je suis ${look.name} !`, `Hi, I'm ${look.name}!`));
          history.back();
        });
        grid.appendChild(cell);
      }
    };
    more.addEventListener('click', load);
    load();
  }

  async function tabEdit(r, t, act, args, ok) {
    const result = await action(r, t.id, act, args);
    if (result.error) toast(result.error, true);
    else if (ok) toast(ok);
    return result;
  }

  function tabMenu(r, t) {
    // Données fraîches : la liste a pu changer depuis l'affichage
    const robot = robots.find((x) => x.wcId === r.wcId && x.key === r.key) || r;
    const tab = robot.tabs.find((x) => x.id === t.id);
    if (!tab || robot.mode !== 'control') return;
    const zones = robots.filter((x) => x.wcId === robot.wcId && x.key !== robot.key && x.mode === 'control');
    actionSheet(tab.title, [
      { label: T('Renommer…', 'Rename…'), icon: '✎', action: () => {
        const v = prompt(T('Nom de l’onglet (vide : nom automatique)', 'Tab name (empty: automatic name)'), tab.title);
        if (v == null) return;
        tabEdit(robot, tab, 'tab:rename', { title: v.trim() });
      } },
      { label: T('Changer l’emoji…', 'Change emoji…'), icon: tab.iconImage ? '🏷' : tab.icon || '🏷', action: () => emojiPicker(robot, tab) },
      { label: T('Icône par défaut', 'Default icon'), icon: '↺', action: () => tabEdit(robot, tab, 'tab:icon', { icon: '' }) },
      ...(zones.length ? [
        { title: T('Déplacer vers la zone', 'Move to zone') },
        ...zones.map((z) => ({ label: z.name, icon: '↦', action: () => tabEdit(robot, tab, 'tab:move', { robotKey: z.key }, T(`Déplacé vers « ${z.name} »`, `Moved to "${z.name}"`)) })),
      ] : []),
      { title: '' },
      { label: T('Fermer l’onglet', 'Close tab'), icon: '✕', danger: true, action: async () => {
        if (!confirm(T(`Fermer « ${tab.title} » sur le PC ?`, `Close "${tab.title}" on the PC?`))) return;
        tabEdit(robot, tab, 'tab:close', {});
      } },
    ]);
  }

  const EMOJIS = ['🤖', '🧠', '💻', '🖥', '⚙️', '🛠', '🔧', '🐛', '🧪', '✅', '🚀', '📦', '🗄', '🐳', '🌐', '🔥', '⚡', '📝', '📊', '📈', '🔍', '🔒', '🔑', '💬', '📡', '🎨', '🧩', '📁', '🗂', '⭐', '❤️', '🟢', '🟡', '🔴', '🔵', '🟣', '1️⃣', '2️⃣', '3️⃣', '🅰️'];
  function emojiPicker(r, t) {
    document.querySelector('.asheet-layer')?.remove();
    const layer = h('div', 'asheet-layer');
    const panel = h('div', 'asheet');
    const head = h('div', 'asheet-title');
    head.textContent = T(`Emoji de « ${t.title} »`, `Emoji for "${t.title}"`);
    const grid = h('div', 'emoji-grid');
    const close = () => layer.remove();
    const pick = (icon) => { close(); tabEdit(r, t, 'tab:icon', { icon }); };
    for (const e of EMOJIS) {
      const b = h('button', 'emoji-btn' + (t.icon === e ? ' on' : ''));
      b.textContent = e;
      b.addEventListener('click', () => pick(e));
      grid.appendChild(b);
    }
    const custom = h('div', 'emoji-custom');
    const input = h('input');
    input.placeholder = T('Autre emoji…', 'Other emoji…');
    input.maxLength = 16;
    input.setAttribute('aria-label', input.placeholder);
    const ok = h('button', 'btn primary small', 'OK');
    const submit = () => { const v = input.value.trim(); if (v) pick(v); };
    ok.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    custom.append(input, ok);
    const cancel = h('button', 'asheet-item asheet-cancel', T('Annuler', 'Cancel'));
    cancel.addEventListener('click', close);
    panel.append(head, grid, custom, cancel);
    layer.addEventListener('click', (e) => { if (e.target === layer) close(); });
    layer.appendChild(panel);
    document.body.appendChild(layer);
  }

  // ---------- Terminal ----------
  const MIN_FONT = 4, MAX_FONT = 18, FONT_STEP = 0.5;
  const savedFont = localStorageGet('rc-font');
  let fontSize = savedFont === 'auto' ? 0 : Math.max(MIN_FONT, Math.min(MAX_FONT, Number(savedFont) || 12));
  function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

  function openTerm(r, tab) {
    closeTerm();
    view.innerHTML = '';
    if (!tab.sessionId) { view.innerHTML = `<div class="empty">${T('Terminal pas encore démarré…', 'Terminal not started yet…')}</div>`; shown = ''; return; }
    const control = r.mode === 'control';
    const wrap = h('div', 'termwrap');
    const bar = h('div', 'termbar', `${control ? '' : `<span>${T('Lecture seule', 'Read-only')}</span>`}<span class="sp"></span>`);
    const minus = h('button', 'btn small', 'A−'), plus = h('button', 'btn small', 'A+'), fit = h('button', 'btn small', '↔');
    fit.title = T('Adapter le texte à la largeur de l’écran', 'Fit text to screen width');
    const refresh = h('button', 'btn small', '⟳');
    refresh.title = T('Resynchroniser avec le terminal du PC', 'Resynchronize with the PC terminal');
    bar.append(minus, plus, fit, refresh);
    const scroll = h('div', 'termscroll');
    wrap.append(bar, scroll);
    view.appendChild(wrap);
    const xterm = new Terminal({
      fontFamily: 'ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace', fontSize: fontSize || 12, scrollback: 5000,
      disableStdin: true, cursorBlink: control, convertEol: false, allowProposedApi: true,
      theme: { background: '#000000', foreground: '#c9d1d9' },
    });
    xterm.open(scroll);
    // Le PC répond déjà aux requêtes DSR / DA ; un miroir ne doit pas envoyer une seconde réponse.
    for (const prefix of ['', '?']) xterm.parser.registerCsiHandler({ prefix, final: 'n' }, () => true);
    for (const prefix of ['', '>', '=']) xterm.parser.registerCsiHandler({ prefix, final: 'c' }, () => true);
    // Rendu WebGL : chaque caractère est dessiné dans sa cellule (pas de décalage quand la police du
    // téléphone n'a pas un glyphe et en prend un d'une autre police, plus large) + traits de cadre dessinés
    if (window.WebglAddon) {
      try {
        const gl = new WebglAddon.WebglAddon();
        gl.onContextLoss(() => { console.warn('WebGL context lost; using the DOM terminal renderer'); gl.dispose(); });
        xterm.loadAddon(gl);
      } catch (error) { console.warn('WebGL terminal renderer unavailable:', error); }
    }
    const t = term = { id: tab.sessionId, xterm, mode: r.mode, scroll, follow: true, replaying: true,
      robot: r, tabId: tab.id, synchronizing: true, pendingData: [], lastSeq: 0 };
    scroll.addEventListener('scroll', () => {
      if (t.synchronizing || t.frame) return;
      t.follow = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 12;
    }, { passive: true });
    t.observer = new ResizeObserver(() => {
      if (t !== term || t.closed) return;
      fitFont();
      followTerm(t);
    });
    t.observer.observe(scroll);
    if (control) {
      xterm.onData((d) => {
        // Les anciennes requêtes ANSI (position du curseur, capacités…) ne doivent pas répondre au CLI vivant.
        if (term === t && !t.replaying) sendInput(applyMods(d));
      });
      wrap.append(keyBar(), inputBar());
    }
    minus.addEventListener('click', () => setFont(xterm.options.fontSize - FONT_STEP));
    plus.addEventListener('click', () => setFont(xterm.options.fontSize + FONT_STEP));
    fit.addEventListener('click', () => { fontSize = 0; localStorageSet('rc-font', 'auto'); fitFont(); });
    refresh.addEventListener('click', () => requestTermSnapshot(t));
    send({ t: 'attach', id: tab.sessionId, replay: false });
  }
  function attachedTerm(t, m) {
    if (!m.found) { t.xterm.write(`\x1b[90m[${T('session introuvable', 'session not found')}]\x1b[0m`); return; }
    requestTermSnapshot(t);
  }
  function mirrorData(t, m) {
    if (t.failed || t.closed) return;
    if (!Number.isInteger(m.seq) || m.seq < 1) {
      t.failed = true;
      t.xterm.options.disableStdin = true;
      toast(T('Mettez à jour RobotConsole sur le PC puis resynchronisez le terminal.', 'Update RobotConsole on the PC, then resynchronize the terminal.'), true);
      return;
    }
    if (t.synchronizing) { t.pendingData.push(m); return; }
    if (m.seq <= t.lastSeq) return;
    if (m.seq !== t.lastSeq + 1) {
      t.pendingData.push(m);
      requestTermSnapshot(t);
      return;
    }
    t.lastSeq = m.seq;
    writeLive(t, m.data);
  }
  async function requestTermSnapshot(t) {
    if (t.closed) return;
    if (t.requesting) { t.resyncAgain = true; return; }
    t.requesting = true;
    t.failed = false;
    t.synchronizing = t.replaying = true;
    t.xterm.options.disableStdin = true;
    const result = await action(t.robot, t.tabId, 'terminal-snapshot');
    if (t.closed || term !== t) return;
    const state = result.terminal;
    if (result.error || !state || state.id !== t.id || !Number.isInteger(state.seq) ||
      !Number.isInteger(state.cols) || state.cols < 2 || !Number.isInteger(state.rows) || state.rows < 2 || typeof state.data !== 'string') {
      t.requesting = false;
      t.failed = true;
      t.pendingData = [];
      toast(result.error || T('État du terminal indisponible : mettez à jour RobotConsole sur le PC puis resynchronisez.', 'Terminal state unavailable: update RobotConsole on the PC, then resynchronize.'), true);
      return;
    }
    t.lastSeq = state.seq;
    // Restaure la grille, les lignes déjà coupées et les modes du PC, pas un historique PTY tronqué.
    replayInto(t, { cols: state.cols, rows: state.rows, data: state.data }, () => {
      t.requesting = t.synchronizing = false;
      const queued = t.pendingData;
      t.pendingData = [];
      for (const m of queued) mirrorData(t, m);
      followTerm(t);
      if (t.resyncAgain) { t.resyncAgain = false; requestTermSnapshot(t); }
    });
  }
  // Rejoue la sortie du PC morceau par morceau, chacun à la taille du terminal du PC à ce moment-là :
  // les lignes se coupent aux mêmes endroits que sur le PC (Claude Code redessine en remontant le curseur).
  // Pendant le rejeu, la sortie en direct attend son tour.
  function replayInto(t, m, done) {
    t.queue = [];
    t.replaying = true;
    t.xterm.options.disableStdin = true;
    live(t, (finish) => {
      t.xterm.reset();
      const segs = m.segs?.length ? m.segs : [{ cols: m.cols, rows: m.rows, data: m.data || '' }];
      let i = 0;
      const next = () => {
        if (t.closed) return;
        if (i >= segs.length) {
          if (m.cols && m.rows && (t.xterm.cols !== m.cols || t.xterm.rows !== m.rows)) t.xterm.resize(m.cols, m.rows);
          t.replaying = false;
          t.xterm.options.disableStdin = t.mode !== 'control';
          if (t === term) fitFont();
          done?.();
          finish();
          return;
        }
        const g = segs[i++];
        if (g.cols && g.rows && (g.cols !== t.xterm.cols || g.rows !== t.xterm.rows)) t.xterm.resize(g.cols, g.rows);
        t.xterm.write(g.data || '', next);
      };
      next();
    });
  }
  // write() est asynchrone : resize() doit attendre le traitement du texte à l'ancienne taille.
  function live(t, f) {
    if (t.closed) return;
    (t.queue ||= []).push(f);
    drain(t);
  }
  function drain(t) {
    if (t.closed || t.busy || !t.queue?.length) return;
    t.busy = true;
    t.queue.shift()(() => {
      t.busy = false;
      if (!t.closed) drain(t);
    });
  }
  function writeLive(t, data) {
    live(t, (done) => t.xterm.write(data, () => { followTerm(t); done(); }));
  }
  function resizeLive(t, cols, rows) {
    live(t, (done) => {
      t.xterm.resize(cols, rows);
      if (t === term) fitFont();
      followTerm(t);
      done();
    });
  }
  function followTerm(t) {
    if (t !== term || !t.follow || t.closed || t.frame) return;
    t.frame = requestAnimationFrame(() => {
      t.frame = null;
      if (t.closed || !t.follow) return;
      t.scroll.scrollTop = t.scroll.scrollHeight;
    });
  }
  function setFont(px) {
    if (!term) return;
    fontSize = Math.max(MIN_FONT, Math.min(MAX_FONT, px));
    localStorageSet('rc-font', String(fontSize));
    term.xterm.options.fontSize = fontSize;
    followTerm(term);
  }
  // Adapter uniquement la police du miroir, jamais les dimensions du terminal du PC.
  function fitFont() {
    if (!term || fontSize) return;
    const w = term.scroll.clientWidth - 10;
    const cols = term.xterm.cols || 80;
    const px = Math.max(MIN_FONT, Math.min(12, Math.floor((w / cols) / 0.6 / FONT_STEP) * FONT_STEP));
    term.xterm.options.fontSize = px;
  }
  function viewportChanged() {
    const viewport = window.visualViewport;
    document.documentElement.style.setProperty('--app-height', `${viewport?.height || innerHeight}px`);
    fitFont();
    if (term) followTerm(term);
  }
  addEventListener('resize', viewportChanged);
  window.visualViewport?.addEventListener('resize', viewportChanged);
  viewportChanged();
  function closeTerm() {
    if (!term) return;
    send({ t: 'detach', id: term.id });
    term.closed = true;
    term.observer?.disconnect();
    if (term.frame) cancelAnimationFrame(term.frame);
    mods.ctrl = mods.alt = false;
    term.xterm.dispose();
    term = null;
  }

  // Modificateurs « collants » (Ctrl / Alt) appliqués à la prochaine touche
  const mods = { ctrl: false, alt: false };
  let modBtns = {};
  function applyMods(d) {
    if (!mods.ctrl && !mods.alt) return d;
    let out = d;
    if (mods.ctrl && d.length === 1) {
      const c = d.toUpperCase().charCodeAt(0);
      if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64);
      else if (d === ' ') out = '\x00';
    }
    if (mods.alt) out = '\x1b' + out;
    mods.ctrl = mods.alt = false;
    Object.values(modBtns).forEach((b) => b.classList.remove('on'));
    return out;
  }
  const sendInput = (data) => {
    if (!term || term.mode !== 'control') return;
    if (term.failed) { toast(T('Terminal indisponible : resynchronisez avec ⟳.', 'Terminal unavailable: resynchronize with ⟳.'), true); return; }
    if (term.replaying) { toast(T('Synchronisation du terminal en cours…', 'Terminal synchronization in progress…')); return; }
    send({ t: 'input', id: term.id, data });
  };
  function keyBar() {
    const bar = h('div', 'keys');
    const KEYS = [
      ['Échap', '\x1b'], ['Tab', '\t'], ['⌫', '\x7f'], ['Ctrl', 'ctrl'], ['Alt', 'alt'], ['^C', '\x03'], ['^D', '\x04'], ['^Z', '\x1a'], ['^L', '\x0c'],
      ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['⇞', '\x1b[5~'], ['⇟', '\x1b[6~'], ['Début', '\x1b[H'], ['Fin', '\x1b[F'], ['⏎', '\r'],
      ['⇧⏎', '\x1b\r'],
    ];
    modBtns = {};
    for (const [label, seq] of KEYS) {
      const b = h('button', 'key', esc(EN ? ({ 'Échap': 'Esc', 'Début': 'Home', 'Fin': 'End' }[label] || label) : label));
      if (seq === 'ctrl' || seq === 'alt') {
        modBtns[seq] = b;
        b.addEventListener('click', () => { mods[seq] = !mods[seq]; b.classList.toggle('on', mods[seq]); });
      } else b.addEventListener('click', () => { sendInput(applyMods(seq)); });
      b.addEventListener('pointerdown', (e) => e.preventDefault()); // garde le clavier tactile ouvert
      b.addEventListener('mousedown', (e) => e.preventDefault());
      bar.appendChild(b);
    }
    return bar;
  }
  // ---------- Parler au robot (micro du téléphone, transcription Whisper sur le PC) ----------
  const WORKLET = "class R extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c)this.port.postMessage(c.slice());return true}}registerProcessor('rc-rec',R)";
  let voice = null; // session en cours { stop(), cancel(), ui }
  function voiceMessage(m) {
    const ui = voice?.ui || voiceUi;
    if (!ui) return;
    if (m.t === 'sttPartial') { ui.text.textContent = m.text; ui.text.classList.add('live'); ui.text.scrollTop = ui.text.scrollHeight; }
    else if (m.t === 'sttProgress') ui.text.textContent = T('Le PC télécharge le modèle vocal… ', 'The PC is downloading the voice model… ') + (m.total ? Math.round(m.loaded / m.total * 100) : 0) + ' %';
    else if (m.t === 'sttFinal') ui.final(m);
  }
  let voiceUi = null;
  async function voiceStart(ui) {
    if (voice) return;
    if (!navigator.mediaDevices?.getUserMedia) { toast(T('Le micro demande une connexion sécurisée : utilisez le relais (HTTPS).', 'The microphone needs a secure connection: use the relay (HTTPS).'), true); return; }
    let stream, ctx;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      await ctx.resume();
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      toast(T('Micro refusé ou indisponible.', 'Microphone denied or unavailable.'), true);
      return;
    }
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'rc-rec');
    source.connect(node);
    const ratio = ctx.sampleRate / 16000;
    let acc = [], accLen = 0, pos = 0, spoke = 0, lastVoice = 0, stopped = false;
    const t0 = performance.now();
    const flush = () => {
      if (!accLen) return;
      const out = new Int16Array(accLen);
      let k = 0;
      for (const part of acc) for (let i = 0; i < part.length; i++) out[k++] = Math.max(-1, Math.min(1, part[i])) * 32767;
      acc = []; accLen = 0;
      let bin = '';
      const bytes = new Uint8Array(out.buffer);
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      send({ t: 'sttChunk', data: btoa(bin) });
    };
    node.port.onmessage = (e) => {
      if (stopped) return;
      const c = e.data;
      let sum = 0;
      for (let i = 0; i < c.length; i++) sum += c[i] * c[i];
      const level = Math.sqrt(sum / c.length);
      ui.bars.style.setProperty('--lvl', Math.min(1, level * 9).toFixed(2));
      const now = performance.now();
      if (level > 0.02) { if (!spoke) spoke = now; lastVoice = now; }
      // Rééchantillonnage vers 16 kHz (moyenne par fenêtre)
      const down = [];
      for (let i = 0; i < c.length; i++) { pos += 1; if (pos >= ratio) { pos -= ratio; down.push(c[i]); } }
      if (down.length) { acc.push(Float32Array.from(down)); accLen += down.length; }
      if (accLen >= 8000) flush();
      if (spoke && now - lastVoice > 1700) stop();           // s'arrête au silence
      else if (!spoke && now - t0 > 9000) cancel();
      else if (now - t0 > 100000) stop();
    };
    function release() {
      stopped = true; node.port.onmessage = null;
      try { source.disconnect(); node.disconnect(); } catch {}
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
    }
    function stop() { if (stopped) return; flush(); release(); ui.state('thinking'); send({ t: 'sttStop' }); voiceUi = ui; voice = null; }
    function cancel() { if (stopped) return; release(); send({ t: 'sttCancel' }); voice = null; ui.state('idle'); }
    voice = { stop, cancel, ui };
    send({ t: 'sttStart' });
    ui.state('listening');
  }

  function inputBar() {
    const f = h('form', 'inputbar');
    const inp = h('input');
    inp.placeholder = T('Commande… (Entrée pour envoyer)', 'Command… (Enter to send)');
    inp.autocapitalize = 'off'; inp.autocomplete = 'off'; inp.spellcheck = false;
    inp.setAttribute('autocorrect', 'off');
    const go = h('button', 'btn primary', '⏎');
    go.type = 'submit';
    go.addEventListener('pointerdown', (e) => e.preventDefault());
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.isComposing) e.preventDefault();
    });
    // Panneau vocal : niveau, texte en direct, outils d'édition
    const panel = h('div', 'voicebar hidden');
    const bars = h('div', 'voice-bars');
    for (let i = 0; i < 9; i++) bars.appendChild(h('i'));
    const vtext = h('div', 'voice-text');
    const tools = h('div', 'voice-tools');
    const edit = {
      home: () => { inp.focus(); inp.setSelectionRange(0, 0); },
      undo: () => { inp.focus(); document.execCommand('undo'); },
      word: () => {
        inp.focus();
        const start = inp.value.slice(0, inp.selectionStart).search(/\S+\s*$/);
        if (start < 0) return;
        inp.setSelectionRange(start, inp.selectionStart);
        if (!document.execCommand('delete')) inp.setRangeText('', start, inp.selectionEnd, 'end');
      },
      clear: () => {
        if (!inp.value) return;
        inp.focus(); inp.select();
        if (!document.execCommand('delete')) inp.value = '';
      },
    };
    for (const [k, icon, title] of [['home', '⏮', T('Début', 'Start')], ['undo', '↶', T('Retour', 'Undo')], ['word', '⌫', T('Dernier mot', 'Last word')], ['clear', '🗑', T('Tout effacer', 'Clear all')]]) {
      const b = h('button', 'key vtool', icon);
      b.type = 'button'; b.title = title; b.setAttribute('aria-label', title);
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', edit[k]);
      tools.appendChild(b);
    }
    const vstop = h('button', 'btn vstop', '■');
    vstop.type = 'button';
    vstop.addEventListener('pointerdown', (e) => e.preventDefault());
    panel.append(bars, vtext, vstop, tools);
    const mic = h('button', 'btn micbtn', '🎙');
    mic.type = 'button';
    mic.setAttribute('aria-label', T('Parler', 'Talk'));
    mic.addEventListener('pointerdown', (e) => e.preventDefault());
    let idleTimer;
    const ui = {
      bars, text: vtext,
      state(kind) {
        clearTimeout(idleTimer);
        panel.classList.toggle('hidden', kind === 'idle' && !vtext.dataset.keep);
        panel.classList.toggle('listening', kind === 'listening');
        panel.classList.toggle('thinking', kind === 'thinking');
        mic.classList.toggle('on', kind === 'listening');
        if (kind === 'listening') { vtext.textContent = T('Je t’écoute…', 'Listening…'); vtext.classList.remove('live'); delete vtext.dataset.keep; }
        if (kind === 'thinking') vtext.classList.add('final');
        else vtext.classList.remove('final');
      },
      final(m) {
        voiceUi = null;
        if (m.error) { toast(m.error, true); this.state('idle'); return; }
        if (m.empty) { vtext.textContent = T('Je n’ai rien entendu. Réessaie ?', 'I didn’t hear anything. Try again?'); this.state('idle-note'); idleTimer = setTimeout(() => panel.classList.add('hidden'), 2500); return; }
        inp.focus();
        const before = inp.value.slice(0, inp.selectionStart);
        const text = (before && !/\s$/.test(before) ? ' ' : '') + m.text;
        if (!document.execCommand('insertText', false, text)) inp.setRangeText(text, inp.selectionStart, inp.selectionEnd, 'end');
        vtext.textContent = '« ' + m.text + ' »';
        vtext.dataset.keep = '1';
        panel.classList.remove('listening', 'thinking'); mic.classList.remove('on');
        if (m.submit) f.requestSubmit();
      },
    };
    mic.addEventListener('click', () => { if (voice) voice.stop(); else void voiceStart(ui); });
    vstop.addEventListener('click', () => voice?.stop());
    f.append(panel, mic, inp, go);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!term || term.mode !== 'control') return;
      if (term.failed) { toast(T('Terminal indisponible : resynchronisez avec ⟳.', 'Terminal unavailable: resynchronize with ⟳.'), true); return; }
      if (term.replaying) { toast(T('Synchronisation du terminal en cours…', 'Terminal synchronization in progress…')); return; }
      if (inp.value) {
        if (mods.ctrl || mods.alt) sendInput(applyMods(inp.value));
        else term.xterm.paste(inp.value);
      }
      sendInput('\r');
      inp.value = '';
      term.follow = true;
      followTerm(term);
    });
    return f;
  }

  // ---------- Aperçus des autres onglets ----------
  function openSnapshot(r, tab) {
    unwatch();
    watching = { wcId: r.wcId, tabId: tab.id, robot: r, tab };
    view.innerHTML = '<div class="empty">…</div>';
    send({ t: 'watch', wcId: r.wcId, tabId: tab.id });
  }
  function unwatch() { bcast = null; if (watching) { send({ t: 'unwatch' }); watching = null; } }

  const canRun = (a) => watching && (watching.robot.mode === 'control' || a.read);
  async function runAction(a, args = {}) {
    if (!watching) return;
    if (a.danger && !confirm(`${a.label.replace(/^\W+\s*/, '')} ?`)) return;
    if (a.prompt) { const v = prompt(a.prompt); if (v == null) return; args = { ...args, value: v }; }
    const { robot, tab } = watching;
    const res = await action(robot, tab.id, a.id, { ...(a.args || {}), ...args });
    if (res.error) return toast(res.error, true);
    if (res.toast) toast(res.toast);
    if (res.text != null || res.image || res.table) showSheet(res, { robot, tab });
  }
  function actButtons(list, args) {
    const box = h('div', 'iacts');
    for (const a of list || []) {
      if (!canRun(a)) continue;
      const b = h('button', 'btn small' + (a.danger ? ' danger' : ''), esc(a.label));
      b.addEventListener('click', (e) => { e.stopPropagation(); runAction(a, args); });
      box.appendChild(b);
    }
    return box.children.length ? box : null;
  }

  function renderSnapshot(snap) {
    if (!watching) return;
    if (snap?.browser && !snap.error) { renderBrowser(snap); return; }
    const keep = view.scrollTop;
    view.innerHTML = '';
    if (!snap || snap.unavailable) { view.innerHTML = `<div class="empty">${T('Aperçu indisponible pour ce type d\'onglet', 'No preview for this tab type')}</div>`; return; }
    if (snap.error) { view.innerHTML = `<div class="empty">${esc(snap.error)}</div>`; return; }
    if (snap.summary) { const s = h('div', 'summary' + (snap.busy ? ' busy' : '')); s.appendChild(document.createTextNode(snap.summary)); view.appendChild(s); }
    if (snap.tabs) {
      const seg = h('div', 'seg');
      for (const t of snap.tabs) { const b = h('button', 'btn small' + (t.on ? ' on' : ''), esc(t.label)); b.addEventListener('click', () => runAction({ id: t.id, read: true })); seg.appendChild(b); }
      view.appendChild(seg);
    }
    const top = actButtons(snap.actions);
    if (top) { top.className = 'acts'; view.appendChild(top); }
    for (const sec of snap.sections || []) {
      const s = h('div', 'section');
      if (sec.title || sec.actions?.length) {
        const t = h('h4', '', `<span>${esc(sec.title || '')}</span><span class="sp"></span>`);
        const a = actButtons(sec.actions);
        if (a) { a.className = ''; a.style.cssText = 'display:flex;gap:6px'; t.appendChild(a); }
        s.appendChild(t);
      }
      if (!sec.items?.length) s.appendChild(h('div', 'meta', `<small style="color:var(--muted)">${T('(vide)', '(empty)')}</small>`));
      for (const it of sec.items || []) s.appendChild(itemEl(it));
      view.appendChild(s);
    }
    if (snap.text) {
      if (snap.textTitle) view.appendChild(h('div', 'out-title', esc(snap.textTitle)));
      const pre = h('pre', 'out');
      pre.textContent = snap.text;
      view.appendChild(pre);
      requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
    }
    view.scrollTop = keep;
  }

  // ---------- Onglet navigateur : la page tourne sur le PC et s'affiche ici en images (localhost compris) ----------
  let bcast = null; // { tabId, wrap, img, status, input, w, h, mobile, active, control }
  const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/i;
  function browserURL(value) {
    const text = String(value || '').trim();
    if (!text || text === 'about:blank') return 'about:blank';
    const bare = !/^[a-z][a-z\d+.-]*:\/\//i.test(text);
    const url = new URL(bare ? `${/^(localhost|127\.|\[::1\]|0\.0\.0\.0|\d+\.\d+\.\d+\.\d+)(:|\/|$)/i.test(text) ? 'http' : 'https'}://${text}` : text);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error(T('Adresse HTTP ou HTTPS requise', 'An HTTP or HTTPS URL is required'));
    return url.href;
  }
  function castStart() {
    if (!bcast || !watching) return;
    const r = bcast.img.parentElement.getBoundingClientRect();
    bcast.active = false;
    bcast.status.textContent = T('Connexion à la page du PC…', 'Connecting to the PC page…');
    bcast.status.hidden = false;
    send({ t: 'cast', wcId: watching.wcId, tabId: watching.tabId, width: Math.round(r.width), height: Math.round(r.height), dpr: devicePixelRatio || 1, mobile: bcast.mobile });
    // Sans réponse, le message reste explicite au lieu de « Connexion… » sans fin
    const b = bcast;
    clearTimeout(b.timer);
    b.timer = setTimeout(() => {
      if (bcast !== b || !b.status.isConnected || b.status.hidden) return;
      b.retry = true;
      b.status.textContent = b.active
        ? T('Aucune image reçue du PC. Touchez pour réessayer.', 'No image received from the PC. Tap to retry.')
        : T('Le PC ne répond pas. Si RobotConsole vient d’être mis à jour, redémarrez-le sur le PC. Touchez pour réessayer.', 'The PC is not responding. If RobotConsole was just updated, restart it on the PC. Tap to retry.');
    }, 8000);
  }
  function castInput(ev) { if (bcast?.active && bcast.control) send({ t: 'castInput', ev }); }
  function onCast(m) {
    if (!bcast || !watching || m.tabId !== watching.tabId) return;
    if (m.t === 'castStart') { bcast.active = true; bcast.control = !!m.control; bcast.wrap.classList.toggle('readonly', !m.control); return; }
    if (m.t === 'castEnd') {
      clearTimeout(bcast.timer);
      bcast.active = false;
      bcast.retry = !!m.error; // nouvel essai au prochain aperçu (page pas encore chargée…)
      bcast.status.hidden = false;
      bcast.status.textContent = m.error ? m.error
        : m.reason === 'replaced' ? T('Page affichée sur un autre appareil. Touchez pour la reprendre.', 'Page shown on another device. Tap to take it back.')
        : T('Diffusion arrêtée.', 'Streaming stopped.');
      if (!m.error && m.reason !== 'replaced') { const b = bcast; setTimeout(() => { if (bcast === b && !b.active) castStart(); }, 1500); }
      return;
    }
    if (m.t === 'castFrame') {
      const b = bcast;
      b.w = m.w || b.w; b.h = m.h || b.h;
      clearTimeout(b.timer);
      b.img.onload = b.img.onerror = () => { b.status.hidden = true; send({ t: 'castAck' }); };
      b.img.src = 'data:image/jpeg;base64,' + m.data;
    }
  }
  // Position du doigt en pixels CSS de la page du PC
  function castPoint(e) {
    const r = bcast.img.getBoundingClientRect();
    return { x: Math.round((e.clientX - r.left) * (bcast.w || r.width) / r.width), y: Math.round((e.clientY - r.top) * (bcast.h || r.height) / r.height) };
  }
  function castGestures(img) {
    let down = null, raf = 0, last = null;
    img.addEventListener('pointerdown', (e) => {
      if (!bcast?.control) return;
      e.preventDefault();
      img.setPointerCapture?.(e.pointerId);
      const p = castPoint(e);
      down = { ...p, sx: e.clientX, sy: e.clientY, px: e.clientX, py: e.clientY, moved: false };
      if (bcast.mobile) castInput({ type: 'touch', phase: 'down', ...p });
    });
    img.addEventListener('pointermove', (e) => {
      if (!down) return;
      last = e;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!down || !last) return;
        if (Math.hypot(last.clientX - down.sx, last.clientY - down.sy) > 8) down.moved = true;
        if (bcast.mobile) castInput({ type: 'touch', phase: 'move', ...castPoint(last) });
        else if (down.moved) {
          const k = (bcast.w || 1) / img.getBoundingClientRect().width;
          castInput({ type: 'wheel', ...castPoint(last), dx: (down.px - last.clientX) * k, dy: (down.py - last.clientY) * k });
          down.px = last.clientX; down.py = last.clientY;
        }
      });
    });
    const up = (e) => {
      if (!down) return;
      cancelAnimationFrame(raf); raf = 0;
      const p = castPoint(e);
      if (bcast.mobile) castInput({ type: 'touch', phase: 'up', ...p });
      else if (!down.moved) castInput({ type: 'click', ...p });
      down = null; last = null;
    };
    img.addEventListener('pointerup', up);
    img.addEventListener('pointercancel', up);
    img.addEventListener('wheel', (e) => { if (!bcast?.control) return; e.preventDefault(); castInput({ type: 'wheel', ...castPoint(e), dx: e.deltaX, dy: e.deltaY }); }, { passive: false });
    img.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  function renderBrowser(snap) {
    const current = $('.browserwrap', view);
    if (current && bcast?.wrap === current && bcast.tabId === watching.tabId) {
      // Les aperçus arrivent toutes les deux secondes : on ne met à jour que l'adresse
      if (document.activeElement !== bcast.input && snap.browser.url) bcast.input.value = snap.browser.url;
      if (bcast.external) { bcast.external.hidden = !externalHref(snap.browser.url); bcast.external.href = externalHref(snap.browser.url) || '#'; }
      if (!bcast.active && bcast.retry) { bcast.retry = false; castStart(); }
      return;
    }
    view.innerHTML = '';
    const wrap = h('div', 'browserwrap');
    const bar = h('form', 'browserbar');
    const btn = (label, title, fn) => { const b = h('button', 'btn small ctl', label); b.type = 'button'; b.title = title; b.addEventListener('click', fn); return b; };
    const back = btn('←', T('Précédent', 'Back'), () => castInput({ type: 'back' }));
    const reload = btn('⟳', T('Recharger', 'Reload'), () => castInput({ type: 'reload' }));
    const input = h('input', 'ctl');
    input.type = 'text';
    input.inputMode = 'url';
    input.autocapitalize = 'off'; input.autocomplete = 'off'; input.spellcheck = false;
    input.setAttribute('aria-label', T('Adresse web', 'Web address'));
    input.value = snap.browser.url || '';
    const mode = btn('', '', () => { bcast.mobile = !bcast.mobile; localStorage.rcCastMobile = bcast.mobile ? '1' : '0'; paintMode(); castStart(); });
    mode.classList.remove('ctl');
    const paintMode = () => { mode.textContent = bcast.mobile ? '📱' : '🖥'; mode.title = bcast.mobile ? T('Affichage mobile (cliquer pour bureau)', 'Mobile view (tap for desktop)') : T('Affichage bureau (cliquer pour mobile)', 'Desktop view (tap for mobile)'); };
    const external = h('a', 'btn small', '↗');
    external.target = '_blank'; external.rel = 'noopener noreferrer';
    external.title = T('Ouvrir dans le navigateur du téléphone', 'Open in the phone browser');
    bar.addEventListener('submit', (e) => {
      e.preventDefault();
      try { const url = browserURL(input.value); input.value = url; input.blur(); castInput({ type: 'url', url }); } catch (err) { toast(err.message, true); }
    });
    bar.append(back, reload, input, mode, external);
    const screen = h('div', 'browserscreen');
    const img = h('img', 'browserimg');
    img.alt = '';
    img.draggable = false;
    const status = h('div', 'browserstatus');
    screen.append(img, status);
    status.addEventListener('click', () => { if (bcast && !bcast.active) castStart(); }); // reprendre la page affichée ailleurs
    // Saisie au clavier : le texte tapé ici part dans le champ actif de la page
    const kbd = h('form', 'browserkbd ctl');
    const typed = h('input');
    typed.placeholder = T('Taper dans la page…', 'Type into the page…');
    typed.autocapitalize = 'off'; typed.autocomplete = 'off'; typed.spellcheck = false;
    typed.setAttribute('autocorrect', 'off');
    let prev = '';
    typed.addEventListener('input', () => {
      const v = typed.value;
      if (v.startsWith(prev)) { if (v.length > prev.length) castInput({ type: 'text', text: v.slice(prev.length) }); }
      else {
        let i = 0; while (i < v.length && v[i] === prev[i]) i++;
        for (let n = prev.length - i; n > 0; n--) castInput({ type: 'key', key: 'Backspace' });
        if (v.length > i) castInput({ type: 'text', text: v.slice(i) });
      }
      prev = v;
    });
    kbd.addEventListener('submit', (e) => { e.preventDefault(); castInput({ type: 'key', key: 'Enter' }); typed.value = ''; prev = ''; });
    const key = (label, k) => { const b = h('button', 'btn small', label); b.type = 'button'; b.addEventListener('pointerdown', (e) => e.preventDefault()); b.addEventListener('click', () => { castInput({ type: 'key', key: k }); if (k === 'Backspace' && prev) { prev = prev.slice(0, -1); typed.value = prev; } }); return b; };
    const enter = h('button', 'btn small', '⏎'); enter.type = 'submit'; enter.addEventListener('pointerdown', (e) => e.preventDefault());
    kbd.append(typed, key('⌫', 'Backspace'), key('⇥', 'Tab'), enter);
    wrap.append(bar, screen, kbd);
    view.appendChild(wrap);
    bcast = { tabId: watching.tabId, wrap, img, status, input, external, w: 0, h: 0, mobile: localStorage.rcCastMobile !== '0', active: false, control: watching.robot.mode === 'control' };
    wrap.classList.toggle('readonly', !bcast.control);
    external.hidden = !externalHref(snap.browser.url);
    external.href = externalHref(snap.browser.url) || '#';
    paintMode();
    castGestures(img);
    requestAnimationFrame(castStart);
  }
  // Lien ouvrable directement sur le téléphone (un localhost n'existe que sur le PC, sauf en réseau local)
  function externalHref(value) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      if (LOCAL_HOST.test(url.hostname)) { if (window.RC_RELAY) return null; url.hostname = location.hostname; }
      return url.href;
    } catch { return null; }
  }
  let castResize = 0;
  addEventListener('resize', () => {
    clearTimeout(castResize);
    castResize = setTimeout(() => { if (bcast?.wrap.isConnected && document.activeElement?.tagName !== 'INPUT') castStart(); }, 400);
  });

  function itemEl(it) {
    const el = h('div', 'item ' + (it.status ? 's-' + it.status : 'plain'));
    el.innerHTML = `<div class="row1"><span class="lbl">${esc(it.label)}</span>${it.badge ? `<span class="badge">${esc(it.badge)}</span>` : ''}</div>` +
      (it.detail ? `<div class="det">${esc(it.detail)}</div>` : '') + (it.meta ? `<div class="meta">${esc(it.meta)}</div>` : '');
    if (it.ports?.length && !window.RC_RELAY) { // les ports du PC ne sont joignables qu'en réseau local
      const p = h('div', 'ports');
      for (const port of it.ports) { const a = h('a', '', `:${esc(port)} ↗`); a.href = `http://${location.hostname}:${port}`; a.target = '_blank'; a.rel = 'noopener'; a.addEventListener('click', (e) => e.stopPropagation()); p.appendChild(a); }
      el.appendChild(p);
    }
    const acts = actButtons(it.actions, { item: it.id }) || (it.sessionId ? h('div', 'iacts') : null);
    if (it.sessionId) {
      const b = h('button', 'btn small', `▤ ${esc(it.logLabel || T('Journal', 'Logs'))}`);
      b.addEventListener('click', (e) => { e.stopPropagation(); openLog(it.sessionId, it.label); });
      acts.appendChild(b);
    }
    if (acts) el.appendChild(acts);
    if (it.tap && canRun(it.tap)) { el.classList.add('tap'); el.addEventListener('click', () => runAction(it.tap, { item: it.id })); }
    return el;
  }

  // ---------- Plein écran : fichier, diff, capture, table, journal ----------
  function sheet(title) {
    const s = h('div', 'sheet');
    const head = h('header');
    const back = h('button', 'hbtn', '‹');
    const t = h('div', '');
    t.id = 'title';
    t.textContent = title || '';
    head.append(back, t);
    s.body = h('div', 'body');
    s.append(head, s.body);
    document.body.appendChild(s);
    // Le bouton « retour » du téléphone ferme la fenêtre plein écran
    history.pushState({ sheet: true }, '');
    const onPop = () => {
      if (s.canClose && !s.canClose()) { history.pushState({ sheet: true }, ''); return; }
      removeEventListener('popstate', onPop); s.remove(); s.onClose?.();
    };
    addEventListener('popstate', onPop);
    back.addEventListener('click', () => history.back());
    return s;
  }
  function showSheet(res, target) {
    const s = sheet(res.title);
    if (res.image) { const img = h('img'); img.src = res.image; s.body.appendChild(img); return; }
    if (res.table) {
      const t = h('table', 'grid');
      t.innerHTML = `<thead><tr>${res.table.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${res.table.rows.map((r) => `<tr>${r.map((v) => (v === null ? '<td class="null">NULL</td>' : `<td>${esc(v)}</td>`)).join('')}</tr>`).join('')}</tbody>`;
      s.body.appendChild(t);
      return;
    }
    if (res.edit && target?.robot.mode === 'control') {
      const { robot, tab } = target;
      const edit = res.edit;
      const input = h('textarea', 'file-editor');
      input.value = edit.original;
      input.setAttribute('aria-label', res.title || T('Fichier texte', 'Text file'));
      input.spellcheck = false;
      input.autocapitalize = 'off';
      input.autocomplete = 'off';
      input.setAttribute('autocorrect', 'off');
      const save = h('button', 'btn primary', T('Enregistrer', 'Save'));
      let saving = false;
      let baseline = input.value;
      const dirty = () => input.value !== baseline;
      const update = () => { save.disabled = saving || !dirty(); };
      input.addEventListener('input', update);
      save.addEventListener('click', async () => {
        const current = robots.find((r) => r.wcId === robot.wcId && r.key === robot.key);
        if (!current || current.mode !== 'control') { toast(T('Robot en lecture seule', 'Robot is read-only'), true); return; }
        saving = true; input.readOnly = true; update();
        // Les textarea normalisent CRLF en LF ; conserver les fins de ligne du fichier.
        const crlf = edit.original.includes('\r\n') && !/(^|[^\r])\n/.test(edit.original);
        const content = crlf ? input.value.replace(/\n/g, '\r\n') : input.value;
        const result = await action(robot, tab.id, 'save', { item: edit.file, content, original: edit.original, mtime: edit.mtime });
        saving = false; input.readOnly = false;
        if (result.error) toast(result.error, true);
        else { baseline = input.value; edit.original = content; edit.mtime = result.mtime; toast(result.toast || T('Fichier enregistré', 'File saved')); }
        update();
      });
      input.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!save.disabled) save.click(); }
      });
      s.canClose = () => {
        if (saving) { toast(T('Enregistrement en cours…', 'Saving…')); return false; }
        return !dirty() || confirm(T('Abandonner les modifications non enregistrées ?', 'Discard unsaved changes?'));
      };
      s.querySelector('header').appendChild(save);
      s.body.classList.add('file-editor-body');
      s.body.appendChild(input);
      update();
      return;
    }
    const pre = h('pre', res.diff ? '' : 'wrap');
    if (res.diff) pre.innerHTML = String(res.text).split('\n').map((l) => `<span class="${l.startsWith('@@') ? 'hunk' : l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : ''}">${esc(l)}</span>`).join('\n');
    else pre.textContent = res.text;
    s.body.appendChild(pre);
  }
  function openLog(id, title) {
    const s = sheet(`▤ ${title}`);
    s.body.style.background = '#000';
    const xterm = new Terminal({ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 10, disableStdin: true, scrollback: 5000, theme: { background: '#000000' } });
    xterm.open(s.body);
    sheetLog = { id, xterm };
    s.onClose = () => { send({ t: 'detach', id }); if (sheetLog?.id === id) sheetLog.closed = true; xterm.dispose(); if (sheetLog?.id === id) sheetLog = null; };
    send({ t: 'attach', id });
  }

  // ---------- Divers ----------
  let toastTimer = null;
  function toast(text, error) {
    const t = $('#toast');
    t.textContent = text;
    t.className = 'show' + (error ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, 2600);
  }
  // ---------- Réglages de l'ordinateur (via le relais) : workspaces, mise en veille ----------
  function pcRequest(msg, ms = 10000) {
    return new Promise((resolve) => {
      if (ws?.readyState !== 1) return resolve({ error: T('Connexion interrompue', 'Disconnected') });
      const req = ++reqSeq;
      const timer = setTimeout(() => { pending.delete(req); resolve({ error: T('Pas de réponse', 'No response') }); }, ms);
      pending.set(req, (r) => { clearTimeout(timer); resolve(r); });
      send({ ...msg, req });
    });
  }
  function openPcSettings() {
    const s = sheet(window.RC_RELAY?.host?.name || T('Ordinateur', 'Computer'));
    const box = h('div', 'section');
    s.body.appendChild(box);
    const wsTitle = h('h4', '', T('Workspaces', 'Workspaces'));
    const wsList = h('div', '');
    wsList.innerHTML = `<div class="empty">${T('Chargement…', 'Loading…')}</div>`;
    const pwTitle = h('h4', '', T('Alimentation', 'Power'));
    const sleepItem = h('div', 'item plain');
    sleepItem.innerHTML = `<div class="row1"><span class="lbl">${T('Mettre en veille', 'Sleep')}</span></div><div class="meta">${T('Le PC devra être réveillé sur place ; il se reconnecte ensuite tout seul au relais.', 'The PC must be woken up locally; it then reconnects to the relay by itself.')}</div>`;
    const sleepActs = h('div', 'iacts');
    const sleepBtn = h('button', 'btn danger small', T('Mettre le PC en veille', 'Put the PC to sleep'));
    sleepActs.appendChild(sleepBtn);
    sleepItem.appendChild(sleepActs);
    box.append(wsTitle, wsList, pwTitle, sleepItem);

    sleepBtn.addEventListener('click', async () => {
      if (!confirm(T('Mettre le PC en veille ?', 'Put the PC to sleep?'))) return;
      sleepBtn.disabled = true;
      const r = await pcRequest({ t: 'sleep' });
      sleepBtn.disabled = false;
      toast(r.error || T('PC mis en veille', 'PC going to sleep'), !!r.error);
    });

    const renderWs = (list) => {
      wsList.innerHTML = '';
      if (!list.length) { wsList.innerHTML = `<div class="empty">${T('Aucun workspace sur ce PC.', 'No workspace on this PC.')}</div>`; return; }
      for (const w of list) {
        const it = h('div', 'item ' + (w.open ? 's-ok' : 'plain'));
        it.innerHTML = `<div class="row1"><span class="lbl">${esc(w.name)}</span><span class="badge">${w.open ? T('ouvert', 'open') : T('fermé', 'closed')}</span></div><div class="det">${esc(w.root)}</div>`;
        const acts = h('div', 'iacts');
        const b = h('button', 'btn small' + (w.open ? ' danger' : ' primary'), w.open ? T('Fermer', 'Close') : T('Ouvrir', 'Open'));
        b.addEventListener('click', async () => {
          if (w.open && !confirm(T(`Fermer le workspace « ${w.name} » sur le PC ?`, `Close the "${w.name}" workspace on the PC?`))) return;
          for (const x of wsList.querySelectorAll('button')) x.disabled = true;
          b.textContent = w.open ? T('Fermeture…', 'Closing…') : T('Ouverture…', 'Opening…');
          const r = await pcRequest({ t: w.open ? 'wsClose' : 'wsOpen', root: w.root }, 30000);
          if (r.error) toast(r.error, true);
          else toast(w.open ? T('Workspace fermé', 'Workspace closed') : T('Workspace ouvert', 'Workspace opened'));
          if (r.list) renderWs(r.list); else load();
        });
        acts.appendChild(b);
        it.appendChild(acts);
        wsList.appendChild(it);
      }
    };
    const load = async () => {
      const r = await pcRequest({ t: 'workspaces' });
      if (r.error) { wsList.innerHTML = ''; wsList.appendChild(h('div', 'empty', esc(r.error))); return; }
      renderWs(r.list || []);
    };
    load();
  }

  // Retour au premier plan (téléphone sorti de veille) : reconnexion immédiate
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ws?.readyState !== 1 && ws?.readyState !== 0) connect(); });

  if (window.RC_RELAY) {
    const sw = h('button', 'hbtn', '⇄');
    sw.title = T('Changer de PC', 'Switch PC');
    sw.style.fontSize = '20px';
    sw.addEventListener('click', () => window.RC_RELAY.switchPc());
    connEl.before(sw);
    const pc = h('button', 'hpill', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>');
    pc.append('PC');
    pc.title = T('Réglages de l\'ordinateur', 'Computer settings');
    pc.setAttribute('aria-label', pc.title);
    pc.addEventListener('click', openPcSettings);
    sw.before(pc);
    connEl.title = window.RC_RELAY.host?.name || '';
  }
  connect();
  render(true);
})();
