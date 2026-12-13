// RobotConsole — interface : workspace, espaces (disposition en arbre), onglets, robots
(() => {
  const api = window.api;
  const { h, esc } = UI;
  const $ = (sel, root = document) => root.querySelector(sel);

  const spacesEl = $('#spaces');
  const crewEl = $('#crew');
  let remoteViewers = new Set(); // rid des robots affichés sur un autre appareil

  let ctx = { ws: null, recent: [] }; // contexte de la fenêtre (workspace)
  let shells = [];
  const spaces = [];
  let activeSpace = null;
  // Écrans (bureaux virtuels) : chacun a sa propre disposition d'espaces
  let screenSeq = 1;
  let screens = [{ id: 'sc1', name: 'Écran 1', tree: null, maximizedId: null }];
  let activeScreenId = 'sc1';
  let maximized = null;
  let uid = 0;
  let restoring = false;
  const nid = (p) => `${p}${++uid}-${Date.now().toString(36)}`;
  const kindOf = (tab) => TabKinds[tab.kind];
  const serializeTab = (tab) => tab.mounted ? kindOf(tab).serialize(tab) : { ...tab.spec, ...(tab.kind === 'terminal' ? { sessionId: tab.ptyId || tab.spec.sessionId, attachOnly: tab.attachOnly } : {}) };
  const byId = (id) => spaces.find((s) => s.id === id);

  const PHRASES = [
    'Bip boup !', 'Prêt à exécuter !', 'Je surveille vos consoles.', 'Système nominal.',
    'Encore une commande ?', 'J\'adore le texte qui défile.', 'Tous mes circuits sont à vous.',
    'Batterie à 100 %.', 'Rien à signaler, capitaine.', 'Bzzzt… oups, ça chatouille.',
  ];

  const KIND_INFO = {
    browser: { icon: '🌐', label: 'Navigateur' },
    terminal: { icon: '<span class="kind-term">&gt;_</span>', label: 'Terminal' },
    explorer: { icon: '📁', label: 'Explorateur de fichiers' },
    editor: { icon: '✎', label: 'Éditeur' },
    tests: { icon: '🧪', label: 'Tests' },
    docker: { icon: '🐳', label: 'Docker' },
    services: { icon: '🛰', label: 'Services' },
    prisma: { icon: '◆', label: 'Prisma / BDD' },
    graphify: { icon: '🕸', label: 'Graphify' },
  };

  // ---------- Sauvegarde ----------
  let saveTimer = null;
  function save() {
    publishSpeech();
    if (restoring) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 300);
  }
  function saveNow(final = false) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (restoring) return;
    syncScreen();
    const idx = (id) => spaces.findIndex((s) => s.id === id);
    api.saveState({
      version: 3,
      active: spaces.indexOf(activeSpace),
      activeScreen: screens.findIndex((sc) => sc.id === activeScreenId),
      screens: screens.map((sc) => ({ name: sc.name, color: sc.color || undefined, folded: sc.folded || undefined, layout: Layout.serialize(sc.tree, idx), maximized: sc.maximizedId ? idx(sc.maximizedId) : null })),
      spaces: spaces.map((sp) => ({ ...serializeSpace(sp), screen: Math.max(0, screens.findIndex((sc) => sc.id === sp.screenId)) })),
    }, final);
  }
  // Sur un serveur, les robots sont ouverts au téléphone tant qu'on ne les ferme pas.
  const DEFAULT_REMOTE = window.ROBOTCONSOLE_DEFAULT_REMOTE || 'off';
  function serializeSpace(sp) {
    return {
      name: sp.customName ? sp.name : null,
      seed: sp.seed,
      traits: sp.traits || undefined,
      icon: sp.icon || undefined,
      sound: sp.sound || undefined,
      voice: sp.voice === true || undefined,
      mic: sp.mic === true || undefined,
      voiceName: sp.voiceName || undefined,
      remote: sp.remote !== DEFAULT_REMOTE ? sp.remote : undefined,
      rid: sp.rid,
      parked: sp.parked || undefined,
      asleep: sp.asleep || undefined,
      activeTab: sp.tabs.indexOf(sp.activeTab),
      tabs: sp.tabs.map((t) => ({ ...serializeTab(t), kind: t.kind, title: t.customTitle ? t.title : null, model: t.model || undefined, icon: t.icon || undefined })),
    };
  }
  // Paquet d'espaces transférés vers une autre fenêtre
  function payloadFor(list) {
    return { version: 2, active: 0, maximized: null, layout: null, spaces: list.map((sp) => ({ ...serializeSpace(sp), parked: false })) };
  }
  window.addEventListener('beforeunload', () => saveNow(true));

  // ---------- Robots ----------
  function applyBot(space) {
    const b = space.bot;
    const accent = Themes.spaceAccent(b);
    for (const el of [space.el, space.crewEl]) {
      el.style.setProperty('--space-accent', accent);
      el.style.setProperty('--space-glow', b.glow);
    }
    // En-tête de la zone : robot en pied, la tête à sa place habituelle et le corps qui dépasse
    // sur l'onglet courant (réglage « Corps du robot dans la zone »)
    const full = Robot.generate(space.seed, { legs: true, mic: space.mic === true, traits: space.traits, context: { tabKind: space.activeTab?.kind } });
    const withBody = Settings.data.robotBodyInZone !== false;
    space.robotEl.innerHTML = withBody ? full.svg : b.svg;
    space.robotEl.classList.toggle('with-body', withBody);
    if (withBody) {
      const vh = +(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(full.svg)?.[1] || 100);
      space.robotEl.style.setProperty('--body-h', (vh / 100).toFixed(3));
    }
    space.robotEl.classList.toggle('has-tool', b.tool !== 'none');
    space.robotEl.style.setProperty('--blink-delay', `-${b.blinkDelay}s`);
    space.crewFace.innerHTML = '';
    space.crewFace.classList.toggle('has-tool', b.tool !== 'none');
    const svg = space.asleep ? Robot.generate(space.seed, { mic: space.mic === true, traits: { ...(space.traits || {}), eyes: 'sleepy' }, context: { tabKind: space.activeTab?.kind } }).svg : b.svg;
    space.micBtn?.classList.toggle('armed', space.mic === true);
    const mini = h('div', 'robot', svg);
    mini.style.setProperty('--blink-delay', `-${b.blinkDelay}s`);
    space.crewFace.appendChild(mini);
    space.crewRobot = mini;
    space.crewEl.classList.toggle('asleep', !!space.asleep);
    if (space.remoteEl) updateRemoteBadge(space);
    space.emptyRobot.innerHTML = full.svg;
    space.emptyRobot.classList.toggle('has-tool', b.tool !== 'none');
    if (!space.customName) space.name = b.name;
    space.nameEl.textContent = space.name;
    space.crewName.textContent = space.name;
    // Un onglet pas encore monté (openTab active l'onglet avant mount) n'a pas encore son état interne
    for (const t of space.tabs) if (t.mounted) kindOf(t).applyTheme?.(t);
  }

  // Robot d'un espace : graine + réglages de l'atelier (+ outil « auto » selon l'onglet actif)
  function botFor(space) {
    return Robot.generate(space.seed, { mic: space.mic === true, traits: space.traits, context: { tabKind: space.activeTab?.kind } });
  }

  function spaceStudio(space) {
    RobotStudio.open({
      seed: space.seed, traits: space.traits, title: space.name, contextKind: space.activeTab?.kind,
      onApply: (seed, traits) => {
        space.seed = seed;
        space.traits = traits;
        space.bot = botFor(space);
        applyBot(space);
        renderCrew();
        wave(space);
        say(space, `Je suis ${space.bot.name}, flambant neuf !`);
        save();
      },
    });
  }

  function workspaceStudio() {
    RobotStudio.open({
      seed: ctx.ws.seed, traits: ctx.ws.robot?.traits, legs: true, title: ctx.ws.name, contextKind: activeSpace?.activeTab?.kind,
      onApply: async (seed, traits) => {
        ctx.ws = await api.updateWorkspace({ seed, robot: traits ? { traits } : null });
        renderWorkspace();
        wsWalk();
      },
    });
  }

  function publishSpeech() {
    api.speechPublish(spaces.map((sp) => ({
      rid: sp.rid, name: sp.name,
      voice: Settings.data.robotVoice && sp.voice === true,
      voiceName: sp.voiceName || '',
      sessions: sp.tabs.map((t) => t.ptyId).filter(Boolean),
      roots: [...new Set([ctx.ws?.root, ...sp.tabs.map((t) => t.cwd)].filter(Boolean))],
    })));
  }

  function say(space, text, ms = 2600, source = 'app', tab = space?.activeTab) {
    if (!space) return Promise.reject(new Error('Robot introuvable.'));
    publishSpeech();
    const spoken = source === 'app' ? I18n.t(text) : text;
    ms = Math.max(ms, Math.min(20000, Math.max(6000, spoken.length * 65)));
    const recorded = api.speechRecord({
      rid: space.rid, name: space.name, text: spoken, source, duration: ms,
      tab: tab ? { id: tab.id, session: tab.ptyId, title: tab.title, icon: tab.icon || tab.model?.icon || KIND_TEXT[tab.kind] || '•' } : undefined,
    }).then((entry) => {
      window.dispatchEvent(new CustomEvent('robot:speech-recorded', { detail: entry }));
      return entry;
    }).catch((error) => {
      UI.toast(I18n.t("Impossible d'enregistrer le message : {0}", error.message), { kind: 'error' });
      if (source === 'cli') throw error;
    });
    if (Settings.data.robotVoice && space.voice === true) {
      api.speechVoice(spoken, Settings.data.robotVolume, space.rid).catch((error) => {
        UI.toast(I18n.t('Voix de synthèse indisponible : {0}', error.message), { kind: 'error' });
      });
    }
    space.clearSpeech?.();
    for (const el of [space.el, space.crewEl]) el.classList.add('speaking');
    space.crewMini?.classList.add('speaking');
    const bubbles = Settings.data.robotBubbles ? ['zone', 'crew'].map((place) => {
      const b = h('div', `bubble bubble-${place}`);
      const name = h('strong', 'bubble-name');
      name.textContent = space.name;
      const message = h('span', 'bubble-text');
      message.textContent = spoken;
      b.append(name, message);
      b.setAttribute('data-no-i18n', '');
      b.title = spoken;
      b.addEventListener('click', (event) => { event.stopPropagation(); space.clearSpeech?.(); });
      document.body.appendChild(b);
      return b;
    }) : [];
    const position = () => {
      const anchors = [tab?.el || space.tabsEl, space.crewFace.isConnected ? space.crewFace : space.crewMini];
      [1, 0].forEach((i) => {
        const b = bubbles[i];
        if (!b) return;
        const el = anchors[i];
        const r = el?.getBoundingClientRect();
        const strip = (i === 0 ? space.tabsEl : el?.closest('#crew'))?.getBoundingClientRect();
        b.hidden = !el?.isConnected || !el.getClientRects().length || r.bottom <= 0 || r.top >= innerHeight ||
          r.right <= 0 || r.left >= innerWidth || (strip && (r.right <= strip.left || r.left >= strip.right));
        if (b.hidden) return;
        const left = Math.max(4, Math.min(r.left + 2, innerWidth - b.offsetWidth - 8));
        let top = (i === 1 && strip ? Math.max(r.bottom, strip.bottom) : r.bottom) + 8;
        const other = i === 0 && !bubbles[1].hidden ? bubbles[1] : null;
        if (other && left < parseFloat(other.style.left) + other.offsetWidth && left + b.offsetWidth > parseFloat(other.style.left)) {
          top = Math.max(top, parseFloat(other.style.top) + other.offsetHeight + 10);
        }
        b.style.left = `${left}px`;
        b.style.top = `${Math.max(4, Math.min(top, innerHeight - b.offsetHeight - 8))}px`;
        b.style.setProperty('--bubble-tail-left', `${Math.max(8, Math.min(r.left + r.width / 2 - left - 5, b.offsetWidth - 18))}px`);
      });
    };
    position();
    const follow = bubbles.length ? setInterval(position, 100) : null;
    const fade = setTimeout(() => bubbles.forEach((b) => b.classList.add('fade')), ms);
    const end = setTimeout(() => space.clearSpeech?.(), ms + 350);
    space.clearSpeech = () => {
      clearInterval(follow);
      clearTimeout(fade);
      clearTimeout(end);
      bubbles.forEach((b) => b.remove());
      for (const el of [space.el, space.crewEl]) el.classList.remove('speaking');
      space.crewMini?.classList.remove('speaking');
      space.clearSpeech = null;
    };
    return recorded;
  }

  api.onSpeech(async (id, rid, text, session) => {
    try {
      const space = spaces.find((sp) => sp.rid === rid);
      if (!space) throw new Error('Robot déplacé ou fermé : réessayez la commande.');
      const tab = session ? space.tabs.find((t) => t.ptyId === session) : space.activeTab;
      await say(space, text, Math.min(15000, Math.max(3500, text.length * 65)), 'cli', tab);
      api.speechResult(id);
    } catch (error) { api.speechResult(id, error.message); }
  });

  api.onRobotOpenFile((id, rid, file) => {
    try {
      const space = spaces.find((sp) => sp.rid === rid);
      if (!space) throw new Error('Robot déplacé ou fermé : réessayez la commande.');
      revealTab(openFile(space, file));
      api.speechResult(id);
    } catch (error) { api.speechResult(id, error.message); }
  });

  api.onRobotRenameTab((id, rid, session, title) => {
    try {
      const space = spaces.find((sp) => sp.rid === rid);
      const tab = space?.tabs.find((t) => t.kind === 'terminal' && t.ptyId === session);
      if (!tab) throw new Error('Onglet déplacé ou fermé : réessayez la commande.');
      setTabTitle(tab, title);
      api.speechResult(id);
    } catch (error) { api.speechResult(id, error.message); }
  });

  api.onRobotAction(async (id, rid, action) => {
    try {
      const space = spaces.find((sp) => sp.rid === rid);
      if (!space) throw new Error('Robot déplacé ou fermé : réessayez la commande.');
      api.speechResult(id, undefined, await RobotActions.apply(space, action));
    } catch (error) { api.speechResult(id, error.message); }
  });

  function speechTab(target) {
    if (!target) return null;
    for (const space of spaces) {
      const tab = space.tabs.find((t) => target.session ? t.ptyId === target.session : t.id === target.id);
      if (tab) return tab;
    }
    return null;
  }

  function speechHistoryContent(entries, deletable = false) {
    return entries.length ? entries.slice().reverse().map((entry) => {
      const tab = entry.tab;
      const available = tab && speechTab(tab);
      const link = tab ? ` <button type="button" class="speech-tab" data-tab-id="${esc(tab.id)}" data-session="${esc(tab.session || '')}" data-no-i18n${available ? '' : ` disabled title="${esc(I18n.t('{0} (indisponible)', tab.title))}"`}>${TabModels.iconHtml(tab.icon)} <span>${esc(tab.title)}</span></button>` : '';
      return `<div class="speech-entry">${deletable ? `<button class="tb-btn speech-delete" data-message-id="${esc(entry.id)}" title="${esc(I18n.t('Supprimer ce message'))}" aria-label="${esc(I18n.t('Supprimer ce message'))}">×</button>` : ''}<small>${esc(new Date(entry.at).toLocaleString())} · ${esc(entry.source)}${link}</small><div data-no-i18n>${esc(entry.text)}</div></div>`;
    }).join('') : esc(I18n.t('Aucun message pour ce robot.'));
  }

  function paginatedSpeechHistory(rid, list, deletable = false, changed = () => {}, selected = () => {}) {
    const controls = h('div', 'speech-pagination');
    const older = h('button', 'tb-btn speech-older', esc(I18n.t('Messages plus anciens')));
    const refresh = h('button', 'tb-btn speech-refresh', esc(I18n.t('Actualiser les messages')));
    const status = h('div', 'speech-history-status');
    status.setAttribute('role', 'status');
    controls.append(older, refresh, status);
    list.after(controls);
    let cursor = null, request = 0, count = 0, retryReset = true;
    const load = async (reset = true) => {
      if (!reset && !cursor) return;
      const current = ++request;
      older.disabled = refresh.disabled = true;
      status.setAttribute('role', 'status');
      status.textContent = I18n.t('Chargement des messages…');
      list.setAttribute('aria-busy', 'true');
      try {
        const page = await api.speechHistory(rid, { cursor: reset ? null : cursor });
        if (current !== request || !list.isConnected) return;
        if (reset) { list.innerHTML = ''; count = 0; }
        if (count === 0) list.innerHTML = '';
        if (page.entries.length) list.insertAdjacentHTML('beforeend', speechHistoryContent(page.entries, deletable));
        count += page.entries.length;
        cursor = page.nextCursor;
        if (!count && !cursor) list.textContent = I18n.t('Aucun message pour ce robot.');
        older.hidden = !cursor;
        older.textContent = I18n.t('Messages plus anciens');
        retryReset = false;
        status.textContent = '';
        changed(count);
      } catch (error) {
        if (current !== request || !list.isConnected) return;
        status.textContent = I18n.t("Impossible de lire l'historique : {0}", error.message);
        status.setAttribute('role', 'alert');
        retryReset = reset;
        older.hidden = false;
        older.textContent = I18n.t('Réessayer les messages');
      } finally {
        if (current === request) {
          older.disabled = refresh.disabled = false;
          list.setAttribute('aria-busy', 'false');
        }
      }
    };
    list.addEventListener('click', (event) => {
      const button = event.target.closest('.speech-tab');
      if (!button || button.disabled) return;
      const tab = speechTab({ id: button.dataset.tabId, session: button.dataset.session });
      if (!tab) {
        button.disabled = true;
        UI.toast(I18n.t('{0} (indisponible)', button.textContent.trim()), { kind: 'error' });
        return;
      }
      selected();
      revealTab(tab);
    });
    older.addEventListener('click', () => load(retryReset));
    refresh.addEventListener('click', () => load());
    return load;
  }

  async function speechHistory(space) {
    const id = `speech-history-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const controller = new AbortController();
    const dialog = UI.dialog({ title: I18n.t('Historique des paroles'), message: `<div id="${id}" class="speech-history"></div>`, ok: 'Fermer', signal: controller.signal });
    const list = document.getElementById(id);
    paginatedSpeechHistory(space.rid, list, false, undefined, () => controller.abort())();
    await dialog;
  }

  function talk(space) {
    space.robotEl.classList.add('talking');
    space.crewRobot?.classList.add('talking');
    space.crewFace.classList.add('busy');
    space.crewMini?.classList.add('busy');
    clearTimeout(space.talkTimer);
    space.talkTimer = setTimeout(() => {
      space.robotEl.classList.remove('talking');
      space.crewRobot?.classList.remove('talking');
      space.crewFace.classList.remove('busy');
      space.crewMini?.classList.remove('busy');
    }, 380);
    // Reste animé quelques secondes, pour ne pas saccader entre deux sorties rapprochées.
    for (const el of [space.robotEl, space.crewRobot]) el?.classList.add('awake');
    clearTimeout(space.restTimer);
    space.restTimer = setTimeout(() => {
      for (const el of [space.robotEl, space.crewRobot]) el?.classList.remove('awake');
    }, 3000);
    wsWalk();
    trackActivity(space);
  }

  // ---------- Son de fin d'activité ----------
  // Le robot est « actif » tant que ses onglets produisent de la sortie. Après quelques secondes de silence,
  // il joue son son. L'écho de la frappe et les sorties trop brèves (invite, complétion) sont ignorés.
  const MIN_ACTIVITY_MS = 3000;
  const ACTIVITY_NOTICE_COOLDOWN_MS = 60000;
  function trackActivity(space) {
    if (!space.sound) return;
    const now = Date.now();
    if (!space.activeSince) {
      if (now - (space.lastInput || 0) < 300) return; // simple écho de ce qu'on tape
      space.activeSince = now;
    }
    space.lastOutput = now;
    clearTimeout(space.quietTimer);
    space.quietTimer = setTimeout(() => activityEnded(space), (space.sound.delay || 5) * 1000);
  }
  function activityEnded(space) {
    const since = space.activeSince;
    space.activeSince = null;
    if (!space.sound || !since || !spaces.includes(space)) return;
    if (space.lastOutput - since < MIN_ACTIVITY_MS) return;
    const now = Date.now();
    if (space.lastActivityNotice != null && now - space.lastActivityNotice < ACTIVITY_NOTICE_COOLDOWN_MS) return;
    space.lastActivityNotice = now;
    playSound(space.sound.id);
    wave(space);
    if (!space.parked && space.screenId === activeScreenId) say(space, 'J\'ai fini !', 2200);
  }
  const playSound = (id) => RobotSounds.play(id, (Settings.data.robotVolume ?? 70) / 100);
  function updateSoundBadge(space) {
    space.soundEl.classList.toggle('hidden', !space.sound);
    if (space.sound) space.soundEl.title = `Son quand le robot a fini : ${RobotSounds.label(space.sound.id)} (après ${space.sound.delay} s de silence)`;
  }
  // ---------- Accès à distance : robots « ouverts » au téléphone / à la tablette ----------
  let remoteOn = false;
  function updateRemoteBadge(space) {
    const open = space.remote !== 'off';
    space.remoteEl.classList.toggle('hidden', !open);
    space.remoteEl.classList.toggle('off', open && !remoteOn);
    const live = open && remoteOn && remoteViewers.has(space.rid);
    if (open) space.remoteEl.title = (space.remote === 'control' ? 'Ouvert à distance : contrôle' : 'Ouvert à distance : lecture seule') + (live ? ' — utilisé sur un autre appareil' : remoteOn ? '' : ' (serveur désactivé dans les réglages)');
    // Petit émetteur sur le robot : ouvert (bleu), utilisé sur un autre appareil (vert, pulsé)
    for (const el of [space.robotEl, space.crewRobot]) {
      if (!el) continue;
      el.classList.toggle('rc-open', open);
      el.classList.toggle('rc-dim', open && !remoteOn);
      el.classList.toggle('rc-live', live);
    }
  }
  api.onRemoteViewers((keys) => { remoteViewers = new Set(Array.isArray(keys) ? keys : []); spaces.forEach(updateRemoteBadge); });
  function setRemote(space, mode) { space.remote = mode; updateRemoteBadge(space); save(); publishRemote(true); }
  let lastPublished = '';
  function publishRemote(force) {
    const robots = spaces.filter((sp) => sp.remote !== 'off').map((sp) => ({
      key: sp.rid, name: sp.name, svg: sp.bot.svg, body: sp.emptyRobot?.innerHTML || undefined, mode: sp.remote, color: sp.bot.color || undefined,
      workspace: ctx.ws ? { root: ctx.ws.root, name: ctx.ws.name, svg: ctx.wsBot?.svg } : null,
      kinds: Object.entries(KIND_INFO).filter(([id]) => TabKinds[id]).map(([id, info]) => ({ id, label: tr(info.label), icon: id === 'terminal' ? '>_' : info.icon, needsRoot: ['explorer', 'tests', 'docker', 'services', 'prisma', 'graphify'].includes(id), needsFile: id === 'editor' })),
      models: TabModels.all('tab').filter((m) => Object.hasOwn(KIND_INFO, m.kind || 'terminal') && TabKinds[m.kind || 'terminal']).map((m) => {
        const spec = TabModels.specFor(m);
        return { id: m.id, name: m.name, kind: spec.kind, fromWs: !!m.fromWs, ...remoteIcon(m.icon, spec.kind), needsRoot: ['explorer', 'tests', 'docker', 'services', 'prisma', 'graphify'].includes(spec.kind) && !spec.root, needsFile: spec.kind === 'editor' && !spec.file };
      }),
      tabs: sp.tabs.map((t) => ({ id: t.id, kind: t.kind, title: t.title, ...remoteIcon(t.icon || t.model?.icon, t.kind), sessionId: t.kind === 'terminal' ? t.ptyId || undefined : undefined, exited: t.exited || undefined, active: t === sp.activeTab || undefined })),
    }));
    const json = JSON.stringify(robots);
    if (!force && json === lastPublished) return;
    lastPublished = json;
    api.remotePublish(robots);
  }
  setInterval(publishRemote, 2000);
  async function refreshRemoteState() {
    try { const i = await api.remoteInfo(); remoteOn = !!i.running || !!i.relay?.connected; } catch { remoteOn = false; }
    spaces.forEach(updateRemoteBadge);
  }
  api.onRemoteChanged(refreshRemoteState);
  refreshRemoteState();
  const findTab = (id) => { for (const sp of spaces) for (const t of sp.tabs) if (t.id === id) return t; return null; };
  const remoteTimers = new Map(); // tabId -> minuteur d'aperçu
  function remoteIcon(icon, kind) {
    const fallback = kind === 'terminal' ? '>_' : KIND_INFO[kind]?.icon || '•';
    if (!icon) return { icon: fallback };
    if (!icon.startsWith('tool:')) return { icon };
    const tool = ToolIcons.get(icon.slice(5));
    if (!tool) return { icon: fallback };
    if (tool.emoji) return { icon: tool.emoji };
    if (tool.src) return { icon: fallback, iconFile: tool.src };
    const svg = ToolIcons.html(icon.slice(5)).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    return { icon: fallback, iconImage: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` };
  }
  async function sendSnapshot(tabId) {
    const tab = findTab(tabId);
    if (!tab || tab.space.remote === 'off') return;
    let snap = null;
    try { mountTab(tab); snap = kindOf(tab).remoteSnapshot ? await kindOf(tab).remoteSnapshot(tab) : null; } catch (e) { snap = { error: String(e.message || e) }; }
    api.remoteSnapshot(tabId, trSnap(snap || { unavailable: true }));
  }
  // Langue de l'interface : traduit les libellés de l'application (jamais les contenus : noms, fichiers, sorties)
  const tr = (s) => (typeof s === 'string' && s && window.I18n?.lang !== 'fr' ? I18n.translate(s) : s);
  function trSnap(snap) {
    if (!snap || window.I18n?.lang === 'fr') return snap;
    const acts = (l) => l?.forEach((a) => { a.label = tr(a.label); a.prompt = tr(a.prompt); });
    snap.summary = tr(snap.summary); snap.textTitle = tr(snap.textTitle); snap.error = tr(snap.error);
    acts(snap.actions); acts(snap.tabs);
    for (const sec of snap.sections || []) {
      sec.title = tr(sec.title); acts(sec.actions);
      for (const it of sec.items || []) { it.badge = tr(it.badge); it.logLabel = tr(it.logLabel); acts(it.actions); }
    }
    return snap;
  }
  api.onRemoteWatch((tabId, on) => {
    clearInterval(remoteTimers.get(tabId));
    remoteTimers.delete(tabId);
    if (!on) return;
    sendSnapshot(tabId);
    if (findTab(tabId)?.kind !== 'terminal') remoteTimers.set(tabId, setInterval(() => sendSnapshot(tabId), 2000));
  });
  api.onRemoteAction(async (reqId, tabId, action, args) => {
    const tab = findTab(tabId);
    let result;
    if (action === 'tab:create') {
      const space = spaces.find((sp) => sp.rid === args?.robotKey);
      try {
        if (!space || space.remote !== 'control') result = { error: 'Robot en lecture seule' };
        else {
          const model = args.modelId ? TabModels.all('tab').find((m) => m.id === args.modelId && !!m.fromWs === !!args.fromWs) : null;
          const spec = model ? TabModels.specFor(model) : { kind: args.kind };
          const root = spec.root || (typeof args.root === 'string' ? args.root.trim() : ctx.ws?.root);
          const file = spec.file || (typeof args.file === 'string' ? args.file.trim() : '');
          if (args.modelId && !model) result = { error: 'Modèle introuvable' };
          else if (!Object.hasOwn(KIND_INFO, spec.kind) || !TabKinds[spec.kind]) result = { error: 'Type d’onglet inconnu' };
          else if (['explorer', 'tests', 'docker', 'services', 'prisma', 'graphify'].includes(spec.kind) && !root) result = { error: 'Dossier du projet requis' };
          else if (spec.kind === 'editor' && !file) result = { error: 'Fichier requis' };
          else {
            const opened = await openKind(space, spec.kind, { ...spec, root, ...(file ? { file } : {}), ...(model ? { title: model.name } : {}) });
            result = opened ? { tabId: opened.id } : { error: 'Ouverture annulée' };
          }
        }
      } catch (e) { result = { error: String(e.message || e) }; }
      result.error = tr(result.error);
      publishRemote(true);
      api.remoteActionResult(reqId, result);
      return;
    }
    // Nom et apparence d'un robot (ouvert en contrôle) depuis le téléphone
    if (action === 'robot:rename' || action === 'robot:looks' || action === 'robot:look') {
      const space = spaces.find((sp) => sp.rid === args?.robotKey);
      if (!space || space.remote !== 'control') result = { error: 'Robot en lecture seule' };
      else if (action === 'robot:rename') {
        const v = typeof args.name === 'string' ? args.name.trim().slice(0, 60) : '';
        space.customName = !!v;
        space.name = v || space.bot.name;
        space.nameEl.textContent = space.name;
        space.crewName.textContent = space.name;
        renderCrew();
        save();
        result = { name: space.name };
      } else {
        // L'icône choisie à la main est conservée quand on change de robot (comme dans l'atelier du PC)
        const kept = space.traits && 'tool' in space.traits ? { tool: space.traits.tool } : null;
        if (action === 'robot:looks') {
          const seeds = [space.seed, ...Array.from({ length: 11 }, () => Robot.randomSeed())];
          result = { looks: seeds.map((seed, i) => {
            const bot = Robot.generate(seed, { legs: true, traits: i === 0 ? space.traits : kept });
            return { seed, name: bot.name, svg: bot.svg, current: i === 0 || undefined };
          }) };
        } else {
          const seed = Number(args.seed);
          if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) result = { error: 'Apparence invalide' };
          else {
            if (seed !== space.seed) {
              space.seed = seed;
              space.traits = kept;
              space.bot = botFor(space);
              applyBot(space);
              renderCrew();
              wave(space);
              say(space, `Salut, je suis ${space.bot.name} !`);
              save();
            }
            result = { name: space.name };
          }
        }
      }
      result.error = tr(result.error);
      publishRemote(true);
      api.remoteActionResult(reqId, result);
      return;
    }
    const readOk = tab && tab.space.remote === 'read' && (kindOf(tab).remoteReadActions || []).includes(action);
    if (!tab || (tab.space.remote !== 'control' && !readOk)) result = { error: 'Robot en lecture seule' };
    else if (action === 'activate') { activateTab(tab, true); result = {}; }
    else if (action === 'tab:close') {
      try {
        await closeTab(tab);
        result = tab.disposed ? {} : { error: 'Fermeture annulée' };
      } catch (e) { result = { error: String(e.message || e) }; }
      publishRemote(true);
    }
    else if (action === 'tab:rename') {
      setTabTitle(tab, typeof args?.title === 'string' ? args.title.trim().slice(0, 120) : '');
      result = {};
      publishRemote(true);
    }
    else if (action === 'tab:icon') {
      const icon = typeof args?.icon === 'string' ? args.icon.trim() : '';
      if (icon.length > 16 || icon.startsWith('tool:')) result = { error: 'Icône invalide' };
      else {
        tab.icon = icon || null;
        const el = tab.el.querySelector('.tab-icon');
        if (el) el.innerHTML = tabIconHtml(tab);
        renderCrewTabs(tab.space);
        save();
        result = {};
        publishRemote(true);
      }
    }
    else if (action === 'tab:move') {
      // Seulement vers une zone ouverte en contrôle à distance : le téléphone ne voit pas les autres
      const target = spaces.find((sp) => sp.rid === args?.robotKey);
      if (!target || target.remote !== 'control') result = { error: 'Zone introuvable ou en lecture seule' };
      else if (target === tab.space) result = {};
      else { moveTab(tab, target); result = {}; }
      publishRemote(true);
    }
    else if (!kindOf(tab).remoteAction) result = { error: 'Action non disponible' };
    else {
      try { mountTab(tab); result = (await kindOf(tab).remoteAction(tab, action, args || {})) || {}; } catch (e) { result = { error: String(e.message || e) }; }
    }
    if (result) { result.error = tr(result.error); result.toast = tr(result.toast); }
    api.remoteActionResult(reqId, result);
    if (tab && !tab.disposed && tab.kind !== 'terminal') setTimeout(() => sendSnapshot(tabId), 150);
  });

  function wave(space) {
    space.robotEl.classList.remove('hello');
    void space.robotEl.offsetWidth;
    space.robotEl.classList.add('hello');
  }

  // ---------- Workspace (badge et robot à jambes) ----------
  const wsBadge = $('#ws-badge');
  let wsWalkTimer = null;
  function wsWalk() {
    wsBadge.classList.add('walking');
    clearTimeout(wsWalkTimer);
    wsWalkTimer = setTimeout(() => wsBadge.classList.remove('walking'), 1200);
  }

  function renderWorkspace() {
    Navigation.refreshWorkspaces();
    document.body.classList.toggle('secondary-window', !!ctx.winId && ctx.winId !== 'main');
    wsBadge.innerHTML = '';
    if (ctx.ws) {
      const bot = Robot.generate(ctx.ws.seed, { legs: true, traits: ctx.ws.robot?.traits, context: { tabKind: activeSpace?.activeTab?.kind } });
      ctx.wsBot = bot;
      const r = h('div', 'robot ws-bot', bot.svg);
      r.style.setProperty('--blink-delay', `-${bot.blinkDelay}s`);
      const txt = h('div', 'ws-text');
      txt.innerHTML = `<span class="ws-name"></span><span class="ws-path"></span>`;
      txt.querySelector('.ws-name').textContent = ctx.ws.name;
      txt.querySelector('.ws-path').textContent = ctx.ws.root;
      wsBadge.append(r, txt, h('span', 'ws-caret', '▾'));
      wsBadge.title = `Workspace ${ctx.ws.name}\n${ctx.ws.root}`;
      wsBadge.style.setProperty('--ws-accent', Themes.spaceAccent(bot));
      document.title = `${ctx.ws.name} — RobotConsole`;
    } else {
      wsBadge.innerHTML = '<span class="brand-dot"></span><span class="ws-name">RobotConsole</span><span class="ws-caret">▾</span>';
      wsBadge.title = 'Ouvrir un workspace…';
      wsBadge.style.removeProperty('--ws-accent');
      document.title = 'RobotConsole';
    }
  }

  async function workspaceMenu(anchor, currentOnly = false) {
    const recentItems = currentOnly ? [] : ctx.recent.filter((r) => !ctx.ws || Platform.pathKey(r.root) !== Platform.pathKey(ctx.ws.root)).map((r) => ({
      label: r.name, hint: r.root.length > 40 ? '…' + r.root.slice(-38) : r.root, icon: '◆', action: () => api.openWorkspace(r.root),
    }));
    const items = [];
    try {
      const opened = currentOnly ? [] : await api.listOpenWorkspaces();
      if (opened.length) {
        items.push({ title: 'Workspaces ouverts' });
        for (const workspace of opened) {
          const suffix = workspace.winId === 'main' ? '' : ` · ${I18n.t('Fenêtre {0}', workspace.winId.slice(1, 4).toUpperCase())}`;
          items.push({
            label: workspace.name + suffix, icon: '◆', checked: workspace.current, disabled: workspace.current,
            hint: workspace.root ? (workspace.root.length > 40 ? '…' + workspace.root.slice(-38) : workspace.root) : '',
            action: async () => {
              try { await api.focusWindow(workspace.wcId); }
              catch (error) { UI.toast(error.message, { kind: 'error' }); }
            },
          });
        }
        items.push('-');
      }
    } catch (error) { UI.toast(error.message, { kind: 'error' }); }
    if (ctx.ws) {
      items.push({ title: `Workspace : ${ctx.ws.name}` });
      items.push({ label: 'Renommer le workspace…', icon: '✎', action: renameWorkspace });
      items.push({ label: 'Personnaliser le robot du workspace…', icon: '🛠', action: workspaceStudio });
      items.push({ label: 'Nouveau robot pour le workspace', icon: '🎲', action: rerollWorkspace });
      items.push({ label: 'Configuration (.robot)', icon: '⚙', submenu: [
        { label: 'Modifier workspace.json', action: () => openFile(ensureSpace(), Platform.joinPath(ctx.ws.root, '.robot', 'workspace.json')) },
        { label: 'Modifier services.json', action: () => openFile(ensureSpace(), Platform.joinPath(ctx.ws.root, '.robot', 'services.json')) },
        { label: 'Explorer le dossier .robot', action: () => openTab(ensureSpace(), { kind: 'explorer', root: Platform.joinPath(ctx.ws.root, '.robot') }) },
        { label: "Ouvrir dans l'Explorateur Windows", action: () => api.revealWorkspace() },
      ] });
      items.push('-');
    }
    items.push({ label: ctx.ws ? 'Ouvrir un autre workspace…' : 'Ouvrir un dossier comme workspace…', icon: '📂', hint: 'Ctrl+O', action: pickWorkspace });
    if (recentItems.length) items.push({ label: 'Workspaces récents', icon: '🕘', submenu: recentItems });
    if (!currentOnly && ctx.remoteSupport) {
      // La liste est relue : elle a pu changer depuis l'ouverture de la fenêtre.
      const openRemote = (entry) => api.openRemoteWorkspace(entry).catch((error) => UI.toast(error.message, { kind: 'error' }));
      const { remotes } = await api.context();
      if (remotes.length) items.push({ label: 'Workspaces distants', icon: '🌐', submenu: remotes.map((entry) => ({
        label: entry.name, hint: entry.target, icon: '◆', action: () => openRemote(entry),
      })) });
      items.push({ label: 'Nouveau workspace distant…', icon: '🌐', action: () => openRemote() });
    }
    if (ctx.ws) items.push({ label: 'Fenêtre sans workspace', icon: '🗗', action: () => api.newWindow() });
    if (ctx.ws) { items.push('-'); items.push({ label: 'Fermer le workspace', icon: '✕', danger: true, action: () => api.closeWorkspace() }); }
    UI.menu(items, anchor?.getBoundingClientRect ? anchor : wsBadge);
  }

  async function pickWorkspace() {
    const p = await api.pickWorkspace();
    if (p) api.openWorkspace(p);
  }
  async function renameWorkspace() {
    const v = await UI.prompt('Nom du workspace', ctx.ws.name);
    if (!v) return;
    ctx.ws = await api.updateWorkspace({ name: v });
    renderWorkspace();
  }
  async function rerollWorkspace() {
    ctx.ws = await api.updateWorkspace({ seed: Robot.randomSeed() });
    renderWorkspace();
    wsWalk();
  }

  // ---------- Espaces ----------
  function createSpace(opts = {}) {
    const space = {
      id: nid('s'),
      seed: opts.seed ?? Robot.randomSeed(),
      customName: !!opts.name,
      name: opts.name || '',
      tabs: [],
      activeTab: null,
      lastShell: null,
      parked: !!opts.parked,
      asleep: !!opts.asleep, // réduit dans la barre des robots (double-clic sur le robot)
      traits: opts.traits || null, // réglages de l'atelier (sinon : tirage de la graine)
      icon: opts.icon || null, // icône de la zone (modèle de zone ou choix manuel)
      sound: opts.sound || null, // son joué quand le robot a fini de travailler : { id, delay }
      voice: opts.voice === true,
      mic: opts.mic === true, // micro actif : le robot porte son équipement et peut être dicté
      voiceName: typeof opts.voiceName === 'string' ? opts.voiceName : '',
      remote: ['off', 'read', 'control'].includes(opts.remote) ? opts.remote : DEFAULT_REMOTE, // accès depuis un téléphone / une tablette
      rid: /^[a-z0-9]{6,16}$/.test(opts.rid || '') && !spaces.some((x) => x.rid === opts.rid) ? opts.rid : Math.random().toString(36).slice(2, 10), // identifiant stable (lien / QR code du robot)
      screenId: opts.screenId || activeScreenId,
    };
    space.bot = botFor(space);

    const el = h('section', 'space');
    const head = h('div', 'space-head');
    const robotEl = h('div', 'robot');
    robotEl.title = 'Changer de robot · glisser pour déplacer l\'espace';
    const iconEl = h('button', 'space-icon');
    iconEl.title = 'Icône de la zone · cliquer pour la changer';
    const nameEl = h('div', 'space-name');
    nameEl.title = 'Double-clic pour renommer · glisser pour déplacer';
    const soundEl = h('button', 'space-sound hidden', '🔔');
    soundEl.addEventListener('click', (e) => { e.stopPropagation(); openRobotModal(space, 'edit', 'sound'); });
    const remoteEl = h('button', 'space-remote hidden', '📡');
    remoteEl.addEventListener('click', (e) => { e.stopPropagation(); openRobotModal(space, 'edit', 'share'); });
    const tabsEl = h('div', 'tabs');
    // Barre d'onglets défilante : flèches + liste quand les onglets débordent
    const tabsWrap = h('div', 'tabs-wrap');
    const scrollL = h('button', 'tabs-scroll left', '‹');
    const scrollR = h('button', 'tabs-scroll right', '›');
    const tabsList = h('button', 'tabs-list', '⌄');
    scrollL.title = 'Onglets précédents';
    scrollR.title = 'Onglets suivants';
    tabsList.title = 'Tous les onglets';
    tabsWrap.append(scrollL, tabsEl, scrollR, tabsList);
    const addWrap = h('div', 'add-tab');
    const addBtn = h('button', 'icon-btn robot-action-btn', UI.robotActionIcon('add'));
    shortcutTitle(addBtn, 'Nouveau terminal', 'tabNew');
    const addMenuBtn = h('button', 'icon-btn', '▼');
    addMenuBtn.title = 'Ajouter un onglet : terminal, explorateur, tests, Docker, services, Graphify…';
    const modelsBtn = h('button', 'icon-btn robot-action-btn space-models-btn', UI.robotActionIcon('model'));
    modelsBtn.title = 'Ouvrir un modèle d\'onglet dans cet espace';
    modelsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const zones = TabModels.all('zone');
      UI.menu([
        { title: `Modèles d'onglet · ${space.name}` },
        ...TabModels.menuItems(space),
        zones.length && '-',
        zones.length && { label: 'Onglets d\'un modèle de zone', icon: '🗂', submenu: TabModels.zoneMenuItems(space) },
      ], modelsBtn);
    });
    addWrap.append(addBtn, addMenuBtn, modelsBtn);
    const promptBtn = h('button', 'icon-btn robot-action-btn space-prompt-btn', UI.robotActionIcon('rename'));
    shortcutTitle(promptBtn, 'Rédiger un prompt', 'prompt');
    promptBtn.setAttribute('aria-label', 'Rédiger un prompt');
    promptBtn.disabled = true;
    promptBtn.addEventListener('click', () => {
      const tab = space.activeTab;
      if (tab?.kind !== 'terminal') return;
      mountTab(tab);
      PromptEditor.open(tab);
    });
    // Micro : dictée dans n'importe quel type d'onglet (terminal → éditeur de prompt avec le robot)
    const micBtn = h('button', 'icon-btn robot-action-btn space-mic-btn', UI.robotActionIcon('mic'));
    shortcutTitle(micBtn, 'Parler au robot', 'voice');
    micBtn.setAttribute('aria-label', 'Parler au robot');
    micBtn.addEventListener('mousedown', (e) => e.preventDefault());
    micBtn.addEventListener('click', () => { setActiveSpace(space, false); giveMic(space); voiceFor(space.activeTab, space); });
    const parkBtn = h('button', 'icon-btn robot-action-btn space-park-btn', UI.robotActionIcon('sleep'));
    parkBtn.title = 'Ranger l\'espace : le robot attend en haut, les terminaux continuent';
    const maxBtn = h('button', 'icon-btn robot-action-btn', UI.robotActionIcon('expand'));
    shortcutTitle(maxBtn, 'Agrandir / restaurer', 'maximize');
    const closeBtn = h('button', 'icon-btn robot-action-btn danger', UI.robotActionIcon('close'));
    closeBtn.title = "Fermer l'espace (arrête ses terminaux)";
    head.append(robotEl, iconEl, nameEl, soundEl, remoteEl, tabsWrap, addWrap, micBtn, promptBtn, parkBtn, maxBtn, closeBtn);

    const host = h('div', 'term-host');
    const empty = h('div', 'empty');
    const emptyRobot = h('div', 'robot');
    const emptyKinds = h('div', 'empty-actions');
    const emptyModels = h('div', 'empty-models');
    empty.append(emptyRobot, h('div', '', 'Cet espace est vide'), emptyKinds, emptyModels);
    host.appendChild(empty);
    el.append(head, host);

    // Barre des robots : visage du robot + icônes des onglets ouverts
    const crewItem = h('div', 'crew-item');
    const crewFace = h('div', 'crew-bot');
    const crewIcon = h('span', 'crew-zone-icon');
    const crewTabs = h('div', 'crew-tabs');
    const crewName = h('div', 'crew-name');
    const crewInfo = h('div', 'crew-info'); // display: contents, sauf pour le style « Étiquettes »
    crewInfo.append(crewName, crewTabs);
    crewItem.append(crewFace, crewIcon, crewInfo);
    Object.assign(space, { micBtn, el, head, robotEl, iconEl, crewIcon, nameEl, soundEl, remoteEl, tabsEl, tabsWrap, host, empty, emptyRobot, emptyKinds, emptyModels, promptBtn, crewEl: crewItem, crewFace, crewTabs, crewName });
    applyBot(space);
    applyIcon(space);
    updateSoundBadge(space);
    updateRemoteBadge(space);
    fillEmpty(space);

    // Défilement des onglets
    const scrollBy = (dx) => tabsEl.scrollBy({ left: dx, behavior: 'smooth' });
    scrollL.addEventListener('click', () => scrollBy(-tabsEl.clientWidth * 0.7));
    scrollR.addEventListener('click', () => scrollBy(tabsEl.clientWidth * 0.7));
    tabsList.addEventListener('click', () => UI.menu([{ title: `Onglets de ${space.name}` }, ...space.tabs.map((t) => ({ label: t.title, icon: tabIconText(t), checked: t === space.activeTab, action: () => activateTab(t, true) }))], tabsList));
    tabsEl.addEventListener('wheel', (e) => { if (tabsEl.scrollWidth > tabsEl.clientWidth) { tabsEl.scrollLeft += e.deltaY || e.deltaX; e.preventDefault(); } }, { passive: false });
    tabsEl.addEventListener('scroll', () => updateTabsOverflow(space));
    new ResizeObserver(() => updateTabsOverflow(space)).observe(tabsEl);
    makeTabDropZone(space);

    el.addEventListener('mousedown', () => setActiveSpace(space, false), true);
    el.addEventListener('focusin', () => setActiveSpace(space, false));
    robotEl.addEventListener('click', (e) => { e.stopPropagation(); openRobotModal(space, 'edit'); });
    nameEl.addEventListener('dblclick', () => renameSpace(space));
    iconEl.addEventListener('click', (e) => { e.stopPropagation(); chooseSpaceIcon(space, iconEl); });
    head.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.tab')) return;
      e.preventDefault();
      UI.menu(spaceMenuItems(space), e.clientX, e.clientY);
    });
    addBtn.addEventListener('click', () => openTab(space));
    addMenuBtn.addEventListener('click', (e) => { e.stopPropagation(); UI.menu(kindItems(space), addMenuBtn); });
    parkBtn.addEventListener('click', () => parkSpace(space));
    maxBtn.addEventListener('click', () => toggleMaximize(space));
    closeBtn.addEventListener('click', () => {
      if (space.tabs.length && !space.confirmClose) {
        space.confirmClose = true;
        say(space, 'Cliquez encore pour fermer cet espace', 1800);
        setTimeout(() => { space.confirmClose = false; }, 2200);
        return;
      }
      closeSpace(space);
    });

    // Glisser-déposer : poignées = robot et nom
    for (const handle of [robotEl, nameEl]) makeDragSource(handle, space);
    el.addEventListener('dragover', (e) => {
      if (!Layout.dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      Layout.overSpace(space.id, e);
    });
    el.addEventListener('drop', (e) => { if (Layout.dragging) { e.preventDefault(); Layout.drop(); } });

    crewFace.addEventListener('click', () => {
      hideTip();
      ensureScreen(space);
      if (space.parked) return unparkSpace(space);
      if (maximized && maximized !== space) { maximized = space; renderLayout(); }
      setActiveSpace(space, true);
      wave(space);
    });
    crewFace.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (Date.now() - (space.wokeAt || 0) < 600) return;
      toggleSleep(space);
    });
    crewItem.addEventListener('contextmenu', (e) => { e.preventDefault(); hideTip(); UI.menu(spaceMenuItems(space), e.clientX, e.clientY); });
    crewFace.addEventListener('mouseenter', () => showTip(space));
    crewFace.addEventListener('mouseleave', hideTip);
    makeDragSource(crewItem, space);
    makeCrewDropTarget(crewItem, space);

    new ResizeObserver(() => resizeTab(space.activeTab)).observe(host);
    spaces.push(space);
    updateEmpty(space);
    return space;
  }

  // Icône de la zone : à côté du nom (en-tête) et sur le robot (barre du haut)
  function applyIcon(space) {
    const html = space.icon ? TabModels.iconHtml(space.icon) : '';
    space.iconEl.innerHTML = html;
    space.iconEl.classList.toggle('hidden', !space.icon);
    space.crewIcon.innerHTML = html;
    space.crewIcon.classList.toggle('hidden', !space.icon);
  }
  function chooseSpaceIcon(space, anchor) {
    TabModels.pickIcon(anchor || space.robotEl, (ic) => { space.icon = ic; applyIcon(space); save(); }, true);
  }

  // Ajoute un espace dans la disposition (à côté de l'espace actif)
  function placeSpace(space, nearId) {
    if (!space.parked) Layout.add(space.id, nearId ?? activeSpace?.id);
    renderLayout();
    renderCrew();
  }

  // Robot « endormi » : sa zone quitte l'écran (comme « Ranger ») et le robot se réduit dans la barre,
  // ses onglets résumés par un badge. Un clic sur le robot (ou un de ses onglets) le réveille.
  function toggleSleep(space) {
    hideTip();
    if (space.asleep) return wakeSpace(space);
    space.asleep = true;
    applyBot(space);
    if (!space.parked) parkSpace(space);
    else { renderCrewTabs(space); save(); }
  }
  function wakeSpace(space) {
    if (space.parked) return unparkSpace(space); // unparkSpace réveille le robot
    space.asleep = false;
    space.wokeAt = Date.now();
    applyBot(space);
    renderCrewTabs(space);
    wave(space);
    save();
  }

  function spaceMenuItems(space) {
    return [
      { title: I18n.t('Zone « {0} »', space.name) },
      { label: 'Renommer…', icon: '✎', action: () => renameSpace(space) },
      { label: 'Changer de robot…', icon: '🤖', action: () => openRobotModal(space, 'edit') },
      { label: space.icon ? 'Changer l\'icône…' : 'Ajouter une icône…', icon: space.icon ? TabModels.iconHtml(space.icon) : '🏷', action: () => chooseSpaceIcon(space, space.icon ? space.iconEl : space.nameEl) },
      { label: 'Personnaliser le robot (atelier)…', icon: '🛠', action: () => spaceStudio(space) },
      { label: 'Historique des paroles', icon: '💬', action: () => speechHistory(space) },
      { label: space.sound ? `Son de fin : ${RobotSounds.label(space.sound.id)}` : 'Son quand le robot a fini…', icon: '🔔', action: () => showRobotPicker(space, space.robotEl, 'sound') },
      { label: 'Ajouter', icon: '＋', submenu: kindItems(space) },
      { label: space.remote === 'off' ? 'Accès à distance…' : `Accès à distance : ${space.remote === 'control' ? 'contrôle' : 'lecture seule'}`, icon: '📡', action: () => showRobotPicker(space, space.robotEl, 'share') },
      TabModels.saveMenuItem('zone', () => snapshotSpace(space)),
      { label: 'Sortir dans une nouvelle fenêtre', icon: '🗗', action: () => detachSpace(space) },
      { label: 'Déplacer vers une autre fenêtre…', icon: '⧉', action: () => { const r = space.robotEl.getBoundingClientRect(); moveToWindowMenu(space, r.left, r.bottom + 4); } },
      { label: 'Envoyer vers l\'écran', icon: '▣', submenu: [
        ...screens.map((sc, i) => ({ label: `${i + 1} · ${sc.name}`, checked: sc.id === space.screenId, disabled: sc.id === space.screenId, action: () => moveSpaceToScreen(space, sc.id) })),
        '-',
        { label: 'Nouvel écran', icon: '＋', action: () => { const sc = { id: `sc${++screenSeq}-${Date.now().toString(36)}`, name: `Écran ${screens.length + 1}`, tree: null, maximizedId: null }; screens.push(sc); moveSpaceToScreen(space, sc.id); switchScreen(sc.id); } },
      ] },
      '-',
      space.parked ? { label: 'Ressortir l\'espace', icon: UI.robotActionIcon('wake'), action: () => unparkSpace(space) } : { label: 'Ranger l\'espace', icon: UI.robotActionIcon('sleep'), action: () => parkSpace(space) },
      { label: space.asleep ? 'Réveiller le robot' : 'Endormir le robot (barre des robots)', icon: UI.robotActionIcon(space.asleep ? 'wake' : 'sleep'), hint: 'double-clic', action: () => toggleSleep(space) },
      !space.parked && { label: maximized === space ? 'Restaurer' : 'Agrandir', icon: '⤢', hint: shortcutHint('maximize'), action: () => toggleMaximize(space) },
      !space.parked && { label: 'Ancrer', icon: '⊞', submenu: ['left', 'right', 'top', 'bottom'].map((side) => ({ label: { left: 'Tout à gauche', right: 'Tout à droite', top: 'Tout en haut', bottom: 'Tout en bas' }[side], action: () => { Layout.dock(space.id, null, side); renderLayout(); save(); } })) },
      '-',
      { label: 'Fermer l\'espace', icon: '✕', danger: true, action: async () => { if (!space.tabs.length || await UI.confirm('Fermer l\'espace ?', `Les ${space.tabs.length} onglet(s) de « ${esc(space.name)} » seront fermés et leurs terminaux arrêtés.`, { ok: 'Fermer', danger: true })) closeSpace(space); } },
    ];
  }

  function renameSpace(space) {
    editInline(space.nameEl, (v) => {
      space.customName = !!v;
      space.name = v || space.bot.name;
      space.nameEl.textContent = space.name;
      space.crewName.textContent = space.name;
      renderCrew();
      save();
    });
  }

  async function canCloseSpace(space) {
    for (const t of [...space.tabs]) if (t.mounted !== false && kindOf(t).canClose && !(await kindOf(t).canClose(t))) return;
    return true;
  }

  async function closeSpace(space, released, checked = false) {
    if (!checked && !(await canCloseSpace(space))) return;
    for (const t of [...space.tabs]) closeTab(t, true);
    space.clearSpeech?.();
    const i = spaces.indexOf(space);
    spaces.splice(i, 1);
    Layout.remove(space.id);
    space.el.remove();
    space.crewEl.remove();
    if (maximized === space) maximized = null;
    if (activeSpace === space) activeSpace = null;
    if (!spaces.length) { const s = createSpace(); placeSpace(s); openTab(s); }
    if (!activeSpace) setActiveSpace(nearestVisible(i - 1), true);
    renderLayout();
    renderCrew();
    save();
  }

  // Retire un espace de cette fenêtre sans arrêter ses terminaux (il part ailleurs)
  function releaseSpace(space) {
    space.tabs.forEach((t) => { if (t.kind === 'terminal' && t.ptyId) t.attachOnly = true; });
    closeSpace(space, true);
  }
  // Sortir un espace dans une nouvelle fenêtre (à la position du pointeur si fournie)
  function detachSpace(space, at) {
    api.detachSpace(payloadFor([space]), at);
    releaseSpace(space);
  }
  async function moveToWindowMenu(space, x, y) {
    const wins = await api.listWindows();
    UI.menu([
      { title: `Déplacer « ${space.name} » vers…` },
      ...wins.map((w) => ({ label: w.title, icon: '🗗', action: () => { api.sendSpaces(w.wcId, payloadFor([space])); releaseSpace(space); } })),
      wins.length ? '-' : null,
      { label: 'Nouvelle fenêtre', icon: '＋', action: () => detachSpace(space) },
    ], x, y);
  }
  // Espaces reçus d'une autre fenêtre
  function receiveSpaces(state) {
    let last = null;
    for (const ss of state.spaces || []) {
      const sp = createSpace({ seed: ss.seed, name: ss.name, traits: ss.traits, icon: ss.icon, sound: ss.sound, voice: ss.voice, mic: ss.mic, voiceName: ss.voiceName, remote: ss.remote, rid: ss.rid, asleep: ss.asleep, screenId: activeScreenId });
      for (const t of ss.tabs || []) { const { title, ...spec } = t; openTab(sp, { kind: 'terminal', ...spec }, { title }); }
      const at = sp.tabs[ss.activeTab] || sp.tabs[0];
      if (at) activateTab(at, false);
      placeSpace(sp);
      last = sp;
    }
    if (last) { setActiveSpace(last, true); wave(last); setTimeout(() => say(last, 'Me voici dans cette fenêtre !', 1800), 120); }
    save();
  }

  const visibleSpaces = () => spaces.filter((s) => !s.parked && s.screenId === activeScreenId);
  function nearestVisible(i) {
    for (let k = Math.min(i, spaces.length - 1); k >= 0; k--) if (!spaces[k].parked && spaces[k].screenId === activeScreenId) return spaces[k];
    return visibleSpaces()[0] || null;
  }

  // ---------- Écrans (bureaux virtuels) ----------
  const curScreen = () => screens.find((sc) => sc.id === activeScreenId) || screens[0];
  function syncScreen() {
    const sc = curScreen();
    sc.tree = Layout.tree;
    sc.maximizedId = maximized?.id || null;
  }
  // Couleur d'un écran : choisie, sinon une couleur de la palette selon sa position
  const SCREEN_COLORS = [
    ['#4f8cff', 'Bleu'], ['#22c55e', 'Vert'], ['#f59e0b', 'Ambre'], ['#ec4899', 'Rose'], ['#a855f7', 'Violet'],
    ['#14b8a6', 'Turquoise'], ['#ef4444', 'Rouge'], ['#eab308', 'Jaune'], ['#06b6d4', 'Cyan'], ['#f97316', 'Orange'],
    ['#84cc16', 'Citron vert'], ['#94a3b8', 'Gris'],
  ];
  const screenColor = (sc, i = screens.indexOf(sc)) => sc.color || SCREEN_COLORS[Math.max(0, i) % SCREEN_COLORS.length][0];
  function applyScreenColor() { spacesEl.style.setProperty('--screen-color', screenColor(curScreen())); }
  function setScreenColor(sc, color) { sc.color = color; renderCrew(); applyScreenColor(); save(); }
  function pickScreenColor(sc, anchor) {
    UI.closeMenus();
    document.querySelectorAll('.sc-colors').forEach((x) => x.remove());
    const box = h('div', 'menu sc-colors');
    box.appendChild(h('div', 'menu-title', `Couleur de ${esc(sc.name)}`));
    const grid = h('div', 'sc-color-grid');
    for (const [c, label] of SCREEN_COLORS) {
      const b = h('button', 'sc-swatch' + (screenColor(sc) === c ? ' on' : ''));
      b.style.background = c;
      b.title = label;
      b.addEventListener('click', () => { done(); setScreenColor(sc, c); });
      grid.appendChild(b);
    }
    const custom = h('input', 'sc-custom');
    custom.type = 'color';
    custom.value = screenColor(sc);
    custom.title = 'Couleur personnalisée';
    custom.addEventListener('input', () => setScreenColor(sc, custom.value));
    grid.appendChild(custom);
    box.appendChild(grid);
    const auto = h('button', 'tb-btn small', '↺ Couleur automatique');
    auto.disabled = !sc.color;
    auto.addEventListener('click', () => { done(); setScreenColor(sc, null); });
    box.appendChild(auto);
    document.body.appendChild(box);
    const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y };
    box.style.left = `${Math.max(6, Math.min(r.left, innerWidth - box.offsetWidth - 6))}px`;
    box.style.top = `${r.bottom + 4}px`;
    const off = (e) => { if (!box.contains(e.target)) done(); };
    const done = () => { box.remove(); document.removeEventListener('mousedown', off, true); };
    setTimeout(() => document.addEventListener('mousedown', off, true), 0);
  }

  function switchScreen(id) {
    if (id === activeScreenId || !screens.some((sc) => sc.id === id)) return;
    syncScreen();
    const from = screens.findIndex((sc) => sc.id === activeScreenId);
    const to = screens.findIndex((sc) => sc.id === id);
    activeScreenId = id;
    const sc = curScreen();
    Layout.set(sc.tree ? JSON.parse(JSON.stringify(sc.tree)) : null);
    maximized = sc.maximizedId ? byId(sc.maximizedId) : null;
    activeSpace?.el.classList.remove('active');
    activeSpace = null;
    renderLayout();
    spacesEl.classList.remove('slide-left', 'slide-right');
    void spacesEl.offsetWidth;
    spacesEl.classList.add(to > from ? 'slide-left' : 'slide-right');
    const first = visibleSpaces()[0];
    if (first) setActiveSpace(first, true);
    renderCrew();
    flashScreenName(sc, to);
    save();
  }
  function flashScreenName(sc, i) {
    const f = h('div', 'screen-flash');
    f.innerHTML = `<b>${i + 1}</b><span></span>`;
    f.querySelector('span').textContent = sc.name;
    document.body.appendChild(f);
    setTimeout(() => f.classList.add('out'), 700);
    setTimeout(() => f.remove(), 1100);
  }
  function addScreen() {
    const sc = { id: `sc${++screenSeq}-${Date.now().toString(36)}`, name: `Écran ${screens.length + 1}`, tree: null, maximizedId: null };
    screens.push(sc);
    switchScreen(sc.id);
    return sc;
  }
  function ensureScreen(space) { if (space && space.screenId !== activeScreenId) switchScreen(space.screenId); }
  function moveSpaceToScreen(space, screenId) {
    if (space.screenId === screenId) return;
    if (space.screenId === activeScreenId) {
      Layout.remove(space.id);
      space.el.remove();
      if (maximized === space) maximized = null;
      if (activeSpace === space) { space.el.classList.remove('active'); activeSpace = null; }
    } else {
      // retire la feuille de l'arbre mémorisé de son ancien écran
      const old = screens.find((sc) => sc.id === space.screenId);
      if (old?.tree) { Layout.set(old.tree); Layout.remove(space.id); old.tree = Layout.tree; Layout.set(curScreen().tree); }
    }
    space.screenId = screenId;
    renderLayout();
    renderCrew();
    if (!activeSpace) setActiveSpace(visibleSpaces()[0], true);
    const sc = screens.find((x) => x.id === screenId);
    UI.toast(`« ${space.name} » envoyé sur ${sc.name}`, { ms: 1600 });
    save();
  }
  async function removeScreen(sc) {
    if (screens.length < 2 || !screens.includes(sc)) return;
    const i = screens.indexOf(sc);
    let target = screens[i === 0 ? 1 : i - 1];
    const inside = spaces.filter((sp) => sp.screenId === sc.id);
    let action = 'move';
    if (inside.length) {
      action = await UI.dialog({
        title: 'Supprimer l\'écran ?',
        message: I18n.t('Que faire des {0} zone(s) de <b>{1}</b> ?<br>Fermer les zones ferme leurs onglets et arrête leurs terminaux.', inside.length, esc(sc.name)),
        choices: [
          { label: 'Tout fermer', value: 'close', danger: true },
          { label: 'Déplacer vers un autre écran…', value: 'move', primary: true },
        ],
      });
      if (!action) return;
      if (action === 'move') {
        const targetId = await UI.dialog({
          title: 'Écran de destination',
          message: 'Choisissez l\'écran qui recevra les zones.',
          options: screens.filter((other) => other.id !== sc.id).map((other) => ({ label: other.name, value: other.id })),
          value: target.id,
          ok: 'Déplacer et supprimer l\'écran',
        });
        if (!targetId) return;
        target = screens.find((other) => other.id === targetId && other.id !== sc.id);
        if (!target) return;
      } else {
        // Vérifie tous les onglets avant de fermer la moindre zone.
        for (const sp of inside) if (!(await canCloseSpace(sp))) return;
      }
    }
    if (sc.id === activeScreenId) switchScreen(target.id);
    for (const sp of inside) {
      if (action === 'close') await closeSpace(sp, false, true);
      else moveSpaceToScreen(sp, target.id);
    }
    screens.splice(screens.indexOf(sc), 1);
    renderCrew();
    save();
  }
  function screenMenu(sc) {
    const i = screens.indexOf(sc);
    return [
      { title: I18n.t('Écran « {0} »', sc.name) },
      { label: 'Afficher', icon: '▣', hint: shortcutHint(`screen${i + 1}`), disabled: sc.id === activeScreenId, action: () => switchScreen(sc.id) },
      { label: 'Renommer…', icon: '✎', action: async () => { const v = await UI.prompt('Nom de l\'écran', sc.name); if (v) { sc.name = v; renderCrew(); save(); } } },
      { label: sc.folded ? 'Déplier dans la barre' : 'Plier dans la barre', icon: sc.folded ? '▸' : '◂', action: () => toggleFoldScreen(sc) },
      { label: 'Couleur de l\'écran…', icon: `<span class="sc-dot" style="background:${screenColor(sc)}"></span>`, action: () => pickScreenColor(sc, crewEl.querySelector(`[data-screen-id="${sc.id}"]`) || crewEl) },
      { label: 'Ajouter un espace sur cet écran', icon: '＋', action: () => { switchScreen(sc.id); openKind(null, 'terminal'); } },
      { label: 'Ajouter une zone depuis un modèle', icon: '🗂', submenu: TabModels.all('zone').map((z) => ({ label: z.name, icon: TabModels.iconHtml(z.icon || '🗂'), hint: TabModels.summary('zone', z), action: () => { switchScreen(sc.id); openZoneModel(z, null); } })).concat(TabModels.all('zone').length ? [] : [{ label: 'Aucun modèle de zone', disabled: true }]) },
      TabModels.saveMenuItem('screen', () => snapshotScreen(sc)),
      { label: 'Nouvel écran depuis un modèle', icon: '▣', submenu: TabModels.screenMenuItems() },
      '-',
      { label: 'Déplacer vers la gauche', icon: '←', disabled: i === 0, action: () => { screens.splice(i, 1); screens.splice(i - 1, 0, sc); renderCrew(); save(); } },
      { label: 'Déplacer vers la droite', icon: '→', disabled: i === screens.length - 1, action: () => { screens.splice(i, 1); screens.splice(i + 1, 0, sc); renderCrew(); save(); } },
      '-',
      { label: 'Supprimer l\'écran', icon: '✕', danger: true, disabled: screens.length < 2, action: () => removeScreen(sc) },
    ];
  }

  function parkSpace(space) {
    space.parked = true;
    Layout.remove(space.id);
    space.el.remove();
    if (maximized === space) maximized = null;
    if (activeSpace === space) {
      space.el.classList.remove('active');
      activeSpace = null;
      setActiveSpace(nearestVisible(spaces.indexOf(space)), true);
    }
    renderLayout();
    renderCrew();
    save();
  }

  function unparkSpace(space, dockTo) {
    ensureScreen(space);
    space.parked = false;
    if (space.asleep) { space.asleep = false; space.wokeAt = Date.now(); applyBot(space); }
    if (maximized) maximized = null;
    if (dockTo) Layout.dock(space.id, dockTo.targetId, dockTo.side);
    else Layout.add(space.id, activeSpace?.id);
    renderLayout();
    setActiveSpace(space, true);
    renderCrew();
    wave(space);
    setTimeout(() => say(space, 'Me revoilà !', 1500), 80);
    save();
  }

  function setActiveSpace(space, focus) {
    if (!space || space.parked || space.screenId !== activeScreenId) return;
    if (activeSpace !== space) {
      activeSpace?.el.classList.remove('active');
      activeSpace = space;
      space.el.classList.add('active');
      renderCrew();
      save();
    }
    if (focus && space.activeTab && !restoring) {
      mountTab(space.activeTab);
      if (!CommandPalette.isOpen) kindOf(space.activeTab).focus(space.activeTab);
    }
  }

  function toggleMaximize(space) {
    maximized = maximized === space ? null : space;
    renderLayout();
    setActiveSpace(space, true);
    save();
  }

  function toggleFoldScreen(sc) { sc.folded = !sc.folded; renderCrew(); save(); }

  let dragScreen = null;
  function renderCrew() {
    Navigation.refresh();
    applyScreenColor();
    const keepScroll = crewEl.scrollLeft;
    crewEl.innerHTML = '';
    screens.forEach((sc, i) => {
      const g = h('div', 'screen-group' + (sc.id === activeScreenId ? ' current' : '') + (sc.folded ? ' folded' : ''));
      g.style.setProperty('--screen-color', screenColor(sc, i));
      g.dataset.screenId = sc.id;
      const lab = h('button', 'screen-label', String(i + 1));
      lab.setAttribute('aria-label', `Set de zones ${i + 1} : ${sc.name}`);
      lab.setAttribute('aria-pressed', String(sc.id === activeScreenId));
      shortcutTitle(lab, sc.name, `screen${i + 1}`, ' · clic droit : options');
      lab.addEventListener('click', () => switchScreen(sc.id));
      // Glisser le numéro d'un écran pour le réordonner
      lab.draggable = true;
      lab.addEventListener('dragstart', (e) => {
        dragScreen = sc;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-rc-screen', sc.id);
        e.dataTransfer.setDragImage(g, 12, 12);
        hideTip();
        requestAnimationFrame(() => g.classList.add('screen-dragging'));
      });
      lab.addEventListener('dragend', () => {
        dragScreen = null;
        for (const el of crewEl.querySelectorAll('.screen-group')) el.classList.remove('screen-dragging', 'screen-drop-before', 'screen-drop-after');
      });
      lab.addEventListener('dblclick', async () => { const v = await UI.prompt('Nom de l\'écran', sc.name); if (v) { sc.name = v; renderCrew(); save(); } });
      g.addEventListener('contextmenu', (e) => { if (e.target.closest('.crew-item')) return; e.preventDefault(); UI.menu(screenMenu(sc), e.clientX, e.clientY); });
      g.appendChild(lab);
      const list = spaces.filter((s) => s.screenId === sc.id);
      const fold = h('button', 'screen-fold', sc.folded ? '▸' : '◂');
      fold.title = sc.folded ? `Déplier « ${sc.name} »` : `Plier « ${sc.name} » (petits carrés)`;
      fold.setAttribute('aria-label', fold.title);
      fold.setAttribute('aria-expanded', String(!sc.folded));
      fold.addEventListener('click', (e) => { e.stopPropagation(); toggleFoldScreen(sc); });
      if (sc.folded) {
        // Écran plié : un petit carré par zone, aux couleurs de son robot
        const mini = h('div', 'screen-minis');
        if (!list.length) mini.appendChild(h('span', 'screen-mini empty'));
        list.forEach((s) => {
          const q = h('button', 'screen-mini' + (s === activeSpace ? ' active' : '') + (s.parked ? ' parked' : '') + (s.clearSpeech ? ' speaking' : ''));
          q.style.setProperty('--space-accent', Themes.spaceAccent(s.bot));
          q.title = s.name + (s.parked ? ' (rangé)' : '');
          q.setAttribute('aria-label', q.title);
          q.addEventListener('click', (e) => {
            e.stopPropagation();
            if (s.parked) return unparkSpace(s);
            ensureScreen(s);
            setActiveSpace(s, true);
          });
          s.crewMini = q;
          mini.appendChild(q);
        });
        g.append(mini, fold);
      }
      if (!sc.folded && !list.length) g.appendChild(h('span', 'screen-empty', 'vide'));
      if (!sc.folded) list.forEach((s) => {
        s.crewMini = null;
        for (const el of [s.crewEl, s.crewFace]) { el.classList.toggle('active', s === activeSpace); el.classList.toggle('parked', !!s.parked); }
        renderCrewTabs(s);
        g.appendChild(s.crewEl);
      });
      const addZone = h('button', 'screen-add-zone', '+');
      addZone.title = `Ajouter une zone à « ${sc.name} »`;
      addZone.setAttribute('aria-label', addZone.title);
      addZone.addEventListener('click', (e) => { e.stopPropagation(); addZoneDialog(sc); });
      if (!sc.folded) g.append(addZone, fold);
      // Réordonner les écrans : on lâche un écran avant / après un autre
      g.addEventListener('dragover', (e) => {
        if (!dragScreen) return;
        e.preventDefault();
        e.stopPropagation();
        if (dragScreen === sc) return;
        e.dataTransfer.dropEffect = 'move';
        const r = g.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        g.classList.toggle('screen-drop-after', after);
        g.classList.toggle('screen-drop-before', !after);
      });
      g.addEventListener('dragleave', (e) => { if (!g.contains(e.relatedTarget)) g.classList.remove('screen-drop-before', 'screen-drop-after'); });
      g.addEventListener('drop', (e) => {
        if (!dragScreen) return;
        e.preventDefault();
        e.stopPropagation();
        const moving = dragScreen;
        const after = g.classList.contains('screen-drop-after');
        g.classList.remove('screen-drop-before', 'screen-drop-after');
        dragScreen = null;
        if (moving === sc) return;
        screens.splice(screens.indexOf(moving), 1);
        screens.splice(screens.indexOf(sc) + (after ? 1 : 0), 0, moving);
        renderCrew();
        save();
      });
      // Lâcher un onglet dans la barre (hors d'un robot) : il part dans un nouvel espace sur cet écran
      g.addEventListener('dragover', (e) => {
        if (!dragTab || e.target.closest('.crew-item')) return;
        e.preventDefault();
        e.stopPropagation();
        Layout.clearZone();
        g.classList.add('drop-new-space');
      });
      g.addEventListener('dragleave', (e) => { if (!g.contains(e.relatedTarget)) g.classList.remove('drop-new-space'); });
      g.addEventListener('drop', (e) => {
        g.classList.remove('drop-new-space');
        if (!dragTab || e.target.closest('.crew-item')) return;
        e.preventDefault();
        e.stopPropagation();
        const t = dragTab;
        Layout.endDrag();
        tabToNewSpace(t, sc.id);
      });
      // Lâcher un espace sur un autre écran l'y envoie
      g.addEventListener('dragover', (e) => {
        if (!dragSpace || dragSpace.screenId === sc.id || e.target.closest('.crew-item')) return;
        e.preventDefault();
        e.stopPropagation();
        g.classList.add('drop-screen');
      });
      g.addEventListener('dragleave', (e) => { if (!g.contains(e.relatedTarget)) g.classList.remove('drop-screen'); });
      g.addEventListener('drop', (e) => {
        g.classList.remove('drop-screen');
        if (!dragSpace || dragSpace.screenId === sc.id || e.target.closest('.crew-item')) return;
        e.preventDefault();
        e.stopPropagation();
        const sp = dragSpace;
        Layout.endDrag();
        moveSpaceToScreen(sp, sc.id);
      });
      crewEl.appendChild(g);
    });
    crewEl.scrollLeft = keepScroll;
    updateCrewOverflow();
    const cur = crewEl.querySelector('.screen-group.current');
    if (cur && crewEl.scrollWidth > crewEl.clientWidth) {
      const a = cur.getBoundingClientRect(), b = crewEl.getBoundingClientRect();
      if (a.left < b.left || a.right > b.right) cur.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }

  // ---------- Défilement de la barre des robots quand les écrans débordent ----------
  function updateCrewOverflow() {
    const over = crewEl.scrollWidth > crewEl.clientWidth + 2;
    crewEl.classList.toggle('overflow', over);
    crewEl.classList.toggle('can-left', over && crewEl.scrollLeft > 2);
    crewEl.classList.toggle('can-right', over && crewEl.scrollLeft < crewEl.scrollWidth - crewEl.clientWidth - 2);
  }
  crewEl.addEventListener('scroll', updateCrewOverflow, { passive: true });
  window.addEventListener('resize', updateCrewOverflow);
  // Molette verticale = défilement horizontal
  crewEl.addEventListener('wheel', (e) => {
    if (crewEl.scrollWidth <= crewEl.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    crewEl.scrollLeft += e.deltaY;
  }, { passive: false });
  // Défilement automatique en glissant un robot / un écran près des bords
  crewEl.addEventListener('dragover', (e) => {
    const r = crewEl.getBoundingClientRect();
    if (e.clientX < r.left + 40) crewEl.scrollLeft -= 12;
    else if (e.clientX > r.right - 40) crewEl.scrollLeft += 12;
  });

  // ---------- Petite fenêtre « Nouvelle zone » (bouton + de chaque set de la barre des robots) ----------
  const ZONE_TYPES = [
    { k: 'terminal', icon: KIND_INFO.terminal.icon, label: 'Terminal', desc: 'Shell par défaut' },
    { k: 'browser', icon: '🌐', label: 'Navigateur', desc: 'Page web, doc, appli locale' },
    { k: 'explorer', icon: '📁', label: 'Explorateur', desc: 'Fichiers, éditeur et Git' },
    { k: 'tests', icon: '🧪', label: 'Tests', desc: 'Lancer et suivre les tests' },
    { k: 'docker', icon: '🐳', label: 'Docker', desc: 'Conteneurs et compose' },
    { k: 'services', icon: '🛰', label: 'Services', desc: 'Services surveillés' },
    { k: 'prisma', icon: '◆', label: 'Prisma / BDD', desc: 'Schéma et données' },
    { k: 'graphify', icon: '🕸', label: 'Graphify', desc: 'Graphe du projet' },
  ];
  function addZoneDialog(sc) {
    UI.closeMenus();
    document.querySelector('.zone-dlg-layer')?.remove();
    const layer = h('div', 'overlay zone-dlg-layer');
    const card = h('div', 'zone-dlg');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    layer.appendChild(card);
    function close() { layer.remove(); document.removeEventListener('keydown', onKey, true); }
    // Crée la zone sur le set choisi (on y bascule d'abord si besoin)
    const pick = (fn) => { close(); if (sc.id !== activeScreenId) switchScreen(sc.id); fn(); };

    const head = h('div', 'zone-dlg-head');
    const ht = h('div');
    const title = h('div', 'zone-dlg-title');
    title.textContent = 'Nouvelle zone';
    const sub = h('div', 'zone-dlg-sub');
    sub.textContent = `dans « ${sc.name} » · que doit faire cette zone ?`;
    ht.append(title, sub);
    const x = h('button', 'zone-dlg-x', '✕');
    x.title = 'Fermer (Échap)';
    x.addEventListener('click', close);
    head.append(ht, x);

    const grid = h('div', 'zone-dlg-grid');
    ZONE_TYPES.forEach((t, i) => {
      const b = h('button', 'zone-type');
      b.innerHTML = `<span class="zt-icon">${t.icon}</span><span class="zt-txt"><b></b><small></small></span><kbd>${i + 1}</kbd>`;
      b.querySelector('b').textContent = t.label;
      b.querySelector('small').textContent = t.k === 'explorer' && ctx.ws ? 'Dossier du workspace' : t.desc;
      b.addEventListener('click', () => pick(() => openKind(null, t.k)));
      grid.appendChild(b);
    });

    // Modèles enregistrés (onglet, zone) : des puces cliquables
    const modelSection = (label, list, iconOf, onPick, manage) => {
      const sec = h('div', 'zone-dlg-sec');
      const hd = h('div', 'zone-dlg-sec-head');
      const t = h('span');
      t.textContent = label;
      const m = h('button', 'zone-dlg-link', 'Gérer…');
      m.addEventListener('click', () => { close(); manage(); });
      hd.append(t, m);
      sec.appendChild(hd);
      const box = h('div', 'zone-dlg-models');
      if (!list.length) box.appendChild(h('span', 'zone-dlg-none', 'Aucun pour l\'instant — clic droit sur un onglet ou une zone : « Enregistrer comme modèle ».'));
      for (const md of list) {
        const b = h('button', 'zone-model');
        b.innerHTML = `<span class="zm-ico">${TabModels.iconHtml(iconOf(md))}</span><span class="zm-name"></span>${md.fromWs ? '<span class="zm-ws">workspace</span>' : ''}`;
        b.querySelector('.zm-name').textContent = md.name;
        b.title = md.name;
        b.addEventListener('click', () => pick(() => onPick(md)));
        box.appendChild(b);
      }
      sec.appendChild(box);
      return sec;
    };
    const tabModels = TabModels.all('tab');
    const zoneModels = TabModels.all('zone');
    const models = h('div', 'zone-dlg-modelwrap');
    models.append(
      modelSection('Modèles d\'onglet', tabModels, (m) => m.icon, (m) => TabModels.open(m, null), () => TabModels.openManager(null, 'tab')),
      modelSection('Modèles de zone', zoneModels, (z) => z.icon || '🗂', (z) => openZoneModel(z, null), () => TabModels.openManager(null, 'zone')),
    );

    // Options moins courantes : menus déroulants
    const more = h('div', 'zone-dlg-more');
    const wrap = (list) => list.map((it) => (it && typeof it === 'object' && !it.title
      ? { ...it, ...(it.action ? { action: () => pick(it.action) } : {}), ...(it.submenu ? { submenu: wrap(it.submenu) } : {}) }
      : it));
    const moreBtn = (label, items) => {
      const b = h('button', 'tb-btn', label);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = b.getBoundingClientRect();
        UI.menu(wrap(items()), r.left, r.bottom + 4);
      });
      return b;
    };
    more.append(
      moreBtn('Autre shell ▾', () => shells.map((sh) => ({ label: sh.label, checked: sh.id === (Settings.data.defaultShell || shells[0]?.id), action: () => openKind(null, 'terminal', { shellId: sh.id }) }))),
      moreBtn('📂 Dossier ▾', () => [
        { label: 'Choisir un dossier…', icon: '📂', action: () => openKind(null, 'explorer-pick') },
        ...allFavorites().map((f) => ({ label: f.name || f.path, icon: '⭐', hint: f.fromWs ? 'workspace' : '', action: () => openKind(null, 'explorer', { root: f.path }) })),
      ]),
    );

    card.append(head, grid, models, more);
    layer.addEventListener('mousedown', (e) => { if (e.target === layer) close(); });
    function onKey(e) {
      if (!layer.isConnected) return;
      const menuOpen = !!document.querySelector('.menu:not(.hidden):not(.robot-picker)');
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (menuOpen) UI.closeMenus(); else close(); return; }
      const n = Number(e.key);
      if (!menuOpen && n >= 1 && n <= ZONE_TYPES.length && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); grid.children[n - 1].click(); }
    }
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(layer);
    grid.firstChild.focus();
  }

  // ---------- Disposition ----------
  const allParked = h('div', 'all-parked hidden',
    '<div class="ap-title">Tous les robots sont rangés</div><div class="ap-sub">Cliquez sur un robot en haut pour ressortir son espace, ou glissez-le ici.</div><div class="ap-actions empty-actions"></div>');
  spacesEl.appendChild(allParked);
  for (const k of ['terminal', 'browser', 'explorer', 'tests', 'docker', 'services', 'prisma', 'graphify']) {
    const b = h('button', 'tb-btn', `${KIND_INFO[k].icon} ${KIND_INFO[k].label}`);
    b.addEventListener('click', () => openKind(null, k));
    allParked.querySelector('.ap-actions').appendChild(b);
  }

  function renderLayout() {
    Navigation.refresh();
    // S'assure que tous les espaces visibles sont dans l'arbre
    for (const s of visibleSpaces()) if (!Layout.has(s.id)) Layout.add(s.id);
    for (const id of Layout.leaves()) if (!byId(id) || byId(id).parked || byId(id).screenId !== activeScreenId) Layout.remove(id);
    for (const s of spaces) if (s.parked || s.screenId !== activeScreenId) s.el.remove();
    Layout.render(maximized && !maximized.parked ? maximized.id : null);
    for (const s of spaces) s.el.classList.toggle('max', s === maximized);
    allParked.classList.toggle('hidden', visibleSpaces().length > 0);
    const onScreen = spaces.some((s) => s.screenId === activeScreenId);
    allParked.querySelector('.ap-title').textContent = onScreen ? 'Tous les robots de cet écran sont rangés' : `${curScreen().name} est vide`;
    allParked.querySelector('.ap-actions').classList.toggle('hidden', onScreen);
    requestAnimationFrame(() => visibleSpaces().forEach((s) => resizeTab(s.activeTab)));
  }

  Layout.init(spacesEl, {
    getSpace: byId,
    // Onglet glissé sur une barre d'onglets recouverte par la couche d'ancrage (bords de la fenêtre, boussole)
    tabBarOver: (e) => { const s = dragTab && tabBarAt(e.clientX, e.clientY); if (s) tabBarOver(s, e); return !!s; },
    leaveTabBar: () => { if (dragTab) clearTabDropMarks(); },
    tabBarDrop: (e) => { const s = dragTab && tabBarAt(e.clientX, e.clientY); if (s) tabBarDrop(s, e); return !!s; },
    onChange: (rerender) => { if (rerender) renderLayout(); save(); },
    onDrop: (z) => {
      document.body.classList.remove('dragging-space', 'dragging-tab');
      if (!z) return;
      // Onglet lâché sur un espace : centre = dans cet espace, côté = nouvel espace ancré là
      if (z.mode === 'tab') {
        const t = dragTab;
        if (!t) return;
        const target = byId(z.targetId);
        if (z.side === 'center' && target) return moveTab(t, target);
        if (maximized) maximized = null;
        const ns = createSpace(z.seed != null ? { seed: z.seed } : {});
        Layout.dock(ns.id, z.targetId, z.side);
        renderLayout();
        renderCrew();
        moveTab(t, ns);
        return;
      }
      const s = byId(z.id);
      if (!s) return;
      if (s.parked) return unparkSpace(s, z);
      if (maximized) maximized = null;
      Layout.dock(z.id, z.targetId, z.side);
      renderLayout();
      setActiveSpace(s, true);
      save();
    },
  });

  // ---------- Glisser-déposer des espaces ----------
  let dragSpace = null;
  const spaceDragType = 'application/x-robotconsole-space';
  const outgoingSpaces = new Map();
  api.onSpaceMoved((token) => {
    const space = outgoingSpaces.get(token);
    if (space) { outgoingSpaces.delete(token); releaseSpace(space); }
  });
  document.addEventListener('dragover', (e) => {
    if (dragSpace || !e.dataTransfer.types.includes(spaceDragType)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  document.addEventListener('drop', async (e) => {
    if (dragSpace || !e.dataTransfer.types.includes(spaceDragType)) return;
    e.preventDefault();
    const group = e.target.closest('.screen-group');
    const screenId = group?.dataset.screenId || activeScreenId;
    try {
      const state = await api.acceptSpaceDrag(e.dataTransfer.getData(spaceDragType));
      if (state) { switchScreen(screenId); receiveSpaces(state); }
      else UI.toast('Déplacez la zone vers une fenêtre du même projet.');
    } catch (err) { UI.toast(err.message, { kind: 'error' }); }
  });
  function makeDragSource(el, space) {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => {
      if (el.isContentEditable) { e.preventDefault(); return; }
      dragSpace = space;
      const token = nid('drag');
      outgoingSpaces.set(token, space);
      e.dataTransfer.setData(spaceDragType, token);
      api.beginSpaceDrag(token, payloadFor([space]));
      hideTip();
      UI.closeMenus();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', space.name);
      const ghost = space.crewRobot || space.robotEl;
      e.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight / 2);
      setTimeout(() => {
        document.body.classList.add('dragging-space');
        Layout.beginDrag(space.id);
      }, 0);
    });
    el.addEventListener('dragend', (e) => {
      setTimeout(() => { api.endSpaceDrag(); outgoingSpaces.clear(); }, 1000);
      dragSpace = null;
      document.body.classList.remove('dragging-space');
      Layout.endDrag();
      document.querySelectorAll('.drop-before, .drop-after, .drop-park, .drop-screen').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'drop-park', 'drop-screen'));
      // Lâché en dehors de la fenêtre : l'espace sort dans sa propre fenêtre
      const outside = e.screenX < window.screenX || e.screenX > window.screenX + window.outerWidth || e.screenY < window.screenY || e.screenY > window.screenY + window.outerHeight;
      if (e.dataTransfer.dropEffect === 'none' && outside && (e.screenX || e.screenY)) {
        api.dropSpace(payloadFor([space]), e.screenX, e.screenY).then((r) => { if (r) releaseSpace(space); });
      }
    });
  }

  // La barre des robots : réordonner, ou y déposer un espace pour le ranger
  function makeCrewDropTarget(el, space) {
    // Un onglet lâché sur un robot de la barre part dans cet espace
    el.addEventListener('dragover', (e) => {
      if (!dragTab) return;
      e.preventDefault();
      e.stopPropagation();
      Layout.clearZone();
      el.closest('.screen-group')?.classList.remove('drop-new-space');
      el.classList.add('drop-tab');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-tab'));
    el.addEventListener('drop', (e) => {
      if (!dragTab) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('drop-tab');
      const t = dragTab;
      Layout.endDrag();
      moveTab(t, space);
    });
    el.addEventListener('dragover', (e) => {
      if (!dragSpace || dragSpace === space) return;
      e.preventDefault();
      e.stopPropagation();
      if (dragSpace.screenId !== space.screenId) { el.classList.add('drop-screen'); return; }
      const r = el.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      el.classList.toggle('drop-after', after);
      el.classList.toggle('drop-before', !after);
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
    el.addEventListener('drop', (e) => {
      if (!dragSpace || dragSpace === space) return;
      e.preventDefault();
      e.stopPropagation();
      if (dragSpace.screenId !== space.screenId) {
        Layout.endDrag(); moveSpaceToScreen(dragSpace, space.screenId); return;
      }
      const r = el.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      el.classList.remove('drop-before', 'drop-after');
      spaces.splice(spaces.indexOf(dragSpace), 1);
      spaces.splice(spaces.indexOf(space) + (after ? 1 : 0), 0, dragSpace);
      renderCrew();
      save();
    });
  }
  crewEl.addEventListener('dragover', (e) => {
    if (!dragSpace || dragSpace.parked) return;
    e.preventDefault();
    crewEl.classList.add('drop-park');
  });
  crewEl.addEventListener('dragleave', (e) => { if (!crewEl.contains(e.relatedTarget)) crewEl.classList.remove('drop-park'); });
  crewEl.addEventListener('drop', (e) => {
    crewEl.classList.remove('drop-park');
    if (!dragSpace || dragSpace.parked || e.target.closest('.crew-item')) return;
    e.preventDefault();
    parkSpace(dragSpace);
  });
  // Lâcher un robot rangé sur la zone vide
  spacesEl.addEventListener('dragover', (e) => { if (dragSpace?.parked && !visibleSpaces().length) e.preventDefault(); });
  spacesEl.addEventListener('drop', (e) => { if (dragSpace?.parked && !visibleSpaces().length) { e.preventDefault(); unparkSpace(dragSpace); } });

  // ---------- Infobulle instantanée de la barre des robots ----------
  const tip = h('div', 'tip hidden');
  document.body.appendChild(tip);
  function showTip(space) {
    if (dragSpace) return;
    const n = space.tabs.length;
    const kinds = [...new Set(space.tabs.map((t) => KIND_INFO[t.kind]?.label))].join(', ');
    tip.innerHTML = '';
    tip.appendChild(document.createTextNode(space.name));
    const sub = h('small');
    sub.textContent = (space.parked ? 'Rangé · ' : '') + `${n} onglet${n > 1 ? 's' : ''}` + (kinds ? ` · ${kinds}` : '') + (space.parked ? ' · cliquez pour le ressortir' : '');
    tip.appendChild(sub);
    tip.classList.remove('hidden');
    const r = space.crewFace.getBoundingClientRect();
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(6, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 6))}px`;
    tip.style.top = `${r.bottom + 6}px`;
  }
  function hideTip() { tip.classList.add('hidden'); }
  function showTabTip(anchor, t) {
    if (dragSpace || dragTab) return;
    tip.innerHTML = '';
    tip.appendChild(document.createTextNode(t.title));
    const sub = h('small');
    sub.textContent = `${KIND_INFO[t.kind]?.label || t.kind}${t.model ? ` · modèle « ${t.model.name} »` : ''} · ${t.space.name}${t.space.parked ? ' (rangé)' : ''}`;
    tip.appendChild(sub);
    tip.classList.remove('hidden');
    const r = anchor.getBoundingClientRect();
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(6, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 6))}px`;
    tip.style.top = `${r.bottom + 6}px`;
  }

  // ---------- Choix du robot ----------
  // Deux choses distinctes, présentées comme deux cases en haut du panneau :
  //   ① le robot lui-même (son apparence)   ② l'icône posée à côté de lui (ce sur quoi il travaille).
  // Cliquer une case affiche ses choix en dessous ; les robots proposés sont dessinés SANS icône
  // pour qu'on ne confonde jamais les deux.
  const robotPicker = h('div', 'menu robot-picker hidden');
  document.body.appendChild(robotPicker);
  document.addEventListener('mousedown', (e) => { if (!e.target.closest?.('.robot-picker, .dlg-overlay, .rm-card')) robotPicker.classList.add('hidden'); });
  robotPicker.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); robotPicker.classList.add('hidden'); } });

  let toolCat = '';
  let toolQuery = '';
  let pickerPane = 'robot';
  let pickerHistoryRefresh = null;
  window.addEventListener('robot:speech-recorded', (event) => pickerHistoryRefresh?.(event.detail.rid));
  function showRobotPicker(space, anchor, pane) {
    UI.closeMenus();
    if (pane) pickerPane = pane;
    robotPicker.innerHTML = '';

    const plainBot = (seed, traits) => Robot.generate(seed, { traits: { ...(traits || {}), tool: 'none' } });
    // Outil choisi à la main (conservé quand on change de robot)
    const keptTool = () => (space.traits && 'tool' in space.traits ? { tool: space.traits.tool } : null);
    const selectedTool = () => {
      const t = Robot.generate(space.seed, { traits: space.traits }).traits.tool;
      return t === 'auto' ? 'auto' : ToolIcons.get(t)?.id || 'none';
    };
    const toolLabel = (sel) => (sel === 'none' ? 'Aucune' : sel === 'auto' ? 'Auto' : ToolIcons.label(sel));

    // ---- En-tête : les deux cases ----
    const head = h('div', 'rp-head');
    const slotBot = h('button', 'rp-slot rp-slot-bot');
    const slotPlus = h('div', 'rp-plus', '+');
    const slotTool = h('button', 'rp-slot rp-slot-tool');
    head.append(slotBot, slotPlus, slotTool);
    const slot = (el, kicker, art, name, sub) => {
      el.innerHTML = '';
      const a = h('div', 'rp-slot-art');
      a.innerHTML = art;
      const txt = h('div', 'rp-slot-txt');
      const k = h('div', 'rp-slot-kicker'); k.append(h('span', 'rp-num', el === slotBot ? '1' : '2'), kicker); txt.append(k);
      const n = h('div', 'rp-slot-name');
      n.textContent = name;
      txt.appendChild(n);
      if (sub) { const s = h('div', 'rp-slot-sub'); s.textContent = sub; txt.appendChild(s); }
      el.append(a, txt);
    };
    const renderBotSlot = (preview) => {
      const b = preview || plainBot(space.seed, space.traits);
      slot(slotBot, 'Robot', `<div class="robot">${b.svg}</div>`, b.name, preview ? 'aperçu — cliquez pour choisir' : 'son apparence');
    };
    const renderToolSlot = (previewId) => {
      const sel = previewId || selectedTool();
      const shown = sel === 'auto' ? botFor(space).tool : sel;
      const art = shown && shown !== 'none'
        ? `<div class="rp-slot-icon">${ToolIcons.html(shown)}</div>`
        : '<div class="rp-slot-icon is-none">∅</div>';
      const sub = previewId ? 'aperçu — cliquez pour choisir'
        : sel === 'auto' ? `selon l'onglet actif${shown !== 'none' ? ` : ${ToolIcons.label(shown)}` : ''}`
        : sel === 'none' ? 'pas d\'icône à côté' : 'icône à côté du robot';
      slot(slotTool, 'Travaille sur', art, toolLabel(sel), sub);
    };
    slotBot.addEventListener('click', () => setPane('robot'));
    slotTool.addEventListener('click', () => setPane('tool'));
    // Réglages du robot : son de fin et partage (téléphone / tablette)
    const extra = h('div', 'rp-extra');
    const xSound = h('button', 'rp-xbtn');
    const xShare = h('button', 'rp-xbtn');
    const xVoice = h('button', 'rp-xbtn rp-voice-button');
    const xMic = h('button', 'rp-xbtn rp-mic-button');
    extra.append(xSound, xShare, xVoice, xMic);
    xMic.addEventListener('click', () => { giveMic(space, space.mic !== true); renderExtra(); });
    xSound.addEventListener('click', () => setPane('sound'));
    xShare.addEventListener('click', () => setPane('share'));
    xVoice.addEventListener('click', () => setPane('voice'));
    const renderExtra = () => {
      xSound.innerHTML = '<span class="rp-x-ico">🔔</span><span class="rp-x-txt"><b>Son de fin</b><small></small></span>';
      xSound.querySelector('small').textContent = space.sound ? `${RobotSounds.label(space.sound.id)} · ${space.sound.delay || 5} s` : 'Aucun';
      xShare.innerHTML = '<span class="rp-x-ico">📡</span><span class="rp-x-txt"><b>Partage</b><small></small></span>';
      xShare.querySelector('small').textContent = { off: 'Fermé', read: 'Lecture seule', control: 'Contrôle' }[space.remote] + (space.remote !== 'off' && !remoteOn ? ' · serveur arrêté' : '');
      xVoice.innerHTML = '<span class="rp-x-ico">🔊</span><span class="rp-x-txt"><b>Voix</b><small></small></span>';
      xMic.innerHTML = '<span class="rp-x-ico">🎙</span><span class="rp-x-txt"><b>Micro</b><small></small></span>';
      xMic.querySelector('small').textContent = space.mic ? 'Actif : le robot écoute' : 'Inactif';
      xMic.classList.toggle('on', space.mic === true);
      xVoice.querySelector('small').textContent = space.voice ? (Settings.data.robotVoice ? 'Autorisée' : 'Désactivée globalement') : 'Non autorisée';
    };

    const body = h('div', 'rp-body');
    const paneBot = h('div', 'rp-pane rp-pane-bot');
    const paneTool = h('div', 'rp-pane rp-pane-tool');
    const paneSound = h('div', 'rp-pane rp-pane-sound');
    const paneShare = h('div', 'rp-pane rp-pane-share');
    const paneVoice = h('div', 'rp-pane rp-pane-voice');
    body.append(paneBot, paneTool, paneSound, paneShare, paneVoice);

    const renderVoice = async () => {
      const seq = (paneVoice.seq = (paneVoice.seq || 0) + 1);
      paneVoice.innerHTML = '';
      paneVoice.appendChild(h('div', 'rp-help', 'Ce robot ne lit ses messages à voix haute que si vous l’autorisez et que la voix de synthèse est activée dans les paramètres.'));
      const label = h('label', 'rp-row');
      const checkbox = h('input', 'rp-voice-consent');
      checkbox.type = 'checkbox';
      checkbox.checked = space.voice === true;
      checkbox.addEventListener('change', () => {
        space.voice = checkbox.checked;
        save();
        renderExtra();
      });
      label.append(checkbox, h('span', '', 'Autoriser ce robot à parler'));
      paneVoice.appendChild(label);
      const voiceRow = h('label', 'rp-row');
      voiceRow.appendChild(h('span', 'rp-row-lbl', 'Voix du robot'));
      const voiceSelect = h('select', 'set-input rp-voice-select');
      voiceSelect.setAttribute('aria-label', I18n.t('Voix du robot'));
      const defaultVoice = h('option');
      defaultVoice.value = '';
      defaultVoice.textContent = I18n.t('Voix eSpeak NG par défaut (français)');
      voiceSelect.appendChild(defaultVoice);
      voiceSelect.disabled = true;
      voiceRow.appendChild(voiceSelect);
      paneVoice.appendChild(voiceRow);
      const voiceStatus = h('div', 'rp-help', esc(I18n.t('Chargement des voix…')));
      paneVoice.appendChild(voiceStatus);
      const voiceActions = h('div', 'rp-choices');
      const refreshVoices = h('button', 'tb-btn rp-refresh-voices', esc(I18n.t('Actualiser les voix')));
      refreshVoices.addEventListener('click', () => renderVoice());
      voiceActions.append(refreshVoices);
      paneVoice.appendChild(voiceActions);
      const voiceInstallHelp = h('div', 'rp-help', esc(I18n.t('Les voix robotiques eSpeak NG fonctionnent hors ligne.')));
      paneVoice.appendChild(voiceInstallHelp);
      voiceSelect.addEventListener('change', () => {
        space.voiceName = voiceSelect.value;
        save();
      });
      if (!Settings.data.robotVoice) {
        paneVoice.appendChild(h('div', 'rp-help', 'La voix de synthèse est désactivée globalement. Votre autorisation sera conservée.'));
        const settings = h('button', 'tb-btn', 'Ouvrir les paramètres de voix');
        settings.addEventListener('click', () => { robotPicker.classList.add('hidden'); Settings.open('robots'); });
        paneVoice.appendChild(settings);
      }
      try {
        const result = await api.speechVoices();
        if (paneVoice.seq !== seq || !paneVoice.isConnected) return;
        voiceActions.classList.toggle('hidden', !result.supported);
        voiceInstallHelp.classList.toggle('hidden', !result.supported);
        for (const voice of result.voices) {
          const option = h('option');
          option.value = voice.id;
          option.textContent = `${voice.name} (${voice.language})`;
          option.setAttribute('data-no-i18n', '');
          voiceSelect.appendChild(option);
        }
        if (result.supported && space.voiceName && !space.voiceName.startsWith('espeak:')) {
          space.voiceName = '';
          save();
        }
        if (space.voiceName && !result.voices.some((voice) => voice.id === space.voiceName)) {
          const missing = h('option');
          missing.value = space.voiceName;
          missing.textContent = I18n.t('{0} (indisponible)', space.voiceName);
          missing.disabled = true;
          voiceSelect.appendChild(missing);
        }
        voiceSelect.value = space.voiceName;
        voiceSelect.disabled = !result.supported || !result.voices.length;
        voiceStatus.textContent = !result.supported ? I18n.t('Le choix de la voix est actuellement disponible sous Windows.') :
          !result.voices.length ? I18n.t('Aucune voix eSpeak NG disponible.') :
            I18n.t('La voix choisie est conservée pour ce robot.');
      } catch (error) {
        if (paneVoice.seq === seq && paneVoice.isConnected) voiceStatus.textContent = I18n.t('Impossible de charger les voix : {0}', error.message);
      }
    };

    // ---- 🔔 Son quand le robot a fini de travailler ----
    const renderSound = () => {
      paneSound.innerHTML = '';
      paneSound.appendChild(h('div', 'rp-help', 'Son joué quand les terminaux de cet espace ont fini de travailler (après un moment de silence).'));
      const setSound = (patch) => {
        space.sound = patch ? { delay: 5, ...(space.sound || {}), ...patch } : null;
        if (!space.sound) { clearTimeout(space.quietTimer); space.activeSince = null; }
        updateSoundBadge(space);
        save();
        renderSound();
        renderExtra();
      };
      const list = h('div', 'rp-choices');
      const choice = (label, on, fn) => { const b = h('button', 'tb-btn' + (on ? ' active' : '')); b.textContent = label; b.addEventListener('click', fn); list.appendChild(b); };
      choice('∅ Aucun', !space.sound, () => setSound(null));
      for (const [id, label] of RobotSounds.LIST) choice(label, space.sound?.id === id, () => { setSound({ id }); playSound(id); });
      paneSound.appendChild(list);
      if (!space.sound) return;
      const row = h('div', 'rp-row');
      row.appendChild(h('span', 'rp-row-lbl', 'Silence avant le son'));
      for (const d of RobotSounds.DELAYS) {
        const b = h('button', 'rp-cat' + ((space.sound.delay || 5) === d ? ' on' : ''), `${d} s`);
        b.addEventListener('click', () => setSound({ delay: d }));
        row.appendChild(b);
      }
      paneSound.appendChild(row);
      const play = h('button', 'tb-btn', '▶ Écouter');
      play.addEventListener('click', () => playSound(space.sound.id));
      const f = h('div', 'rp-pane-foot');
      f.appendChild(play);
      paneSound.appendChild(f);
    };

    // ---- 📡 Partage : ouvrir le robot au téléphone / à la tablette, avec son propre QR code ----
    let shareIp = null;
    const renderShare = async () => {
      const seq = (paneShare.seq = (paneShare.seq || 0) + 1);
      paneShare.innerHTML = '';
      paneShare.appendChild(h('div', 'rp-help', 'Rendez les onglets de ce robot accessibles depuis un téléphone ou une tablette (réseau local ou VPN).'));
      const modes = h('div', 'rp-choices');
      for (const [m, label, tip] of [
        ['off', '∅ Fermé', 'Invisible à distance'],
        ['read', '👁 Lecture seule', 'Voir les terminaux et les onglets, sans rien modifier'],
        ['control', '🎮 Contrôle', 'Taper dans les terminaux et lancer des actions (tests, services, Docker…)'],
      ]) {
        const b = h('button', 'tb-btn' + (space.remote === m ? ' active' : ''), label);
        b.title = tip;
        b.addEventListener('click', () => { setRemote(space, m); renderShare(); renderExtra(); });
        modes.appendChild(b);
      }
      paneShare.appendChild(modes);
      if (space.remote === 'off') return;
      const info = await api.remoteRobotInfo(space.rid).catch(() => null);
      if (seq !== paneShare.seq) return;
      if (!info?.running) {
        const box = h('div', 'rp-share-off');
        const msg = h('div', '');
        msg.textContent = info?.error || 'Le serveur d\'accès à distance est arrêté.';
        box.appendChild(msg);
        const on = h('button', 'tb-btn primary', '▶ Activer le serveur');
        on.addEventListener('click', async () => { await api.remoteSet({ enabled: true }); await refreshRemoteState(); renderShare(); renderExtra(); });
        const set = h('button', 'tb-btn', '⚙ Réglages…');
        set.addEventListener('click', () => { robotPicker.classList.add('hidden'); Settings.open('remote'); });
        const acts = h('div', 'rp-choices');
        acts.append(on, set);
        box.appendChild(acts);
        paneShare.appendChild(box);
        return;
      }
      if (!info.urls.length) { paneShare.appendChild(h('div', 'rp-help', 'Aucune adresse réseau détectée.')); return; }
      const u = info.urls.find((x) => x.address === shareIp) || info.urls[0];
      const box = h('div', 'rp-share');
      const qr = h('div', 'rp-qr');
      qr.innerHTML = u.qr || '';
      const side = h('div', 'rp-share-side');
      const help = h('div', 'rp-help');
      help.textContent = `Scannez pour ouvrir directement « ${space.name} »${space.remote === 'control' ? ' en contrôle' : ' en lecture seule'}.`;
      side.appendChild(help);
      if (info.urls.length > 1) {
        const sel = h('select', 'set-input small');
        for (const x of info.urls) { const o = h('option'); o.value = x.address; o.textContent = `${x.address} · ${/^100\./.test(x.address) ? 'VPN' : x.name}`; sel.appendChild(o); }
        sel.value = u.address;
        sel.addEventListener('change', () => { shareIp = sel.value; renderShare(); });
        side.appendChild(sel);
      } else { const c = h('code', 'rp-addr'); c.textContent = `${u.address}:${info.port}`; side.appendChild(c); }
      const copy = h('button', 'tb-btn', '⧉ Copier le lien');
      copy.title = 'Le lien contient le jeton secret : ne le partagez pas';
      copy.addEventListener('click', () => { api.writeClipboard(u.url); UI.toast('Lien copié'); });
      side.appendChild(copy);
      box.append(qr, side);
      paneShare.appendChild(box);
    };

    const foot = h('div', 'rp-foot');
    const studio = h('button', 'tb-btn', '🛠 Atelier…');
    studio.title = 'Personnaliser chaque trait du robot (tête, yeux, couleurs…)';
    studio.addEventListener('click', () => { robotPicker.classList.add('hidden'); spaceStudio(space); });
    const park = h('button', 'tb-btn', '⤓ Ranger l\'espace');
    park.addEventListener('click', () => { robotPicker.classList.add('hidden'); parkSpace(space); });
    const done = h('button', 'tb-btn primary', 'Terminé');
    done.addEventListener('click', () => robotPicker.classList.add('hidden'));
    foot.append(studio, park, h('span', 'rp-spacer'), done);

    const controls = h('div', 'rp-controls');
    controls.append(head, extra, body, foot);
    const historyPane = h('section', 'rp-speech');
    const historyTitle = h('h3', 'rp-speech-title', esc(I18n.t('Messages reçus')));
    const clearHistory = h('button', 'tb-btn speech-clear', esc(I18n.t('Tout supprimer')));
    clearHistory.disabled = true;
    const historyHead = h('div', 'rp-speech-head');
    historyHead.append(historyTitle, clearHistory);
    const historyList = h('div', 'rp-speech-list');
    historyList.setAttribute('aria-label', I18n.t('Messages reçus'));
    historyList.textContent = I18n.t('Chargement des messages…');
    historyPane.append(historyHead, historyList);
    robotPicker.append(controls, historyPane);
    const loadHistory = paginatedSpeechHistory(space.rid, historyList, true, (count) => { clearHistory.disabled = !count; }, () => robotPicker.classList.add('hidden'));
    const refreshHistory = async (rid = space.rid) => {
      if (rid !== space.rid || robotPicker.classList.contains('hidden')) return;
      await loadHistory();
    };
    let deleting = false;
    const deleteHistory = async (id = null) => {
      if (deleting) return;
      deleting = true;
      clearHistory.disabled = true;
      try {
        if (id === null && !await UI.confirm('Supprimer tous les messages ?', `Tous les messages de « ${esc(space.name)} » seront définitivement supprimés.`, { ok: 'Tout supprimer', danger: true })) return;
        await api.speechDelete(space.rid, id);
      } catch (error) {
        UI.toast(I18n.t('Impossible de supprimer les messages : {0}', error.message), { kind: 'error' });
      } finally {
        deleting = false;
        await refreshHistory();
      }
    };
    clearHistory.addEventListener('click', () => deleteHistory());
    historyList.addEventListener('click', (event) => {
      const button = event.target.closest('.speech-delete');
      if (button) deleteHistory(button.dataset.messageId);
    });
    pickerHistoryRefresh = refreshHistory;

    const setPane = (p) => {
      pickerPane = p;
      slotBot.classList.toggle('on', p === 'robot');
      slotTool.classList.toggle('on', p === 'tool');
      xSound.classList.toggle('on', p === 'sound');
      xShare.classList.toggle('on', p === 'share');
      xVoice.classList.toggle('on', p === 'voice');
      paneBot.classList.toggle('hidden', p !== 'robot');
      paneTool.classList.toggle('hidden', p !== 'tool');
      paneSound.classList.toggle('hidden', p !== 'sound');
      paneShare.classList.toggle('hidden', p !== 'share');
      paneVoice.classList.toggle('hidden', p !== 'voice');
      if (p === 'sound') renderSound();
      if (p === 'share') renderShare();
      if (p === 'voice') renderVoice();
      if (p === 'tool') setTimeout(() => search.focus(), 0);
    };

    // ---- ① Robots (dessinés sans icône) ----
    const botHelp = h('div', 'rp-help', 'Choisissez l\'apparence du robot. L\'icône à côté (②) est conservée.');
    const grid = h('div', 'rp-grid');
    const more = h('button', 'tb-btn', '🎲 Autres robots');
    more.addEventListener('click', () => fillBots());
    const botFoot = h('div', 'rp-pane-foot');
    botFoot.appendChild(more);
    paneBot.append(botHelp, grid, botFoot);
    const fillBots = () => {
      grid.innerHTML = '';
      const choices = [{ seed: space.seed, traits: space.traits, current: true },
        ...Array.from({ length: 11 }, () => ({ seed: Robot.randomSeed(), traits: null, current: false }))];
      for (const c of choices) {
        const bot = plainBot(c.seed, c.traits);
        const cell = h('button', 'rp-cell' + (c.current ? ' current' : ''));
        cell.innerHTML = `<div class="robot">${bot.svg}</div>`;
        const name = h('span', 'rp-name');
        name.textContent = c.current ? `${bot.name} (actuel)` : bot.name;
        cell.appendChild(name);
        cell.addEventListener('mouseenter', () => renderBotSlot(bot));
        cell.addEventListener('mouseleave', () => renderBotSlot());
        cell.addEventListener('click', () => {
          if (c.current) { wave(space); return; }
          space.seed = c.seed;
          space.traits = keptTool();
          space.bot = botFor(space);
          applyBot(space);
          renderCrew();
          wave(space);
          say(space, `Salut, je suis ${bot.name} !`);
          save();
          fillBots();
          renderBotSlot();
          renderToolSlot();
        });
        grid.appendChild(cell);
      }
    };

    // ---- ② Icône à côté du robot ----
    const setTool = (id) => {
      const base = Robot.traitsFor(space.seed).tool;
      const tr = { ...(space.traits || {}) };
      if (id === base || (ToolIcons.get(base) && ToolIcons.get(base).id === id)) delete tr.tool; else tr.tool = id;
      space.traits = Object.keys(tr).length ? tr : null;
      space.bot = botFor(space);
      applyBot(space);
      renderCrew();
      save();
      renderToolSlot();
      renderQuick();
      for (const b of toolGrid.querySelectorAll('.rp-tool')) b.classList.toggle('on', b.dataset.id === selectedTool());
    };
    const toolHelp = h('div', 'rp-help', 'L\'icône affichée à côté du robot : une techno, un sujet, un emoji ou un symbole.');
    const quick = h('div', 'rp-tool-quick');
    const renderQuick = () => {
      const sel = selectedTool();
      quick.innerHTML = '';
      for (const [id, lbl, tip] of [
        ['none', '∅ Aucune', 'Pas d\'icône à côté du robot'],
        ['auto', '✨ Auto', 'Change selon le type d\'onglet actif (terminal, tests, Docker…)'],
        ['random', '🎲 Au hasard', 'Une icône au hasard dans la catégorie affichée'],
      ]) {
        const b = h('button', 'tb-btn' + (sel === id ? ' active' : ''), lbl);
        b.title = tip;
        b.addEventListener('click', () => {
          if (id !== 'random') return setTool(id);
          const list = ToolIcons.search(toolQuery, toolCat);
          if (list.length) setTool(list[Math.floor(Math.random() * list.length)].id);
        });
        quick.appendChild(b);
      }
    };
    const search = h('input', 'set-input rp-tool-search');
    search.placeholder = `Rechercher parmi ${ToolIcons.all.length} icônes (react, docker, claude…)`;
    search.value = toolQuery;
    search.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
    search.addEventListener('input', () => { toolQuery = search.value; renderToolGrid(); });
    const cats = h('div', 'rp-tool-cats');
    const renderCats = () => {
      cats.innerHTML = '';
      for (const c of [{ id: '', label: 'Tout', count: ToolIcons.all.length }, ...ToolIcons.cats]) {
        const b = h('button', 'rp-cat' + (toolCat === c.id ? ' on' : ''));
        b.textContent = c.label;
        b.title = `${c.count} icônes`;
        b.addEventListener('click', () => { toolCat = c.id; renderCats(); renderToolGrid(); });
        cats.appendChild(b);
      }
    };
    const toolGrid = h('div', 'rp-tool-grid');
    toolGrid.addEventListener('mouseleave', () => renderToolSlot());
    const renderToolGrid = () => {
      const sel = selectedTool();
      const list = ToolIcons.search(toolQuery, toolCat);
      toolGrid.innerHTML = '';
      toolGrid.scrollTop = 0;
      if (!list.length) { toolGrid.appendChild(h('div', 'rp-tool-empty', 'Aucune icône ne correspond.')); return; }
      const frag = document.createDocumentFragment();
      for (const it of list) {
        const b = h('button', 'rp-tool' + (it.id === sel ? ' on' : ''));
        b.dataset.id = it.id;
        b.title = it.label;
        b.innerHTML = ToolIcons.html(it.id);
        b.addEventListener('mouseenter', () => renderToolSlot(it.id));
        b.addEventListener('click', () => setTool(it.id));
        frag.appendChild(b);
      }
      toolGrid.appendChild(frag);
    };
    paneTool.append(toolHelp, quick, search, cats, toolGrid);

    renderBotSlot();
    renderToolSlot();
    renderExtra();
    fillBots();
    renderQuick();
    renderCats();
    renderToolGrid();
    setPane(pickerPane);

    robotPicker.classList.remove('hidden');
    refreshHistory();
    if (!anchor) return; // affiché dans la modale du robot : pas de positionnement
    const r = anchor.getBoundingClientRect();
    robotPicker.style.left = `${Math.max(6, Math.min(r.left, innerWidth - robotPicker.offsetWidth - 8))}px`;
    robotPicker.style.top = `${Math.max(6, Math.min(r.bottom + 6, innerHeight - robotPicker.offsetHeight - 8))}px`;
  }

  // ---------- Modale du robot : « Éditer le robot » / « Parler avec le robot » ----------
  let robotModal = null;
  function closeRobotModal() {
    if (!robotModal) return;
    const modal = robotModal;
    robotModal = null;
    modal.observer.disconnect();
    modal.leaveTalk();
    robotPicker.classList.add('hidden');
    robotPicker.classList.remove('in-modal');
    document.body.appendChild(robotPicker);
    modal.overlay.remove();
    if (modal.space.activeTab && !modal.space.activeTab.disposed) kindOf(modal.space.activeTab).focus?.(modal.space.activeTab);
  }
  function openRobotModal(space, which = 'edit', pane, options = {}) {
    UI.closeMenus();
    closeRobotModal();
    const overlay = h('div', 'overlay rm-overlay');
    const card = h('section', 'rm-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', space.name);
    const head = h('div', 'rm-head');
    const face = h('div', 'robot rm-face');
    face.innerHTML = Robot.generate(space.seed, { mic: space.mic === true, traits: space.traits, context: { tabKind: space.activeTab?.kind } }).svg;
    const title = h('div', 'rm-title');
    title.textContent = space.name;
    title.setAttribute('data-no-i18n', '');
    const tabs = h('div', 'rm-tabs');
    tabs.setAttribute('role', 'tablist');
    const close = h('button', 'icon-btn rm-close', '✕');
    close.title = I18n.t('Fermer');
    close.setAttribute('aria-label', I18n.t('Fermer'));
    const body = h('div', 'rm-body');
    const panelEdit = h('div', 'rm-panel rm-edit');
    const panelTalk = h('div', 'rm-panel rm-talk');
    body.append(panelEdit, panelTalk);
    const buttons = {};
    let talking = null;
    let switching = false;
    const modal = { overlay, space, observer: null, leaveTalk() {
      if (!talking) return;
      switching = true;
      PromptEditor.closeFor(talking);
      switching = false;
      talking = null;
    } };
    const renderTalk = () => {
      panelTalk.replaceChildren();
      const tab = space.activeTab?.kind === 'terminal' ? space.activeTab : space.tabs.find((t) => t.kind === 'terminal');
      if (!tab) {
        const empty = h('div', 'rm-empty');
        const msg = h('p', '', 'Pour parler avec ce robot, ouvrez d’abord un terminal : c’est là que sa réponse est envoyée.');
        const open = h('button', 'tb-btn primary', 'Ouvrir un terminal');
        open.addEventListener('click', () => { openTab(space); setTimeout(renderTalk, 80); });
        empty.append(msg, open);
        panelTalk.appendChild(empty);
        return;
      }
      mountTab(tab);
      talking = tab;
      PromptEditor.open(tab, { host: panelTalk, listen: options.listen, onClose: () => { if (!switching) closeRobotModal(); } });
      options = {};
    };
    const select = (id) => {
      for (const [key, button] of Object.entries(buttons)) {
        button.setAttribute('aria-selected', String(key === id));
        button.classList.toggle('active', key === id);
      }
      panelEdit.hidden = id !== 'edit';
      panelTalk.hidden = id !== 'talk';
      if (id === 'talk') renderTalk(); else modal.leaveTalk();
    };
    for (const [id, icon, text] of [['edit', '🎨', 'Éditer le robot'], ['talk', '🎙', 'Parler avec le robot']]) {
      const button = h('button', 'rm-tab');
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.innerHTML = `<span aria-hidden="true">${icon}</span><span class="rm-tab-label"></span>`;
      button.querySelector('.rm-tab-label').textContent = I18n.t(text);
      button.addEventListener('click', () => select(id));
      buttons[id] = button;
      tabs.appendChild(button);
    }
    head.append(face, title, tabs, close);
    card.append(head, body);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    robotModal = modal;
    // La fiche existante (apparence, outil, son, partage, voix) vit dans l'onglet « Éditer »
    robotPicker.classList.add('in-modal');
    panelEdit.appendChild(robotPicker);
    showRobotPicker(space, null, pane);
    // Toute action qui masquait la fiche (réglages, atelier, ranger, terminé) ferme la modale
    modal.observer = new MutationObserver(() => { if (robotPicker.classList.contains('hidden') && robotModal === modal) closeRobotModal(); });
    modal.observer.observe(robotPicker, { attributes: true, attributeFilter: ['class'] });
    close.addEventListener('click', closeRobotModal);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeRobotModal(); });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); closeRobotModal(); } });
    select(which);
    (which === 'talk' ? panelTalk : panelEdit).querySelector('textarea, button, input')?.focus();
  }

  // ---------- Onglets ----------
  function shellLabel(id) { return shells.find((s) => s.id === id)?.label || 'Console'; }
  function defaultShell(space) { return space.lastShell || Settings.data.defaultShell || shells[0]?.id; }

  function mountTab(tab) {
    if (tab.mounted || tab.mounting || tab.disposed) return;
    tab.mounting = true;
    try {
      kindOf(tab).mount(tab, { ...tab.spec, attachOnly: tab.attachOnly ?? tab.spec.attachOnly });
      tab.mounted = true;
    } finally { tab.mounting = false; }
  }

  function mountRemainingTabs() {
    const pending = spaces.flatMap((sp) => sp.tabs).filter((tab) => !tab.mounted);
    pending.sort((a, b) => Number(b.kind === 'terminal') - Number(a.kind === 'terminal'));
    const next = () => {
      const tab = pending.shift();
      if (!tab) return;
      if (!tab.disposed && tab.space.tabs.includes(tab)) {
        try { mountTab(tab); } catch (error) {
          console.error('[restore:mount]', error);
          UI.toast(error.message, { kind: 'error' });
        }
      }
      schedule();
    };
    const schedule = () => {
      if (!pending.length) return;
      if (window.requestIdleCallback) window.requestIdleCallback(next, { timeout: 500 });
      else setTimeout(next, 16);
    };
    schedule();
  }

  function openTab(space, spec = {}, opts = {}) {
    if (typeof spec === 'string') spec = { kind: 'terminal', shellId: spec };
    spec = { kind: 'terminal', ...spec };
    if (spec.kind === 'subscriptions') {
      if (!opts.defer) window.StatusBar?.open('usage');
      return null;
    }
    if (spec.kind === 'terminal') {
      spec.shellId = spec.shellId || defaultShell(space);
      space.lastShell = spec.shellId;
    }
    const kind = TabKinds[spec.kind];
    if (!kind) return null;
    const tab = {
      id: nid('t'), kind: spec.kind, space,
      title: opts.title || kind.defaultTitle(spec),
      customTitle: !!opts.title,
      born: Date.now(),
      model: spec.model && typeof spec.model === 'object' ? spec.model : null, // modèle d'onglet d'origine : { id, icon, name }
      icon: spec.icon || null, // icône choisie à la main (prioritaire)
      shellId: spec.shellId, cwd: spec.cwd, root: spec.root, file: spec.file,
      ptyId: spec.kind === 'terminal' ? spec.sessionId : undefined,
      attachOnly: !!spec.attachOnly,
      mounted: false,
    };

    const tabEl = h('div', 'tab tab-' + spec.kind + (tab.model ? ' from-model' : ''));
    const icon = h('span', 'tab-icon', tabIconHtml(tab));
    if (tab.model) icon.title = `Modèle : ${tab.model.name}`;
    const dot = h('span', 'dot');
    const title = h('span', 'title');
    title.textContent = tab.title;
    const close = h('button', 'close', UI.robotActionIcon('close'));
    shortcutTitle(close, "Fermer l'onglet", 'tabClose');
    tabEl.append(icon, title, dot, close);
    tabEl.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
      if (e.button === 0) activateTab(tab, true);
    });
    tabEl.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab); } });
    tabEl.addEventListener('contextmenu', (e) => { e.preventDefault(); UI.menu(tabMenuItems(tab, icon), e.clientX, e.clientY); });
    close.addEventListener('mousedown', (e) => { if (e.button === 0) e.stopPropagation(); });
    close.addEventListener('click', () => closeTab(tab));
    title.addEventListener('dblclick', () => renameTab(tab));
    makeTabDraggable(tab, tabEl);
    space.tabsEl.appendChild(tabEl);

    const pane = h('div', 'tab-pane');
    space.host.appendChild(pane);
    Object.assign(tab, { el: tabEl, titleEl: title, pane, spec });

    space.tabs.push(tab);
    updateEmpty(space);
    if (!opts.defer) {
      activateTab(tab, !restoring && space === activeSpace);
      mountTab(tab);
    }
    renderCrewTabs(space);
    save();
    return tab;
  }

  // ---------- Icônes d'onglet (type ou modèle) ----------
  const KIND_TEXT = { terminal: '>_', explorer: '📁', editor: '✎', tests: '🧪', docker: '🐳', services: '🛰', prisma: '◆', graphify: '🕸' };
  function tabIconText(tab) { return TabModels.iconHtml(tab.icon || tab.model?.icon || KIND_TEXT[tab.kind] || '•'); }
  function tabIconHtml(tab) {
    if (tab.icon) return TabModels.iconHtml(tab.icon);
    if (tab.model?.icon) return TabModels.iconHtml(tab.model.icon);
    return TabKinds[tab.kind]?.icon || '';
  }

  // Icônes des onglets dans la barre des robots, à droite de chaque robot
  const crewLastClick = { tab: null, at: 0 };
  function renderCrewTabs(space) {
    Navigation.refresh();
    const box = space.crewTabs;
    if (!box) return;
    box.innerHTML = '';
    if (space.tabs.length) {
      const unread = space.tabs.some((t) => t.el.classList.contains('unread'));
      const failing = space.tabs.some((t) => t.el.dataset.badge);
      const n = space.tabs.length;
      const badge = h('button', 'crew-tab crew-count' + (space.asleep ? '' : ' crew-count-alt') + (unread ? ' unread' : '') + (failing ? ' failing' : ''), String(n));
      badge.title = space.asleep
        ? I18n.t(n > 1 ? '{0} onglets (robot endormi : double-clic pour le réveiller)' : '{0} onglet (robot endormi : double-clic pour le réveiller)', n)
        : I18n.t(n > 1 ? '{0} onglets' : '{0} onglet', n);
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        hideTip();
        UI.menu([{ title: space.name }, ...space.tabs.map((t) => ({ label: t.title, icon: tabIconText(t), checked: t === space.activeTab, action: () => revealTab(t) })),
          ...(space.asleep ? ['-', { label: 'Réveiller le robot', icon: '💤', action: () => toggleSleep(space) }] : [])], badge);
      });
      badge.addEventListener('dblclick', (e) => e.stopPropagation());
      box.appendChild(badge);
    }
    if (space.asleep) return;
    const MAX = 6;
    space.tabs.slice(0, MAX).forEach((t) => {
      const chip = h('button', 'crew-tab' + (t === space.activeTab ? ' active' : '') + (t.el.classList.contains('unread') ? ' unread' : '') + (t.el.dataset.badge ? ' failing' : ''), tabIconHtml(t));
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        hideTip();
        // Double-clic (la puce est redessinée entre les deux clics) : ferme l'onglet
        const now = Date.now();
        if (crewLastClick.tab === t && now - crewLastClick.at < 400) { crewLastClick.tab = null; closeTab(t); return; }
        crewLastClick.tab = t; crewLastClick.at = now;
        revealTab(t);
      });
      chip.addEventListener('dblclick', (e) => e.stopPropagation());
      chip.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); e.stopPropagation(); } });
      chip.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); e.stopPropagation(); hideTip(); closeTab(t); } });
      chip.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); hideTip(); UI.menu(tabMenuItems(t, chip), e.clientX, e.clientY); });
      chip.addEventListener('mouseenter', () => showTabTip(chip, t));
      chip.addEventListener('mouseleave', hideTip);
      box.appendChild(chip);
    });
    if (space.tabs.length > MAX) {
      const more = h('button', 'crew-tab more', `+${space.tabs.length - MAX}`);
      more.addEventListener('click', (e) => { e.stopPropagation(); UI.menu(space.tabs.slice(MAX).map((t) => ({ label: t.title, icon: tabIconText(t), action: () => revealTab(t) })), more); });
      box.appendChild(more);
    }
  }

  // Affiche un onglet depuis la barre des robots : son écran, puis sa zone (ressortie, agrandie si besoin), puis l'onglet
  function revealTab(t) {
    const space = t.space;
    const moved = space.screenId !== activeScreenId || space.parked || activeSpace !== space;
    ensureScreen(space); // change d'écran AVANT de toucher à l'agrandissement (mémorisé par écran)
    if (space.parked) unparkSpace(space);
    if (maximized && maximized !== space) { maximized = space; renderLayout(); }
    setActiveSpace(space, false);
    activateTab(t, true);
    if (moved) wave(space);
  }

  // ---------- Défilement de la barre d'onglets ----------
  function updateTabsOverflow(space) {
    const el = space.tabsEl;
    const over = el.scrollWidth > el.clientWidth + 2;
    space.tabsWrap.classList.toggle('overflow', over);
    space.tabsWrap.classList.toggle('can-left', over && el.scrollLeft > 2);
    space.tabsWrap.classList.toggle('can-right', over && el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }

  // ---------- Glisser-déposer des onglets ----------
  let dragTab = null;
  function makeTabDraggable(tab, el) {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => {
      if (tab.titleEl.isContentEditable) { e.preventDefault(); return; }
      dragTab = tab;
      hideTip();
      UI.closeMenus();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', tab.title);
      el.classList.add('dragging');
      setTimeout(() => {
        document.body.classList.add('dragging-tab');
        Layout.beginDrag(tab.space.id, { mode: 'tab', label: tab.title, icon: tabIconHtml(tab), tabKind: tab.kind });
      }, 0);
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      dragTab = null;
      document.body.classList.remove('dragging-tab');
      Layout.endDrag();
      clearTabDropMarks();
    });
  }
  function clearTabDropMarks() {
    document.querySelectorAll('.tab.drop-left, .tab.drop-right, .tabs.drop-end, .tabs-wrap.drop-hot, .crew-item.drop-tab, .drop-new-space').forEach((x) => x.classList.remove('drop-left', 'drop-right', 'drop-end', 'drop-hot', 'drop-tab', 'drop-new-space'));
  }
  // Index d'insertion selon la position du pointeur dans la barre d'onglets
  function tabInsertIndex(space, x) {
    const tabs = space.tabs.filter((t) => t !== dragTab);
    for (let i = 0; i < tabs.length; i++) {
      const r = tabs[i].el.getBoundingClientRect();
      if (x < r.left + r.width / 2) return { index: i, el: tabs[i].el, side: 'left' };
    }
    return { index: tabs.length, el: tabs[tabs.length - 1]?.el, side: 'right' };
  }
  // Barre d'onglets sous le pointeur, même si la couche d'ancrage la recouvre
  function tabBarAt(x, y) {
    const el = document.elementsFromPoint(x, y).find((n) => n.classList?.contains('tabs-wrap'));
    return el ? spaces.find((s) => s.tabsWrap === el) : null;
  }
  function tabBarOver(space, e) {
    e.dataTransfer.dropEffect = 'move';
    Layout.clearZone();
    clearTabDropMarks();
    space.tabsWrap.classList.add('drop-hot');
    const pos = tabInsertIndex(space, e.clientX);
    if (pos.el) pos.el.classList.add(pos.side === 'left' ? 'drop-left' : 'drop-right');
    else space.tabsEl.classList.add('drop-end');
    // Défile automatiquement près des bords
    const r = space.tabsEl.getBoundingClientRect();
    if (e.clientX < r.left + 30) space.tabsEl.scrollLeft -= 12;
    if (e.clientX > r.right - 30) space.tabsEl.scrollLeft += 12;
  }
  function tabBarDrop(space, e) {
    const pos = tabInsertIndex(space, e.clientX);
    const t = dragTab;
    clearTabDropMarks();
    Layout.endDrag();
    moveTab(t, space, pos.index);
  }
  function makeTabDropZone(space) {
    const bar = space.tabsWrap;
    bar.addEventListener('dragover', (e) => {
      if (!dragTab) return;
      e.preventDefault();
      e.stopPropagation();
      tabBarOver(space, e);
    });
    bar.addEventListener('dragleave', (e) => { if (!bar.contains(e.relatedTarget)) clearTabDropMarks(); });
    bar.addEventListener('drop', (e) => {
      if (!dragTab) return;
      e.preventDefault();
      e.stopPropagation();
      tabBarDrop(space, e);
    });
  }

  function fillEmpty(space) {
    space.emptyKinds.innerHTML = '';
    for (const k of ['terminal', 'browser', 'explorer', 'tests', 'docker', 'services', 'prisma', 'graphify']) {
      const b = h('button', 'tb-btn', `${KIND_INFO[k].icon} ${KIND_INFO[k].label}`);
      b.addEventListener('click', () => openKind(space, k));
      space.emptyKinds.appendChild(b);
    }
    space.emptyModels.innerHTML = '';
    const models = TabModels.all();
    if (models.length) space.emptyModels.appendChild(h('div', 'em-title', 'Modèles d\'onglet'));
    const row = h('div', 'empty-actions');
    for (const m of models.slice(0, 10)) {
      const b = h('button', 'tb-btn model-btn', `${TabModels.iconHtml(m.icon)} <span>${esc(m.name)}</span>`);
      b.title = `${TabModels.KINDS[m.kind || 'terminal'].label}${m.dir ? ' · ' + m.dir : ''}${m.commands ? '\n' + m.commands : ''}`;
      b.addEventListener('click', () => TabModels.open(m, space));
      row.appendChild(b);
    }
    const manage = h('button', 'tb-btn ghost-btn', models.length ? '🧩 Gérer…' : '🧩 Créer un modèle d\'onglet…');
    manage.addEventListener('click', () => TabModels.openManager());
    row.appendChild(manage);
    space.emptyModels.appendChild(row);
    const zones = TabModels.all('zone');
    if (zones.length) {
      space.emptyModels.appendChild(h('div', 'em-title', 'Modèles de zone'));
      const zr = h('div', 'empty-actions');
      for (const z of zones.slice(0, 10)) {
        const b = h('button', 'tb-btn model-btn', `${TabModels.iconHtml(z.icon || '🗂')} <span>${esc(z.name)}</span>`);
        b.title = `${TabModels.summary('zone', z)}\n${(z.tabs || []).map((t) => '· ' + (t.name || TabModels.KINDS[t.kind || 'terminal'].label)).join('\n')}`;
        b.addEventListener('click', () => openZoneModel(z, space));
        zr.appendChild(b);
      }
      space.emptyModels.appendChild(zr);
    }
  }

  function setTabTitle(tab, title) {
    tab.customTitle = !!title;
    tab.title = title || tab.autoTitle || kindOf(tab).defaultTitle(tab.spec || {});
    tab.titleEl.textContent = tab.title;
    renderCrewTabs(tab.space);
    save();
  }

  async function renameTab(tab, anchor) {
    if (anchor?.closest('#navigation')) {
      const title = await UI.prompt('Nom de l’onglet', tab.title);
      if (title !== null) setTabTitle(tab, title);
      return;
    }
    editInline(tab.titleEl, (title) => setTabTitle(tab, title));
  }

  // « Aucune » revient à l'icône par défaut (type ou modèle).
  function changeTabIcon(tab, anchor) {
    const a = anchor?.isConnected ? anchor : tab.el.querySelector('.tab-icon') || tab.el;
    TabModels.pickIcon(a, (ic) => {
      tab.icon = ic || null;
      const el = tab.el.querySelector('.tab-icon');
      if (el) el.innerHTML = tabIconHtml(tab);
      renderCrewTabs(tab.space);
      save();
    }, true);
  }

  function tabMenuItems(tab, anchor) {
    const others = spaces.filter((s) => s !== tab.space);
    return [
      { title: I18n.t('Onglet « {0} »', tab.title) },
      { id: 'rename-tab', label: 'Renommer…', icon: UI.robotActionIcon('rename'), action: () => renameTab(tab, anchor) },
      { label: 'Changer l\'icône…', icon: UI.robotActionIcon('icon'), action: () => changeTabIcon(tab, anchor) },
      ...(tab.icon ? [{ label: 'Icône par défaut', icon: UI.robotActionIcon('reset'), action: () => { tab.icon = null; const el = tab.el.querySelector('.tab-icon'); if (el) el.innerHTML = tabIconHtml(tab); renderCrewTabs(tab.space); save(); } }] : []),
      { label: 'Dupliquer', icon: UI.robotActionIcon('duplicate'), disabled: !['terminal', 'explorer', 'tests', 'docker', 'services', 'prisma', 'graphify'].includes(tab.kind), action: () => openTab(tab.space, { kind: tab.kind, ...serializeTab(tab), sessionId: undefined }) },
      { label: 'Déplacer vers', icon: UI.robotActionIcon('move'), submenu: [
        ...others.map((s) => ({ label: s.name + (s.parked ? ' (rangé)' : ''), action: () => moveTab(tab, s) })),
        others.length ? '-' : null,
        { label: 'Nouvel espace', icon: '＋', action: () => { const s = createSpace(); placeSpace(s, tab.space.id); moveTab(tab, s); } },
      ] },
      '-',
      tab.kind === 'editor' ? { label: 'Enregistrer comme modèle d\'onglet', icon: UI.robotActionIcon('model'), disabled: true } : { ...TabModels.saveMenuItem('tab', () => TabModels.tabToModel(tab)), icon: UI.robotActionIcon('model') },
      '-',
      { id: 'close-tab', label: 'Fermer', icon: UI.robotActionIcon('close'), danger: true, hint: shortcutHint('tabClose'), action: () => closeTab(tab) },
      { label: 'Fermer les autres onglets', icon: UI.robotActionIcon('closeOthers'), disabled: tab.space.tabs.length < 2, action: () => tab.space.tabs.filter((t) => t !== tab).forEach((t) => closeTab(t)) },
    ];
  }

  // Déplace un onglet (et son contenu vivant) vers un espace, à une position donnée
  function moveTab(tab, target, index) {
    const from = tab.space;
    const i = from.tabs.indexOf(tab);
    if (from === target) {
      // Réordonne dans le même espace
      if (index == null) return;
      from.tabs.splice(i, 1);
      from.tabs.splice(Math.min(index, from.tabs.length), 0, tab);
      from.tabs.forEach((t) => from.tabsEl.appendChild(t.el));
      renderCrewTabs(from);
      save();
      return;
    }
    from.tabs.splice(i, 1);
    if (from.activeTab === tab) {
      from.activeTab = null;
      const next = from.tabs[Math.min(i, from.tabs.length - 1)];
      if (next) activateTab(next, false);
    }
    updateEmpty(from);
    renderCrewTabs(from);
    tab.space = target;
    const at = index == null ? target.tabs.length : Math.min(index, target.tabs.length);
    target.tabs.splice(at, 0, tab);
    target.tabs.forEach((t) => target.tabsEl.appendChild(t.el));
    target.host.appendChild(tab.pane);
    if (tab.mounted) kindOf(tab).applyTheme?.(tab);
    updateEmpty(target);
    if (target.parked) unparkSpace(target);
    activateTab(tab, true);
    say(target, `Bienvenue, ${tab.title} !`, 1500);
    save();
  }

  async function openExplorer(space, root) {
    if (!root) root = ctx.ws?.root || await api.pickFolder();
    if (root) return openTab(space, { kind: 'explorer', root });
  }

  // Ouvre un fichier dans un onglet éditeur (réutilise l'onglet s'il est déjà ouvert)
  function openFile(space, file, line) {
    for (const s of spaces) {
      const t = s.tabs.find((x) => x.kind === 'editor' && x.file && Platform.pathKey(x.file) === Platform.pathKey(file));
      if (t) {
        revealTab(t);
        if (line) setTimeout(() => TabKinds.editor.reveal(t, line), 50);
        return t;
      }
    }
    return openTab(space || ensureSpace(), { kind: 'editor', file, line });
  }

  function ensureSpace() {
    if (activeSpace) return activeSpace;
    const s = createSpace();
    placeSpace(s);
    return s;
  }

  function setAutoTitle(tab, short, full) {
    tab.autoTitle = short;
    if (!tab.customTitle) { tab.title = short; tab.titleEl.textContent = short; }
    tab.el.title = full || short;
    Navigation.refresh();
  }

  function markUnread(tab) {
    if (tab.space.activeTab !== tab && Date.now() - tab.born > 2000 && !tab.el.classList.contains('unread')) { tab.el.classList.add('unread'); renderCrewTabs(tab.space); }
  }

  function activateTab(tab, focus) {
    const space = tab.space;
    if (focus && !restoring && space.screenId !== activeScreenId) switchScreen(space.screenId);
    for (const t of space.tabs) {
      const on = t === tab;
      t.el.classList.toggle('active', on);
      t.pane.classList.toggle('active', on);
    }
    space.activeTab = tab;
    space.promptBtn.disabled = tab.kind !== 'terminal';
    tab.el.classList.remove('unread');
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    renderCrewTabs(space);
    updateTabsOverflow(space);
    if (space.bot?.traits?.tool === 'auto') {
      const nb = botFor(space);
      if (nb.tool !== space.bot.tool) { space.bot = nb; applyBot(space); }
    }
    if (!restoring) requestAnimationFrame(() => {
      if (restoring || !tab.space.tabs.includes(tab) || tab.space.activeTab !== tab) return;
      mountTab(tab);
      kindOf(tab).activate(tab);
      if (focus) { setActiveSpace(tab.space, false); if (!CommandPalette.isOpen) kindOf(tab).focus(tab); }
    });
    save();
  }

  async function closeTab(tab, silent) {
    if (tab.mounted && !silent && kindOf(tab).canClose && !(await kindOf(tab).canClose(tab))) return;
    const space = tab.space;
    if (tab.mounted) kindOf(tab).dispose(tab);
    else if (tab.kind === 'terminal' && tab.ptyId) {
      if (tab.attachOnly) api.detachPty(tab.ptyId); else api.kill(tab.ptyId);
    }
    tab.disposed = true;
    tab.el.remove();
    tab.pane.remove();
    const i = space.tabs.indexOf(tab);
    if (i < 0) return;
    space.tabs.splice(i, 1);
    renderCrewTabs(space);
    if (silent) { updateEmpty(space); return; }
    if (space.activeTab === tab) {
      space.activeTab = null;
      const next = space.tabs[Math.min(i, space.tabs.length - 1)];
      if (next) activateTab(next, true);
    }
    updateEmpty(space);
    if (!space.tabs.length) say(space, 'Plus rien à faire… je m\'ennuie !');
    save();
  }

  function resizeTab(tab) {
    if (!tab || restoring || !tab.pane.offsetParent) return;
    mountTab(tab);
    kindOf(tab).resize(tab);
  }
  function updateEmpty(space) {
    space.empty.classList.toggle('hidden', space.tabs.length > 0);
    space.promptBtn.disabled = space.activeTab?.kind !== 'terminal';
  }

  // ---------- Types d'onglets / d'espaces ----------
  function allFavorites() {
    const favs = [...(Settings.data.explorerFavorites || [])];
    for (const f of ctx.ws?.favorites || []) favs.push({ ...f, fromWs: true });
    return favs;
  }

  // Racine du projet pour les tests / Docker / services : le workspace, sinon un dossier choisi
  async function projectRoot() {
    if (ctx.ws) return ctx.ws.root;
    const p = await api.pickFolder();
    return p;
  }

  // Ouvre un type dans un espace (ou dans un nouvel espace si space est null)
  // Complète une spécification d'onglet (dossier demandé si besoin). memo : réutilise le dossier choisi
  async function resolveSpec(spec, memo = {}) {
    spec = { ...spec };
    const ask = async (fn) => { if (!('root' in memo)) memo.root = await fn(); return memo.root; };
    if (spec.kind === 'explorer' && !spec.root) { spec.root = ctx.ws?.root || await ask(() => api.pickFolder()); if (!spec.root) return null; }
    if (spec.kind === 'explorer-pick') { spec = { kind: 'explorer', root: await api.pickFolder(ctx.ws?.root) }; if (!spec.root) return null; }
    if (['tests', 'docker', 'services', 'prisma', 'graphify'].includes(spec.kind) && !spec.root) { spec.root = await ask(projectRoot); if (!spec.root) return null; }
    return spec;
  }

  async function openKind(space, kind, extra = {}) {
    if ((extra.kind || kind) === 'subscriptions') { window.StatusBar?.open('usage'); return; }
    const spec = await resolveSpec({ kind, ...extra });
    if (!spec) return;
    let s = space;
    if (!s) {
      if (maximized) maximized = null;
      s = createSpace();
      placeSpace(s);
    }
    const { title, ...rest } = spec;
    const tab = openTab(s, rest, { title });
    setActiveSpace(s, true);
    if (!space) setTimeout(() => say(s, rest.model ? `${rest.model.name} : c'est parti !` : `Bonjour, je suis ${s.bot.name} !`), 150);
    return tab;
  }

  // ---------- Modèles de zone et d'écran ----------
  const tabTitle = (tm) => (tm.autoTitle || !tm.name ? undefined : tm.name);
  async function resolveZone(zm, memo) {
    const out = [];
    for (const tm of zm.tabs || []) { const spec = await resolveSpec(TabModels.specFor(tm), memo); if (spec) out.push({ spec, title: tabTitle(tm) }); }
    return out;
  }
  function fillSpace(sp, zm, specs, focus) {
    const opened = specs.map(({ spec, title }) => openTab(sp, spec, { title })).filter(Boolean);
    const at = opened[zm.activeTab] || opened[0];
    if (at) activateTab(at, focus);
    return opened;
  }
  // Ouvre un modèle de zone : nouvel espace, ou ajoute ses onglets à « space »
  async function openZoneModel(zm, space) {
    const specs = await resolveZone(zm, {});
    let s = space;
    if (!s) {
      if (maximized) maximized = null;
      s = createSpace({ name: zm.name || undefined, seed: zm.seed, traits: zm.traits, icon: zm.icon });
      placeSpace(s);
    }
    fillSpace(s, zm, specs, true);
    setActiveSpace(s, true);
    renderCrew();
    if (!space) { wave(s); setTimeout(() => say(s, `${zm.name || s.name} : c'est parti !`), 150); }
    save();
    return s;
  }
  // Ouvre un modèle d'écran : nouvel écran avec ses zones et sa disposition
  async function openScreenModel(sm) {
    const memo = {};
    const resolved = [];
    for (const z of sm.zones || []) resolved.push({ z, specs: await resolveZone(z, memo) });
    const sc = { id: `sc${++screenSeq}-${Date.now().toString(36)}`, name: sm.name || `Écran ${screens.length + 1}`, color: sm.color || null, tree: null, maximizedId: null };
    screens.push(sc);
    switchScreen(sc.id);
    maximized = null;
    const made = resolved.map(({ z, specs }) => {
      const sp = createSpace({ name: z.name || undefined, seed: z.seed, traits: z.traits, icon: z.icon, screenId: sc.id });
      fillSpace(sp, z, specs, false);
      return sp;
    });
    Layout.set(Layout.deserialize(sm.layout, (i) => made[i]?.id));
    renderLayout();
    renderCrew();
    if (made[0]) { setActiveSpace(made[0], true); wave(made[0]); }
    save();
    return sc;
  }
  // Instantanés de l'état actuel (pour créer un modèle)
  function snapshotSpace(sp) {
    const tabs = sp.tabs.filter((t) => t.kind !== 'editor');
    return { name: sp.name, seed: sp.seed, traits: sp.traits || undefined, icon: sp.icon || undefined, activeTab: Math.max(0, tabs.indexOf(sp.activeTab)), tabs: tabs.map(TabModels.tabToModel) };
  }
  function snapshotScreen(sc) {
    syncScreen();
    const list = spaces.filter((sp) => sp.screenId === sc.id && !sp.parked);
    return { name: sc.name, color: sc.color || undefined, zones: list.map(snapshotSpace), layout: Layout.serialize(sc.tree, (id) => list.findIndex((s) => s.id === id)) };
  }

  function kindItems(space) {
    const favs = allFavorites();
    const hint = (k) => (space ? '' : k);
    const models = TabModels.all();
    const zoneCount = TabModels.all('zone').length;
    return [
      { title: space ? `Ajouter à ${space.name}` : 'Nouvel espace' },
      { label: 'Navigateur', icon: '🌐', action: () => openKind(space, 'browser') },
      { label: 'Terminal', icon: KIND_INFO.terminal.icon, hint: shortcutHint(space ? 'tabNew' : 'spaceNew'), action: () => openKind(space, 'terminal') },
      { label: 'Terminal (choisir le shell)', icon: '', submenu: shells.map((sh) => ({ label: sh.label, checked: sh.id === (Settings.data.defaultShell || shells[0]?.id), action: () => openKind(space, 'terminal', { shellId: sh.id }) })) },
      { label: 'Depuis un modèle d\'onglet', icon: '🧩', hint: models.length ? String(models.length) : '', submenu: TabModels.menuItems(space) },
      { label: space ? 'Onglets d\'un modèle de zone' : 'Depuis un modèle de zone', icon: '🗂', hint: zoneCount ? String(zoneCount) : '', submenu: TabModels.zoneMenuItems(space) },
      '-',
      { label: 'Explorateur de fichiers', icon: '📁', hint: ctx.ws ? 'workspace' : hint('Ctrl+Maj+E'), action: () => openKind(space, 'explorer') },
      { label: 'Explorateur — choisir un dossier…', icon: '📂', action: () => openKind(space, 'explorer-pick') },
      { label: 'Explorateur favori', icon: '⭐', submenu: [
        ...favs.map((f) => ({ label: f.name || f.path, hint: f.fromWs ? 'workspace' : '', action: () => openKind(space, 'explorer', { root: f.path }) })),
        favs.length ? '-' : { label: 'Aucun favori', disabled: true },
        { label: 'Gérer les favoris…', icon: '⚙', action: () => Settings.open('favorites') },
      ] },
      '-',
      { label: 'Tests', icon: '🧪', hint: ctx.ws ? 'workspace' : 'dossier…', action: () => openKind(space, 'tests') },
      { label: 'Docker', icon: '🐳', hint: ctx.ws ? 'workspace' : 'dossier…', action: () => openKind(space, 'docker') },
      { label: 'Services', icon: '🛰', hint: ctx.ws ? 'workspace' : 'dossier…', action: () => openKind(space, 'services') },
      { label: 'Prisma / BDD', icon: '◆', hint: ctx.ws ? 'workspace' : 'dossier…', action: () => openKind(space, 'prisma') },
      { label: 'Graphify', icon: '🕸', hint: ctx.ws ? 'workspace' : 'dossier…', action: () => openKind(space, 'graphify') },
    ];
  }

  // ---------- Édition en ligne ----------
  function editInline(el, commit) {
    const old = el.textContent;
    el.contentEditable = 'true';
    el.focus();
    document.getSelection().selectAllChildren(el);
    const done = (ok) => {
      el.contentEditable = 'false';
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('blur', onBlur);
      const v = el.textContent.trim();
      if (ok) commit(v); else el.textContent = old;
    };
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
    };
    const onBlur = () => done(true);
    el.addEventListener('keydown', onKey);
    el.addEventListener('blur', onBlur);
  }

  // ---------- Dispositions suggérées ----------
  function showLayoutPicker(anchor) {
    const ids = Layout.leaves();
    const box = h('div', 'menu layout-picker');
    box.appendChild(h('div', 'menu-title', 'Dispositions suggérées'));
    const grid = h('div', 'lp-grid');
    for (const p of Layout.presets(ids)) {
      const card = h('button', 'lp-card');
      card.appendChild(Layout.thumbnail(p.tree));
      card.appendChild(h('span', 'lp-name', esc(p.name)));
      card.addEventListener('click', () => {
        box.remove();
        maximized = null;
        Layout.set(JSON.parse(JSON.stringify(p.tree)));
        renderLayout();
        save();
      });
      grid.appendChild(card);
    }
    if (!ids.length) grid.appendChild(h('div', 'tpl-empty', 'Aucun espace visible.'));
    box.appendChild(grid);
    const foot = h('div', 'rp-foot');
    const eq = h('button', 'tb-btn', '⇔ Équilibrer les tailles');
    eq.addEventListener('click', () => { box.remove(); Layout.equalize(); renderLayout(); save(); });
    const tip2 = h('span', 'lp-tip', 'Astuce : glissez un robot sur un espace pour l\'ancrer où vous voulez.');
    foot.append(eq, tip2);
    box.appendChild(foot);
    document.body.appendChild(box);
    const r = anchor.getBoundingClientRect();
    box.style.left = `${Math.max(6, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = `${r.bottom + 6}px`;
    const close = (e) => { if (!box.contains(e.target)) { box.remove(); document.removeEventListener('mousedown', close, true); } };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  // ---------- Actions et raccourcis ----------
  function shortcutHint(id) {
    const action = Shortcuts.actions.find((action) => action.id === id);
    return action ? Shortcuts.bindings(action, Settings.data.shortcuts).map((binding) => Shortcuts.format(binding, Platform.isMac)).join(' / ') : '';
  }
  function shortcutTitle(node, label, id, suffix = '') {
    node.dataset.shortcutLabel = label;
    node.dataset.shortcutAction = id;
    node.dataset.shortcutSuffix = suffix;
    const hint = shortcutHint(id);
    node.title = I18n.t(label) + (hint ? ` (${hint})` : '') + I18n.t(suffix);
  }

  function refreshShortcutHelp() {
    const table = $('#help table');
    table.querySelectorAll('[data-global-shortcut]').forEach((row) => row.remove());
    const first = table.querySelector('tr');
    for (const action of Shortcuts.actions.filter((action) => !/^(zone|screen)[1-9]$/.test(action.id))) {
      const row = h('tr');
      row.dataset.globalShortcut = action.id;
      const keys = h('td');
      keys.textContent = shortcutHint(action.id) || I18n.t('Désactivé');
      const label = h('td');
      label.textContent = I18n.t(action.label);
      row.append(keys, label); first.parentNode.insertBefore(row, first);
    }
    $('#btn-settings').title = `${I18n.t('Paramètres')} (${shortcutHint('settings')})`;
    $('#btn-new-screen').title = I18n.t('Créer un set de zones (clic droit : depuis un modèle d’écran)') + ` · ${shortcutHint('screenPrevious')} / ${shortcutHint('screenNext')}`;
    const nodes = new Set(document.querySelectorAll('[data-shortcut-action]'));
    for (const space of spaces) space.el.querySelectorAll('[data-shortcut-action]').forEach((node) => nodes.add(node));
    for (const node of nodes) shortcutTitle(node, node.dataset.shortcutLabel, node.dataset.shortcutAction, node.dataset.shortcutSuffix);
  }

  function newSpace() { openKind(null, 'terminal'); }

  function cycleTab(dir) {
    const s = activeSpace;
    if (!s || s.tabs.length < 2) return;
    const i = s.tabs.indexOf(s.activeTab);
    activateTab(s.tabs[(i + dir + s.tabs.length) % s.tabs.length], true);
  }

  function focusSpaceAt(i) {
    const visible = visibleSpaces();
    const s = visible[(i + visible.length) % visible.length];
    if (!s) return;
    if (s.parked) return unparkSpace(s);
    if (maximized) { maximized = s; renderLayout(); }
    setActiveSpace(s, true);
    wave(s);
  }

  // Parler au robot : terminal → éditeur de prompt (robot en grand) ; autres onglets → dictée directe
  let dictation = null;
  // Statut micro d'un robot : équipement visible en permanence, ondes animées quand il écoute
  function giveMic(space, on = true) {
    if (!space || (space.mic === true) === on) return;
    space.mic = on;
    applyBot(space);
    save();
    if (on) UI.toast(I18n.t('🎙 {0} a maintenant le micro', space.name));
  }
  function setListening(space, on) {
    if (!space) return;
    for (const el of [space.el, space.crewEl, space.crewMini]) el?.classList.toggle('listening', on);
  }
  // Petite fenêtre flottante : niveau sonore + texte reconnu en direct
  function voiceHud(space) {
    const box = h('div', 'voice-hud');
    const bars = h('div', 'voice-hud-bars');
    for (let i = 0; i < 9; i++) bars.appendChild(h('i'));
    const label = h('div', 'voice-hud-text');
    const stopBtn = h('button', 'voice-hud-stop', '■');
    stopBtn.title = I18n.t('Arrêter et insérer');
    box.append(bars, label, stopBtn);
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
    const r = space.el.getBoundingClientRect();
    box.style.left = `${Math.max(8, r.left + r.width / 2 - 170)}px`;
    box.style.top = `${Math.max(8, r.bottom - 86)}px`;
    label.textContent = I18n.t('Je t’écoute…');
    let stopHandler = () => {};
    stopBtn.addEventListener('click', () => stopHandler());
    return {
      level: (v) => box.style.setProperty('--lvl', v.toFixed(2)),
      text: (t) => { label.textContent = t; label.classList.add('live'); },
      state: (kind, info) => {
        box.classList.toggle('thinking', kind === 'thinking' || kind === 'downloading');
        if (kind === 'thinking') label.classList.add('final');
        if (kind === 'downloading') label.textContent = I18n.t('Je télécharge mes oreilles (une seule fois)… {0} %', String(info.total ? Math.round(info.loaded / info.total * 100) : 0));
      },
      onStop: (fn) => { stopHandler = fn; },
      close: () => box.remove(),
    };
  }
  async function voiceFor(tab, space = tab?.space || activeSpace) {
    if (!tab) { UI.toast(I18n.t('Ouvrez un onglet pour dicter du texte.')); return; }
    if (tab.kind === 'terminal') { mountTab(tab); PromptEditor.open(tab, { listen: true }); return; }
    if (dictation && Voice.owner === tab) { Voice.stop(); return; }
    let mine;
    const mode = Settings.data.voiceMode;
    const hud = voiceHud(space);
    try {
      mine = dictation = await Voice.start({
        owner: tab,
        mode,
        onLevel: hud.level,
        onPartial: hud.text,
        onState: (kind, info) => {
          setListening(space, kind === 'listening');
          hud.state(kind, info);
          if (kind === 'downloading') space.micBtn.title = `${info.total ? Math.round(info.loaded / info.total * 100) : 0} %`;
        },
      });
    } catch (e) { hud.close(); UI.toast(e.message, { kind: 'error' }); return; }
    space.micBtn.classList.add('on');
    hud.onStop(() => mine.stop());
    const result = await mine.done;
    if (dictation === mine) dictation = null;
    hud.close();
    // Ne pas éteindre le voyant si une nouvelle écoute a repris sur le même robot
    if (Voice.owner?.space !== space) { setListening(space, false); space.micBtn.classList.remove('on'); }
    if (result?.error) { UI.toast(result.error, { kind: 'error' }); return; }
    if (!result || result.empty) { if (result) say(space, 'Je n’ai rien entendu. Réessaie ?', 2000); return; }
    const parsed = VoiceText.parse(result.text, { allowSubmit: false });
    try { UI.toast(await Voice.insert(tab, parsed.text)); say(space, '« ' + parsed.text + ' »', 2500); }
    catch (e) { UI.toast(e.message, { kind: 'error' }); }
  }

  // Échap arrête l'écoute de l'onglet actif (avant que le terminal ou la fenêtre ne le reçoive)
  window.addEventListener('keydown', (e) => {
    const owner = Voice.owner;
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !owner) return;
    if (owner.space !== activeSpace || owner.space.activeTab !== owner) return;
    e.preventDefault(); e.stopImmediatePropagation();
    Voice.stop();
  }, true);

  function runShortcut(action) {
    const tab = activeSpace?.activeTab;
    const commands = {
      palette: () => CommandPalette.toggle(),
      settings: () => Settings.open(),
      workspaceOpen: pickWorkspace,
      workspacePrevious: () => api.navigateWorkspace(-1),
      workspaceNext: () => api.navigateWorkspace(1),
      spaceNew: newSpace,
      tabNew: () => activeSpace ? openTab(activeSpace) : newSpace(),
      explorer: () => openKind(activeSpace, 'explorer'),
      prompt: () => { if (tab?.kind === 'terminal') { mountTab(tab); PromptEditor.open(tab); } },
      voice: () => voiceFor(tab),
      tabClose: () => tab && closeTab(tab),
      maximize: () => activeSpace && toggleMaximize(activeSpace),
      layout: () => showLayoutPicker($('#btn-layout')),
      tabPrevious: () => cycleTab(-1),
      tabNext: () => cycleTab(1),
      zonePrevious: () => focusSpaceAt(visibleSpaces().indexOf(activeSpace) - 1),
      zoneNext: () => focusSpaceAt(visibleSpaces().indexOf(activeSpace) + 1),
      screenPrevious: () => cycleScreen(-1),
      screenNext: () => cycleScreen(1),
    };
    if (commands[action]) commands[action]();
    else if (/^zone[1-9]$/.test(action)) focusSpaceAt(+action.slice(4) - 1);
    else if (/^screen[1-9]$/.test(action)) {
      const screen = screens[+action.slice(6) - 1];
      if (screen) switchScreen(screen.id);
    }
  }

  function cycleScreen(dir) {
    const index = screens.findIndex((screen) => screen.id === activeScreenId);
    const screen = screens[(index + dir + screens.length) % screens.length];
    if (screen) switchScreen(screen.id);
  }

  api.onShortcut((action) => {
    if (action === 'palette' && !Settings.isOpen) CommandPalette.toggle();
    else if (!Settings.isOpen && !CommandPalette.isOpen && !document.querySelector('.prompt-overlay')) runShortcut(action);
  });

  window.addEventListener('keydown', (e) => {
    if (Settings.isOpen) {
      if (e.target.closest?.('[data-recording]')) return;
      if (e.key === 'Escape') { Settings.close(); e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    const action = Shortcuts.match(e, Settings.data.shortcuts, Platform.isMac);
    if (action === 'palette') {
      if (!e.repeat) CommandPalette.toggle();
      e.preventDefault(); e.stopImmediatePropagation();
      return;
    }
    if (CommandPalette.isOpen) return;
    if (e.target.closest?.('.prompt-overlay')) return;
    if (/^voiceEdit/.test(action || '')) return; // raccourcis propres à l'éditeur de prompt
    let handled = true;
    if (e.key === 'Escape' && !$('#help').classList.contains('hidden')) $('#help').classList.add('hidden');
    else if (e.target.closest?.('.overlay, .menu')) return;
    else if (action) { if (!e.repeat || !['workspacePrevious', 'workspaceNext'].includes(action)) runShortcut(action); }
    else handled = false;
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  $('#btn-new-space').addEventListener('click', (e) => { e.stopPropagation(); UI.menu(kindItems(null), $('#btn-new-space')); });
  $('#btn-layout').addEventListener('click', (e) => { e.stopPropagation(); showLayoutPicker($('#btn-layout')); });
  $('#btn-models').addEventListener('click', () => TabModels.openManager());
  const newScreenMenu = () => [{ label: 'Nouvel écran vide', icon: '＋', action: addScreen }, '-', ...TabModels.screenMenuItems()];
  $('#btn-new-screen').addEventListener('click', (e) => {
    if (!TabModels.all('screen').length) return addScreen();
    e.stopPropagation();
    UI.menu(newScreenMenu(), $('#btn-new-screen'));
  });
  $('#btn-new-screen').addEventListener('contextmenu', (e) => { e.preventDefault(); UI.menu(newScreenMenu(), e.clientX, e.clientY); });
  api.onReceiveSpaces((state) => receiveSpaces(state));
  // Fermeture d'une fenêtre secondaire : ses espaces retournent dans la fenêtre principale
  api.onCloseRequest(async (opts) => {
    if (!spaces.some((sp) => sp.tabs.length)) return api.closeWindowNow(null);
    // Workspace fermé depuis le téléphone : personne devant le PC, on renvoie les espaces sans rien arrêter
    const choice = opts?.remote ? 'return' : await closeChoice();
    if (choice === 'return') {
      spaces.forEach((sp) => sp.tabs.forEach((t) => { if (t.kind === 'terminal' && t.ptyId) t.attachOnly = true; }));
      api.closeWindowNow(payloadFor(spaces));
    } else if (choice === 'kill') {
      for (const sp of [...spaces]) for (const t of [...sp.tabs]) closeTab(t, true);
      api.closeWindowNow(null);
    }
  });
  function closeChoice() {
    return new Promise((resolve) => {
      const ov = h('div', 'overlay dlg-overlay');
      const card = h('div', 'dlg');
      card.innerHTML = `<h3>Fermer cette fenêtre ?</h3><p class="dlg-msg">Elle contient ${spaces.length} espace(s). Que faire de leurs onglets ?</p>`;
      const row = h('div', 'dlg-actions close-choice');
      const b = (label, cls, v) => { const x = h('button', 'tb-btn ' + cls, label); x.addEventListener('click', () => { ov.remove(); resolve(v); }); row.appendChild(x); return x; };
      b('Annuler', '', null);
      b('Fermer et arrêter les terminaux', 'danger-btn', 'kill');
      b('↩ Renvoyer dans la fenêtre principale', 'primary', 'return').focus();
      card.appendChild(row);
      ov.appendChild(card);
      document.body.appendChild(ov);
    });
  }
  // Un onglet part dans un nouvel espace (sur l'écran donné, l'écran courant par défaut)
  function tabToNewSpace(t, screenId) {
    if (screenId && screenId !== activeScreenId) switchScreen(screenId);
    if (maximized) maximized = null;
    const s = createSpace();
    placeSpace(s, t.space.screenId === activeScreenId && !t.space.parked ? t.space.id : undefined);
    moveTab(t, s);
    wave(s);
  }
  // Pendant le glisser d'un onglet, la barre des robots est mise en évidence (zone de dépôt)
  crewEl.addEventListener('dragover', (e) => {
    if (!dragTab || e.target.closest('.screen-group')) return;
    e.preventDefault();
    crewEl.classList.add('drop-new-space');
  });
  crewEl.addEventListener('dragleave', (e) => { if (!crewEl.contains(e.relatedTarget)) crewEl.classList.remove('drop-new-space'); });
  crewEl.addEventListener('drop', (e) => {
    crewEl.classList.remove('drop-new-space');
    if (!dragTab || e.target.closest('.screen-group')) return;
    e.preventDefault();
    const t = dragTab;
    Layout.endDrag();
    tabToNewSpace(t);
  });
  // Déposer un onglet sur « ＋ Espace » : il part dans un nouvel espace
  $('#btn-new-space').addEventListener('dragover', (e) => { if (dragTab) { e.preventDefault(); $('#btn-new-space').classList.add('drop-hot'); } });
  $('#btn-new-space').addEventListener('dragleave', () => $('#btn-new-space').classList.remove('drop-hot'));
  $('#btn-new-space').addEventListener('drop', (e) => {
    $('#btn-new-space').classList.remove('drop-hot');
    if (!dragTab) return;
    e.preventDefault();
    const t = dragTab;
    Layout.endDrag();
    tabToNewSpace(t);
  });
  $('#btn-settings').addEventListener('click', () => Settings.open());
  $('#btn-help').addEventListener('click', () => $('#help').classList.remove('hidden'));
  $('#help-close').addEventListener('click', () => $('#help').classList.add('hidden'));
  $('#help-shortcuts').addEventListener('click', () => { $('#help').classList.add('hidden'); Settings.open('shortcuts'); });
  $('#help').addEventListener('mousedown', (e) => { if (e.target.id === 'help') $('#help').classList.add('hidden'); });
  wsBadge.addEventListener('click', workspaceMenu);

  // ---------- Paramètres ----------
  function applyWorkspaceLayout() {
    syncScreen();
    for (const screen of screens) {
      const ids = spaces.filter((space) => space.screenId === screen.id && !space.parked).map((space) => space.id);
      if (screen.id === activeScreenId && activeSpace && ids.includes(activeSpace.id)) ids.splice(0, 0, ...ids.splice(ids.indexOf(activeSpace.id), 1));
      screen.tree = SidebarThemes.workspaceTree(Settings.data.sidebarTheme, ids);
      screen.maximizedId = Settings.data.sidebarTheme === 'focus' && ids.length ? ids[0] : null;
    }
    Layout.set(curScreen().tree);
    maximized = byId(curScreen().maximizedId) || null;
    renderLayout(); save();
  }
  function applyRobotSettings() {
    document.body.classList.toggle('no-robot-anim', !Settings.data.robotAnimations);
    document.body.dataset.crewStyle = Settings.data.crewStyle || 'classic';
    document.body.dataset.toolAnim = Settings.data.toolAnim || 'tap';
  }
  // Le téléphone (accès distant / relais) utilise le même moteur et les mêmes réglages vocaux
  const publishVoice = () => api.sttConfig({ model: Settings.data.voiceModel, language: Settings.data.voiceLanguage, sayEnter: Settings.data.voiceSayEnter });
  publishVoice();
  Settings.onChange((changed) => {
    if (changed.includes('sidebarTheme')) applyWorkspaceLayout();
    if (changed.includes('topRobotBar')) Navigation.topBar(Settings.data.topRobotBar);
    if (changed.some((k) => ['voiceModel', 'voiceLanguage', 'voiceSayEnter'].includes(k))) publishVoice();
    if (changed.includes('shortcuts') || changed.includes('language')) refreshShortcutHelp();
    if (changed.includes('theme')) {
      Themes.apply(Settings.data.theme);
      spaces.forEach(applyBot);
      renderCrew();
      renderWorkspace();
      Editor.applyTheme();
    }
    if (changed.includes('robotAnimations') || changed.includes('crewStyle') || changed.includes('toolAnim')) applyRobotSettings();
    if (changed.includes('robotBodyInZone')) spaces.forEach(applyBot);
    if (changed.includes('crewStyle')) requestAnimationFrame(() => spaces.forEach((sp) => resizeTab(sp.activeTab)));
    if (changed.includes('language')) { I18n.setLang(Settings.data.language); Navigation.refresh(); }
    if (changed.includes('robotVoice')) publishSpeech();
    if (changed.includes('tabModels') || changed.includes('zoneModels') || changed.includes('hiddenPresetIds')) spaces.forEach(fillEmpty);
    if (changed.some((k) => k.startsWith('editor') || k === 'fontFamily' || k === 'fontSize')) Editor.applySettings();
    for (const s of spaces) for (const t of s.tabs) if (t.mounted) kindOf(t).applySettings?.(t, changed);
  });

  // API partagée avec les modules d'onglets
  window.CAI = {
    h, say, talk, save, openTab, openExplorer, openFile, openKind, setAutoTitle, setTabTitle, markUnread, shellLabel, spaces, serializeTab,
    activateTab, closeTab, moveTab, openZoneModel, openScreenModel, snapshotSpace, snapshotScreen,
    revealTerminal(tab) {
      if (tab.space.parked) unparkSpace(tab.space);
      if (maximized && maximized !== tab.space) { maximized = null; renderLayout(); }
      activateTab(tab, true);
    },
    get currentScreen() { return curScreen(); },
    applyWorkspaceLayout,
    get screens() { return screens; },
    get paletteKinds() { return Object.entries(KIND_INFO).map(([id, info]) => ({ id, ...info })); },
    tabIconHtml,
    revealTab,
    revealSpace(space) {
      if (!spaces.includes(space)) throw new Error('Cette zone n’existe plus');
      ensureScreen(space);
      if (space.parked || space.asleep) unparkSpace(space);
      if (maximized && maximized !== space) { maximized = space; renderLayout(); }
      setActiveSpace(space, true);
    },
    switchScreen,
    shortcutHint,
    createPaletteScreen: addScreen,
    createPaletteSpace(screenId) {
      if (!screens.some((sc) => sc.id === screenId)) throw new Error('Cet écran n’existe plus');
      switchScreen(screenId);
      if (maximized) { maximized = null; renderLayout(); }
      const space = createSpace({ screenId });
      placeSpace(space);
      setActiveSpace(space, true);
      save();
      return space;
    },
    ensureSpace,
    refreshCrew: () => spaces.forEach(renderCrewTabs),
    setWorkspace: (ws) => { if (ws) { ctx.ws = ws; renderWorkspace(); spaces.forEach(fillEmpty); } },
    get activeSpace() { return activeSpace; },
    giveMic, setListening,
    get shells() { return shells; },
    get ws() { return ctx.ws; },
    get scope() { return 'term:' + (Platform.pathKey(ctx.ws?.root) || 'global'); },
  };
  CommandPalette.init();
  Navigation.init({
    workspaceIdentity: () => ctx.ws && ctx.wsBot ? { svg: ctx.wsBot.svg, accent: Themes.spaceAccent(ctx.wsBot) } : null,
    editRobot: (space) => spaceStudio(space),
    renameTab, changeTabIcon,
    topBar: (visible) => Settings.set({ topRobotBar: visible }),
    screenMenu, screenColor, spaceMenu: spaceMenuItems, tabMenu: tabMenuItems,
    zoneActions: (space) => [
      { label: 'Rédiger un prompt', icon: UI.robotActionIcon('rename'), disabled: space.activeTab?.kind !== 'terminal', action: () => { CAI.revealSpace(space); space.promptBtn.click(); } },
      { label: space.parked ? 'Réveiller le robot' : 'Ranger l\'espace', icon: UI.robotActionIcon(space.parked ? 'wake' : 'sleep'), action: () => space.parked ? unparkSpace(space) : parkSpace(space) },
      { label: maximized === space ? 'Restaurer' : 'Agrandir', icon: UI.robotActionIcon('expand'), action: () => { CAI.revealSpace(space); toggleMaximize(space); } },
      { id: 'edit-robot', label: 'Modifier le robot', icon: UI.robotActionIcon('edit'), action: () => spaceStudio(space) },
      { label: 'Ouvrir un onglet', icon: UI.robotActionIcon('add'), submenu: kindItems(space) },
      { ...spaceMenuItems(space).find((item) => item?.danger), icon: UI.robotActionIcon('close') },
    ],
    robotSvg: (space) => Robot.generate(space.seed, { legs: true, traits: space.traits, context: { tabKind: space.activeTab?.kind } }).svg,
    spaceColor: (space) => Themes.spaceAccent(space.bot),
    speak: (space) => { CAI.revealSpace(space); voiceFor(space.activeTab, space); },
    openWorkspace: pickWorkspace, workspaceMenu, addZone: addZoneDialog,
    addTab: (space, anchor) => UI.menu(kindItems(space), anchor),
    models: () => $('#btn-models').click(),
    resize: () => visibleSpaces().forEach((space) => resizeTab(space.activeTab)),
  });

  // ---------- Démarrage ----------
  // Écran de chargement (#boot, dans index.html) : visible dès le premier rendu, retiré une fois l'état restauré.
  const bootEl = document.getElementById('boot');
  const bootStep = (txt) => { const el = document.getElementById('boot-step'); if (el) el.textContent = txt; };
  // Une fenêtre masquée ou réduite ne se redessine pas : la restauration ne doit pas l'attendre indéfiniment.
  const nextPaint = () => new Promise((r) => { requestAnimationFrame(() => setTimeout(r, 0)); setTimeout(r, 250); });
  let bootDone = false;
  function hideBoot() {
    if (bootDone || !bootEl) return;
    bootDone = true;
    bootEl.classList.add('done');
    setTimeout(() => bootEl.remove(), 300);
  }
  setTimeout(hideBoot, 20000); // filet de sécurité

  (async () => {
    ctx = await api.context();
    document.getElementById('boot-title').textContent = `Ouverture de ${ctx.ws?.name || 'RobotConsole'}…`;
    try { document.getElementById('boot-bot').innerHTML = Robot.generate(ctx.ws?.seed || Robot.randomSeed(), { legs: true }).svg; } catch {}
    bootStep('Chargement des paramètres');
    await Settings.load();
    Navigation.topBar(Settings.data.topRobotBar);
    refreshShortcutHelp();
    I18n.setLang(Settings.data.language);
    Themes.apply(Settings.data.theme);
    applyRobotSettings();
    renderWorkspace();
    bootStep('Recherche des consoles');
    shells = await api.listShells();
    Settings.setShells(shells);
    StatusBar.mount();
    bootStep("Lecture de l'état enregistré");
    const state = await api.loadState();
    let screensReady = false;

    if (state?.spaces?.length) {
      const nTabs = state.spaces.reduce((n, s) => n + (s.tabs?.length || 0), 0);
      bootStep(`Restauration de ${state.spaces.length} espace${state.spaces.length > 1 ? 's' : ''} · ${nTabs} onglet${nTabs > 1 ? 's' : ''}`);
      await nextPaint();
      restoring = true;
      for (const ss of state.spaces) {
        if (state.version === 3 && !screensReady) {
          screens = (state.screens?.length ? state.screens : [{ name: 'Écran 1' }]).map((sc, i) => ({ id: `sc${++screenSeq}`, name: sc.name || `Écran ${i + 1}`, color: sc.color || null, folded: !!sc.folded, tree: null, maximizedId: null }));
          activeScreenId = (screens[state.activeScreen] || screens[0]).id;
          screensReady = true;
        }
        const s = createSpace({ seed: ss.seed, name: ss.name, parked: ss.parked || ss.asleep, traits: ss.traits, icon: ss.icon, sound: ss.sound, voice: ss.voice, mic: ss.mic, voiceName: ss.voiceName, remote: ss.remote, rid: ss.rid, asleep: ss.asleep, screenId: (screens[ss.screen || 0] || screens[0]).id });
        for (const t of ss.tabs || []) {
          const { title, ...spec } = t;
          try { openTab(s, { kind: 'terminal', ...spec }, { title, defer: true }); } catch (err) { console.error('[boot] onglet non restauré', t.kind, err); }
        }
        const selected = (ss.tabs || [])[ss.activeTab];
        const selectedIndex = (ss.tabs || []).slice(0, ss.activeTab).filter((tab) => tab.kind !== 'subscriptions').length;
        const at = (selected?.kind !== 'subscriptions' && s.tabs[selectedIndex]) || s.tabs[0];
        if (at) activateTab(at, false);
      }
      if (state.version === 3) {
        state.screens?.forEach((sc, i) => {
          if (!screens[i]) return;
          screens[i].tree = Layout.deserialize(sc.layout, (k) => spaces[k]?.id);
          screens[i].maximizedId = sc.maximized != null ? spaces[sc.maximized]?.id || null : null;
        });
        Layout.set(curScreen().tree);
      } else if (state.version === 2 && state.layout) Layout.fromJSON(state.layout, (i) => spaces[i]?.id);
      else {
        const ids = visibleSpaces().map((s) => s.id);
        const grid = Layout.presets(ids).find((p) => p.id === (state.layout === 'rows' ? 'rows' : state.layout === 'cols' ? 'cols' : 'grid')) || Layout.presets(ids)[0];
        if (grid) Layout.set(grid.tree);
      }
      if (state.version === 3) maximized = curScreen().maximizedId ? byId(curScreen().maximizedId) : null;
      else if (state.maximized != null && spaces[state.maximized] && !spaces[state.maximized].parked) maximized = spaces[state.maximized];
      restoring = false;
      publishSpeech();
      renderLayout();
      renderCrew();
      // Arrête les terminaux orphelins de cette fenêtre (onglets qui n'existent plus)
      api.gcPty(CAI.scope, spaces.flatMap((s) => s.tabs.map((t) => t.ptyId).filter(Boolean)));
      const want = spaces[state.active];
      setActiveSpace(want && !want.parked ? want : nearestVisible(spaces.length - 1), true);
      // Espaces renvoyés par une fenêtre secondaire fermée pendant que celle-ci était fermée
      for (const p of state.pendingSpaces || []) receiveSpaces(p);
      for (const sp of visibleSpaces()) if ((!maximized || maximized === sp) && sp.activeTab) mountTab(sp.activeTab);
      await nextPaint();
      hideBoot();
      mountRemainingTabs();
    } else {
      const s = createSpace();
      placeSpace(s);
      openTab(s);
      if (ctx.ws) { openTab(s, { kind: 'explorer', root: ctx.ws.root }); activateTab(s.tabs[0], false); }
      setActiveSpace(s, true);
      setTimeout(() => say(s, ctx.ws ? `Bienvenue dans ${ctx.ws.name} !` : `Bonjour, je suis ${s.bot.name} !`), 300);
      save();
    }
  })().catch((err) => {
    console.error('[boot]', err);
    // Filet : affiche ce qui a pu être restauré plutôt qu'une fenêtre vide
    restoring = false;
    try { renderLayout(); renderCrew(); if (!activeSpace) setActiveSpace(nearestVisible(spaces.length - 1), true); } catch (e) { console.error('[boot] rendu', e); }
  }).finally(() => requestAnimationFrame(hideBoot));
})();
