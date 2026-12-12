// RobotConsole — paramètres (stockés dans settings.json) et panneau de réglages
(function () {
  const DEFAULTS = {
    settingsVersion: 3,
    theme: 'minuit',
    ...IconThemes.defaults,
    ...SidebarThemes.defaults,
    ...UiDensity.defaults,
    fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace',
    fontSize: 13,
    lineHeight: 1.15,
    defaultShell: '',
    cursorStyle: 'bar',
    cursorBlink: true,
    scrollback: 8000,
    rightClick: 'menu',
    confirmMultilinePaste: true,
    promptSpellcheck: true,
    promptFolded: false,
    robotAnimations: true,
    robotBubbles: true,
    robotVoice: false,
    voiceMode: 'toggle', // toggle | hold | auto
    voiceSayEnter: true,
    voiceModel: 'base',
    voiceLanguage: 'fr',
    showHidden: false,
    previewMaxKB: 1024,
    explorerChangesFirst: false,
    explorerFavorites: [],
    editorMinimap: true,
    editorWordWrap: false,
    editorTabSize: 2,
    editorInsertSpaces: true,
    editorLineNumbers: 'on',
    editorWhitespace: 'selection',
    editorIndentGuides: true,
    editorStickyScroll: true,
    editorRuler: 0,
    editorLineHighlight: true,
    editorZoom: 0,
    editorTrimOnSave: false,
    editorFinalNewline: false,
    templates: [],
    tabModels: [],
    zoneModels: [],
    screenModels: [],
    hiddenPresetIds: [],
    gpuRendering: true,
    showSplash: true,
    language: 'auto',
    robotVolume: 70,
    toolAnim: 'tap', // animation de l'icône « Travaille sur » pendant l'activité de la zone
    robotBodyInZone: true, // corps du robot qui dépasse de l'en-tête sur l'onglet courant
    crewStyle: 'classic', // style de la barre des robots : classic, compact, dock, labels, flat
    shortcuts: {},
  };

  const FONTS = [
    ['"Cascadia Mono", "Cascadia Code", Consolas, monospace', 'Cascadia Mono'],
    ['"Cascadia Code", Consolas, monospace', 'Cascadia Code (ligatures)'],
    ['Consolas, monospace', 'Consolas'],
    ['"Lucida Console", monospace', 'Lucida Console'],
    ['"Courier New", monospace', 'Courier New'],
  ];

  let data = { ...DEFAULTS };
  const listeners = [];
  let shells = [];
  let saveTimer = null;

  async function load() {
    const saved = await window.api.loadSettings();
    data = { ...DEFAULTS, ...(saved || {}) };
    // Version 2 : le clic droit du terminal ouvre désormais un menu
    if (saved && (saved.settingsVersion || 1) < 2) {
      if (saved.rightClick === 'smart') data.rightClick = 'menu';
      data.settingsVersion = 2;
    }
    // Version 3 : les « modèles d'espace » deviennent des « modèles d'onglet »
    if ((data.settingsVersion || 1) < 3) {
      if (!saved?.tabModels?.length && data.templates?.length) data.tabModels = window.TabModels ? TabModels.fromLegacy(data.templates) : [];
      data.settingsVersion = 3;
      window.api.saveSettings(data);
    }
    Object.assign(data, IconThemes.normalize(data));
    Object.assign(data, SidebarThemes.normalize(data));
    IconThemes.apply(data);
    SidebarThemes.apply(data);
    Object.assign(data, UiDensity.normalize(data));
    UiDensity.apply(data);
    return data;
  }

  function set(patch) {
    if (Object.keys(patch).some((key) => key in IconThemes.defaults)) patch = { ...patch, ...IconThemes.normalize({ ...data, ...patch }) };
    if (Object.keys(patch).some((key) => key in SidebarThemes.defaults)) patch = { ...patch, ...SidebarThemes.normalize({ ...data, ...patch }) };
    if (Object.keys(patch).some((key) => key in UiDensity.defaults)) patch = { ...patch, ...UiDensity.normalize({ ...data, ...patch }) };
    const changed = Object.keys(patch).filter((k) => data[k] !== patch[k]);
    if (!changed.length) return;
    Object.assign(data, patch);
    if (changed.some((key) => key in IconThemes.defaults)) IconThemes.apply(data);
    if (changed.some((key) => key in SidebarThemes.defaults)) SidebarThemes.apply(data);
    if (changed.some((key) => key in UiDensity.defaults)) UiDensity.apply(data);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => window.api.saveSettings(data), 250);
    for (const cb of listeners) cb(changed, data);
  }

  // ---------- Panneau ----------
  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };

  let overlay = null;
  let selectedTab = 'appearance';
  let selectPanel = null;
  let previousFocus = null;
  let refreshShortcuts = null;

  function shortcutsSection() {
    const sec = section('Raccourcis clavier');
    sec.id = 'set-shortcuts';
    sec.appendChild(el('p', 'set-help', 'Cliquez sur un raccourci puis appuyez sur la combinaison souhaitée. Échap annule. Fn dépend du clavier et ne peut pas être capturée seule.'));
    sec.appendChild(el('p', 'set-help', 'La navigation entre zones reste sur l’écran courant. Les workspaces récents sont parcourus par nom ; leur fenêtre est activée ou ouverte sans fermer les sessions.'));
    const list = el('div', 'shortcut-list');
    const status = el('p', 'set-help shortcut-status');
    status.setAttribute('role', 'status');
    const render = () => {
      list.replaceChildren();
      for (const action of Shortcuts.actions) {
        const r = el('div', 'set-row shortcut-row');
        const label = el('span', 'set-label');
        label.textContent = action.label;
        const controls = el('div', 'shortcut-controls');
        const edit = el('button', 'tb-btn shortcut-edit');
        edit.dataset.action = action.id;
        const display = () => { edit.textContent = Shortcuts.bindings(action, data.shortcuts).map((b) => Shortcuts.format(b, Platform.isMac)).join(' / ') || I18n.t('Désactivé'); };
        display();
        edit.setAttribute('aria-label', I18n.t('Modifier : {0}', I18n.t(action.label)));
        edit.addEventListener('click', () => {
          edit.dataset.recording = 'true';
          edit.textContent = I18n.t('Appuyez sur les touches…');
          status.textContent = '';
          edit.focus();
        });
        edit.addEventListener('blur', () => { delete edit.dataset.recording; display(); });
        edit.addEventListener('keydown', (e) => {
          if (!edit.dataset.recording) return;
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') { delete edit.dataset.recording; display(); return; }
          if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
          const binding = Shortcuts.fromEvent(e);
          if (!binding) { status.textContent = I18n.t('Combinaison non prise en charge. Utilisez Ctrl, Alt, Maj ou une touche de fonction (hors F12).'); return; }
          const clash = Shortcuts.conflict(action.id, [binding], data.shortcuts, Platform.isMac);
          if (clash) { status.textContent = I18n.t('Déjà utilisé par : {0}', I18n.t(clash.label)); return; }
          set({ shortcuts: { ...data.shortcuts, [action.id]: [binding] } });
          delete edit.dataset.recording;
          display();
          status.textContent = I18n.t('Raccourci enregistré');
        });
        const disable = el('button', 'tb-btn', 'Désactiver');
        disable.addEventListener('click', () => { set({ shortcuts: { ...data.shortcuts, [action.id]: [] } }); display(); });
        const reset = el('button', 'tb-btn', 'Par défaut');
        reset.addEventListener('click', () => {
          const next = { ...data.shortcuts };
          delete next[action.id];
          const clash = Shortcuts.conflict(action.id, action.defaults, next, Platform.isMac);
          if (clash) { status.textContent = I18n.t('Déjà utilisé par : {0}', I18n.t(clash.label)); return; }
          set({ shortcuts: next }); display();
        });
        controls.append(edit, disable, reset);
        r.append(label, controls); list.appendChild(r);
      }
    };
    const resetAll = el('button', 'tb-btn', 'Réinitialiser les raccourcis');
    resetAll.addEventListener('click', () => { set({ shortcuts: {} }); status.textContent = ''; render(); });
    sec.append(resetAll, list, status);
    sec.appendChild(el('p', 'set-help', 'Les raccourcis locaux du terminal et de l’éditeur (copier, coller, enregistrer, rechercher…) restent gérés par leurs outils.'));
    refreshShortcuts = () => { status.textContent = ''; render(); };
    render();
    return sec;
  }

  function row(label, control, hint) {
    const r = el('label', 'set-row');
    const l = el('div', 'set-label');
    l.textContent = label;
    if (hint) l.appendChild(el('small', '', hint));
    r.append(l, control);
    return r;
  }

  function select(key, options, parse = (v) => v) {
    const s = el('select', 'set-input');
    for (const [v, label] of options) {
      const o = el('option');
      o.value = v; o.textContent = label;
      s.appendChild(o);
    }
    s.value = String(data[key]);
    s.addEventListener('change', () => set({ [key]: parse(s.value) }));
    return s;
  }

  function toggle(key) {
    const wrap = el('span', 'switch');
    const c = el('input');
    c.type = 'checkbox';
    c.checked = !!data[key];
    c.addEventListener('change', () => set({ [key]: c.checked }));
    wrap.append(c, el('span', 'knob'));
    return wrap;
  }

  function range(key, min, max, step, fmt = (v) => v) {
    const w = el('div', 'set-range');
    const r = el('input');
    r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = data[key];
    const out = el('span', 'set-range-val');
    out.textContent = fmt(data[key]);
    r.addEventListener('input', () => { out.textContent = fmt(+r.value); set({ [key]: +r.value }); });
    w.append(r, out);
    return w;
  }

  function themeCards() {
    const grid = el('div', 'theme-grid');
    for (const t of Themes.list) {
      const card = el('button', 'theme-card' + (t.id === data.theme ? ' active' : ''));
      const sw = [t.term.red, t.term.green, t.term.yellow, t.term.blue, t.term.magenta, t.term.cyan]
        .map((c) => `<i style="background:${c}"></i>`).join('');
      card.innerHTML = `
        <div class="theme-prev" style="background:${t.ui.bg};border-color:${t.ui.border}">
          <div class="tp-bar" style="background:${t.ui.panel2};border-color:${t.ui.border}"><span style="background:${t.ui.accent}"></span></div>
          <div class="tp-body" style="background:${t.ui.panel};color:${t.term.foreground}">
            <code><b style="color:${t.term.green}">PS</b> ~&gt; <span style="color:${t.syn.fn}">git</span> status</code>
            <div class="tp-sw">${sw}</div>
          </div>
        </div>
        <div class="theme-name">${t.name}</div>`;
      card.addEventListener('click', () => {
        set({ theme: t.id });
        grid.querySelectorAll('.theme-card').forEach((c) => c.classList.toggle('active', c === card));
      });
      grid.appendChild(card);
    }
    return grid;
  }

  function iconsSection() {
    const sec = section('Icônes des onglets et des actions');
    sec.id = 'set-icons';
    sec.appendChild(el('p', 'set-help', '20 styles pour les boutons des onglets, des zones et de la sidebar. Les changements sont appliqués et enregistrés automatiquement.'));
    const grid = el('div', 'icon-theme-grid');
    for (const theme of IconThemes.list) {
      const card = el('button', 'icon-theme-card');
      card.type = 'button'; card.dataset.iconTheme = theme.id;
      card.setAttribute('aria-pressed', String(data.iconTheme === theme.id));
      IconThemes.paint(card, theme.id);
      card.innerHTML = `<span class="icon-theme-samples">${['rename', 'model', 'folder', 'close'].map(UI.robotActionIcon).join('')}</span><span>${UI.esc(theme.name)}</span>`;
      card.addEventListener('click', () => {
        set({ iconTheme: theme.id });
        grid.querySelectorAll('.icon-theme-card').forEach((button) => button.setAttribute('aria-pressed', String(button === card)));
      });
      grid.append(card);
    }
    const preview = el('div', 'icon-live-preview');
    preview.setAttribute('aria-label', I18n.t('Aperçu des icônes et des effets'));
    for (const [action, label] of [['rename', 'Renommer…'], ['model', 'Modèles'], ['sleep', 'Ranger l’espace'], ['mic', 'Parler au robot'], ['close', 'Fermer']]) {
      const button = el('button', 'icon-live-button', UI.robotActionIcon(action));
      button.type = 'button'; button.title = I18n.t(label); button.setAttribute('aria-label', I18n.t(label));
      preview.append(button);
    }
    const controls = [
      ['Icônes d’action', 'iconSize', range('iconSize', 8, 42, 1, (value) => `${value} px`)],
      ['Icônes des onglets (barres)', 'tabIconSize', range('tabIconSize', 8, 42, 1, (value) => `${value} px`)],
      ['Icônes des onglets (sidebar)', 'sidebarTabIconSize', range('sidebarTabIconSize', 8, 42, 1, (value) => `${value} px`)],
      ['Effet au survol', 'iconHover', select('iconHover', IconThemes.hover)],
      ['Effet au clic', 'iconClick', select('iconClick', IconThemes.click)],
      ['Intensité des effets', 'iconIntensity', range('iconIntensity', 0, 100, 5, (value) => `${value} %`)],
    ];
    sec.append(grid, el('h4', '', 'Aperçu interactif'), preview, el('p', 'set-help', 'Survolez et cliquez sur ces boutons pour essayer les effets.'));
    for (const [label, key, control] of controls) {
      (control.matches('select') ? control : control.querySelector('input')).dataset.setting = key;
      sec.append(row(label, control));
    }
    return sec;
  }

  function densitySection() {
    const sec = section('Densité et apparence des boutons');
    sec.id = 'set-density';
    sec.appendChild(el('p', 'set-help', 'Rendez l’interface plus compacte et réglez finement les boutons : bordure, arrondi, marges, taille. Tout s’applique immédiatement.'));
    const grid = el('div', 'density-presets');
    const cards = [];
    for (const preset of UiDensity.presets) {
      const card = el('button', 'density-card');
      card.type = 'button'; card.dataset.preset = preset.id;
      const v = preset.values;
      card.innerHTML = `<span class="dc-demo" style="--dc-gap:${Math.max(1, v.uiGap / 2)}px;--dc-h:${Math.round(8 + v.btnPadY * 1.6)}px;--dc-r:${Math.round(v.btnRadius / 2)}px"><i></i><i></i><i></i></span><b></b><small></small>`;
      card.querySelector('b').textContent = I18n.t(preset.name);
      card.querySelector('small').textContent = I18n.t(preset.hint);
      card.addEventListener('click', () => { set({ ...preset.values }); syncControls(); });
      cards.push(card); grid.appendChild(card);
    }
    const controls = [];
    const add = (label, key, hint, fmt = (v) => `${v} px`) => {
      const [min, max, step] = UiDensity.ranges[key];
      const control = range(key, min, max, step, fmt);
      controls.push([key, control]);
      return row(label, control, hint);
    };
    const style = select('btnStyle', UiDensity.styles);
    const live = el('div', 'density-live');
    live.setAttribute('aria-label', I18n.t('Aperçu des boutons'));
    for (const [text, cls] of [['Bouton', 'tb-btn'], ['Principal', 'tb-btn primary'], ['Option', 'tb-btn']]) live.appendChild(el('button', cls, text));
    for (const glyph of ['✎', '🎙', '⤢', '✕']) live.appendChild(el('button', 'icon-btn', glyph));
    live.appendChild(Object.assign(el('input', 'set-input'), { placeholder: I18n.t('Champ de saisie'), style: 'min-width:120px;width:140px' }));
    function syncControls() {
      cards.forEach((card) => card.setAttribute('aria-pressed', String(data.densityPreset === card.dataset.preset)));
      for (const [key, control] of controls) {
        const input = control.querySelector('input');
        input.value = data[key];
        input.dispatchEvent(new Event('input'));
      }
      style.value = data.btnStyle;
    }
    sec.append(grid, live,
      row('Style des boutons', style, 'Plein, contour, doux, plat ou relief'),
      add('Marge horizontale', 'btnPadX'), add('Marge verticale', 'btnPadY'),
      add('Épaisseur de la bordure', 'btnBorder'), add('Arrondi des angles', 'btnRadius'),
      add('Taille du texte des boutons', 'btnFont'), add('Espacement entre éléments', 'uiGap'),
      add('Taille des boutons d’action', 'actionBox'), add('Taille des petits boutons', 'iconBox'),
      add('Hauteur des onglets', 'tabH'), add('Hauteur de l’en-tête de zone', 'headH'),
      add('Marge intérieure des panneaux', 'pad', 'Barre latérale, cartes et blocs'), add('Hauteur de la barre du haut', 'barH'));
    const custom = el('p', 'set-help');
    sec.appendChild(custom);
    const refresh = () => { custom.textContent = data.densityPreset === 'custom' ? I18n.t('Réglages personnalisés.') : ''; cards.forEach((card) => card.setAttribute('aria-pressed', String(data.densityPreset === card.dataset.preset))); };
    listeners.push((changed) => { if (sec.isConnected && changed.includes('densityPreset')) refresh(); });
    refresh();
    return sec;
  }

  function sidebarSection() {
    const sec = section('Disposition des robots et des onglets');
    sec.id = 'set-sidebar';
    sec.append(row('Afficher la barre des robots en haut', toggle('topRobotBar')), el('p', 'set-help', '20 dispositions complètes : robots et onglets à gauche, fenêtres de travail à droite. Le choix réorganise les zones existantes de chaque écran et conserve leurs sessions.'));
    const grid = el('div', 'sidebar-theme-grid');
    for (const theme of SidebarThemes.list) {
      const card = el('button', 'sidebar-theme-card');
      card.type = 'button'; card.dataset.sidebarTheme = theme.id;
      card.setAttribute('aria-pressed', String(data.sidebarTheme === theme.id));
      card.innerHTML = `${SidebarThemes.preview(theme.id)}<strong>${UI.esc(theme.name)}</strong><small>${UI.esc(theme.hint)}</small>`;
      card.addEventListener('click', () => {
        const same = data.sidebarTheme === theme.id;
        set({ sidebarTheme: theme.id });
        if (same) window.CAI?.applyWorkspaceLayout();
        grid.querySelectorAll('.sidebar-theme-card').forEach((button) => button.setAttribute('aria-pressed', String(button === card)));
      });
      grid.append(card);
    }
    const show = el('button', 'tb-btn', 'Voir la disposition dans le workspace');
    show.addEventListener('click', closePanel);
    sec.append(show, grid);
    return sec;
  }

  // Style de la barre des robots : cartes avec une petite maquette de chaque style
  const CREW_STYLES = [
    ['classic', 'Classique', 'Robots et icônes des onglets dans des cadres'],
    ['compact', 'Compacte', 'Barre fine, petits robots : plus de place pour les zones'],
    ['dock', 'Dock', 'Grands robots seuls, nombre d\'onglets en badge'],
    ['labels', 'Étiquettes', 'Robot, nom de l\'espace et onglets en dessous'],
    ['flat', 'Épurée', 'Sans cadres, le robot actif est souligné'],
  ];
  function crewStyleCards() {
    const grid = el('div', 'crew-style-grid');
    const bot = (c) => `<i class="cs-bot" style="--c:${c}"></i>`;
    const tabs = (n) => '<i class="cs-tab"></i>'.repeat(n);
    for (const [id, name, hint] of CREW_STYLES) {
      const card = el('button', 'crew-style-card' + ((data.crewStyle || 'classic') === id ? ' active' : ''));
      card.title = hint;
      card.innerHTML = `<div class="cs-prev cs-${id}">
          <span class="cs-item on">${bot('#58a6ff')}<b class="cs-name">Boka</b><span class="cs-tabs">${tabs(3)}</span><em class="cs-count">3</em></span>
          <span class="cs-item">${bot('#e5539b')}<b class="cs-name">Zaproo</b><span class="cs-tabs">${tabs(2)}</span><em class="cs-count">2</em></span>
        </div>
        <div class="theme-name">${name}</div><small class="cs-hint">${hint}</small>`;
      card.addEventListener('click', () => {
        set({ crewStyle: id });
        grid.querySelectorAll('.crew-style-card').forEach((c) => c.classList.toggle('active', c === card));
      });
      grid.appendChild(card);
    }
    return grid;
  }

  // Animation de l'icône « Travaille sur » : une carte par animation, avec un aperçu qui joue en boucle
  const TOOL_ANIMS = [['tap', 'Coups de marteau'], ['bounce', 'Rebond'], ['shake', 'Vibration'], ['pulse', 'Pulsation'], ['swing', 'Balancier'], ['none', 'Aucune']];
  function toolAnimBlock() {
    const wrap = el('div', 'set-row set-row-block');
    const lab = el('div', 'set-label');
    lab.textContent = "Animation de l'icône « Travaille sur »";
    lab.appendChild(el('small', '', "Seulement quand la zone a de l'activité ; immobile au repos"));
    const grid = el('div', 'tool-anim-grid');
    let svg = '';
    try { svg = window.Robot ? Robot.generate(2024, { traits: { tool: 'lu:square-terminal', accessory: 'none' } }).svg : ''; } catch {}
    for (const [id, name] of TOOL_ANIMS) {
      const card = el('button', 'tool-anim-card tool-anim-demo' + ((data.toolAnim || 'tap') === id ? ' active' : ''));
      card.dataset.toolAnim = id;
      card.innerHTML = `<div class="robot">${svg}</div><div class="theme-name">${name}</div>`;
      card.addEventListener('click', () => {
        set({ toolAnim: id });
        grid.querySelectorAll('.tool-anim-card').forEach((c) => c.classList.toggle('active', c === card));
      });
      grid.appendChild(card);
    }
    wrap.append(lab, grid);
    return wrap;
  }

  // Dossiers favoris de l'explorateur (menu « ＋ Espace › Explorateur favori »)
  function favoritesSection() {
    const sec = el('section', 'set-section');
    sec.id = 'set-favorites';
    sec.appendChild(el('h3', '', 'Dossiers favoris de l\'explorateur'));
    sec.appendChild(el('p', 'set-help', 'Accessibles depuis « ＋ Espace » ou le menu ▼ d\'un espace → <b>Explorateur favori</b>. Un workspace peut aussi déclarer ses favoris dans <code>.robot/workspace.json</code>.'));
    const list = el('div', 'fav-list');
    sec.appendChild(list);
    const render = () => {
      list.innerHTML = '';
      const favs = data.explorerFavorites || [];
      favs.forEach((f, i) => {
        const r = el('div', 'fav-row');
        const name = el('input', 'set-input');
        name.value = f.name || '';
        name.placeholder = 'Nom';
        const p = el('input', 'set-input');
        p.value = f.path || '';
        p.placeholder = Platform.isWindows ? 'C:\\chemin\\du\\dossier' : '/chemin/du/dossier';
        const pick = el('button', 'icon-btn', '📂');
        const rm = el('button', 'icon-btn danger', '✕');
        const commit = () => { const next = favs.map((x, j) => (j === i ? { name: name.value, path: p.value } : x)); set({ explorerFavorites: next }); };
        name.addEventListener('input', commit);
        p.addEventListener('input', commit);
        pick.addEventListener('click', async () => { const v = await window.api.pickFolder(p.value || undefined); if (v) { p.value = v; if (!name.value) name.value = v.split(/[\\/]/).pop(); commit(); } });
        rm.addEventListener('click', () => { set({ explorerFavorites: favs.filter((_, j) => j !== i) }); render(); });
        r.append(name, p, pick, rm);
        list.appendChild(r);
      });
      const add = el('button', 'tb-btn', '＋ Ajouter un dossier');
      add.addEventListener('click', async () => {
        const v = await window.api.pickFolder();
        if (!v) return;
        set({ explorerFavorites: [...(data.explorerFavorites || []), { name: v.split(/[\\/]/).pop(), path: v }] });
        render();
      });
      list.appendChild(add);
    };
    render();
    return sec;
  }

  // Accès à distance : serveur local pour piloter les robots « ouverts » depuis un téléphone / une tablette
  function remoteSection() {
    const sec = el('section', 'set-section');
    sec.id = 'set-remote';
    sec.appendChild(el('h3', '', 'Accès à distance (téléphone, tablette)'));
    sec.appendChild(el('p', 'set-help', 'Ouvre une page web pour voir les onglets des robots <b>ouverts</b> (clic sur un robot → 📡 Partage) depuis un autre appareil. À utiliser sur le <b>réseau local</b> ou via un VPN (Tailscale, ZeroTier) : n\'exposez pas ce port sur Internet. Le lien contient un jeton secret : ne le partagez pas.'));
    const body = el('div', 'remote-set');
    sec.appendChild(body);
    const render = (info) => {
      body.innerHTML = '';
      const sw = el('span', 'switch');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = !!info.enabled;
      sw.append(c, el('span', 'knob'));
      c.addEventListener('change', async () => render(await window.api.remoteSet({ enabled: c.checked })));
      body.appendChild(row('Activer le serveur', sw, info.running ? `En écoute sur le port ${info.port} · ${info.clients} appareil(s) connecté(s)` : info.error || 'Arrêté'));
      const port = el('input', 'set-input small');
      port.type = 'number'; port.min = 1024; port.max = 65535; port.value = info.port || 7777;
      port.addEventListener('change', async () => render(await window.api.remoteSet({ port: +port.value })));
      body.appendChild(row('Port', port));
      if (!info.running) return;
      if (!info.urls.length) { body.appendChild(el('p', 'set-help', 'Aucune adresse réseau détectée.')); return; }
      const box = el('div', 'remote-box');
      const qr = el('div', 'remote-qr');
      const list = el('div', 'remote-urls');
      const show = (u) => {
        qr.innerHTML = info.qrs?.[u.address] || '';
        list.querySelectorAll('.remote-url').forEach((x) => x.classList.toggle('active', x.dataset.ip === u.address));
      };
      for (const u of info.urls) {
        const r = el('div', 'remote-url');
        r.dataset.ip = u.address;
        const label = el('button', 'remote-ip');
        label.innerHTML = `<b></b><small></small>`;
        label.querySelector('b').textContent = `${u.address}:${info.port}`;
        label.querySelector('small').textContent = /^100\./.test(u.address) ? `${u.name} · VPN (Tailscale ?)` : u.name;
        label.addEventListener('click', () => show(u));
        const copy = el('button', 'icon-btn', '⧉');
        copy.title = 'Copier le lien (avec le jeton)';
        copy.addEventListener('click', () => { window.api.writeClipboard(u.url); UI.toast('Lien copié'); });
        r.append(label, copy);
        list.appendChild(r);
      }
      const regen = el('button', 'tb-btn', '↻ Régénérer le jeton');
      regen.title = 'Les appareils connectés devront rescanner le QR code';
      regen.addEventListener('click', async () => render({ ...(await window.api.remoteRegen()), enabled: true }));
      list.appendChild(regen);
      box.append(qr, list);
      body.appendChild(box);
      body.appendChild(el('p', 'set-help', 'Scannez le QR code avec le téléphone (même Wi-Fi ou même VPN). Si la page ne s\'ouvre pas, autorisez RobotConsole dans le pare-feu Windows (réseaux privés).'));
      show(info.urls[0]);
    };
    window.api.remoteInfo().then(render).catch(() => {});
    return sec;
  }

  // Relais auto-hébergé : accès depuis n'importe quel réseau, avec un compte, chiffré de bout en bout
  function relaySection() {
    const sec = el('section', 'set-section');
    sec.id = 'set-relay';
    sec.appendChild(el('h3', '', 'Relais (accès depuis internet)'));
    sec.appendChild(el('p', 'set-help', 'Un relais <b>robotconsole-relay</b> hébergé sur un serveur (VPS) permet d\'atteindre vos robots ouverts depuis n\'importe quel réseau, sans VPN ni port à ouvrir. Le PC et les téléphones se connectent avec le même compte ; tout est chiffré de bout en bout et chaque nouveau téléphone doit être approuvé ici.'));
    const body = el('div', 'remote-set');
    sec.appendChild(body);
    const fmt = (t) => (t ? new Date(t).toLocaleString() : '—');
    const render = (st, busy) => {
      body.innerHTML = '';
      if (!st.linked) {
        const url = el('input', 'set-input');
        url.placeholder = 'https://relay.mondomaine.fr';
        url.value = st.url || '';
        url.addEventListener('keydown', (e) => e.stopPropagation());
        const go = el('button', 'tb-btn primary', busy ? 'En attente du navigateur…' : 'Se connecter…');
        go.disabled = !!busy;
        go.addEventListener('click', async () => {
          if (!url.value.trim()) return url.focus();
          render({ ...st, url: url.value }, true);
          const r = await window.api.relayLogin(url.value);
          if (r.error) UI.toast(r.error, { kind: 'error', ms: 6000 });
          render(r);
        });
        const r = el('div', 'relay-login');
        r.append(url, go);
        body.appendChild(row('Adresse du relais', r, 'Le navigateur s\'ouvre pour vous connecter à votre compte et autoriser ce PC'));
        if (st.error) { const e = el('p', 'set-help relay-err'); e.textContent = st.error; body.appendChild(e); }
        return;
      }
      const sw = el('span', 'switch');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = st.enabled;
      sw.append(c, el('span', 'knob'));
      c.addEventListener('change', async () => render(await window.api.relayEnable(c.checked)));
      const state = st.connected ? `Connecté à ${st.url}` : st.enabled ? (st.error || 'Connexion…') : 'Désactivé';
      body.appendChild(row('Utiliser le relais', sw, state));
      const who = el('div', 'relay-who');
      who.innerHTML = '<span></span>';
      who.firstChild.textContent = `${st.user?.email || ''} · ce PC : ${st.deviceName || ''}`;
      const out = el('button', 'tb-btn', 'Se déconnecter');
      out.title = 'Délie ce PC du compte (les téléphones ne le verront plus)';
      out.addEventListener('click', async () => { if (await UI.confirm('Se déconnecter du relais ?', 'Ce PC sera délié de votre compte. Il faudra se reconnecter pour l\'utiliser à nouveau.', { ok: 'Se déconnecter', danger: true })) render(await window.api.relayLogout()); });
      who.appendChild(out);
      body.appendChild(row('Compte', who));
      const list = el('div', 'relay-phones');
      if (!st.phones.length) list.appendChild(el('p', 'set-help', 'Aucun téléphone appairé. Ouvrez l\'adresse du relais sur le téléphone, connectez-vous et choisissez ce PC : une demande d\'approbation apparaîtra ici.'));
      for (const p of st.phones) {
        const r = el('div', 'relay-phone');
        const n = el('span', '');
        n.textContent = `${p.online ? '🟢 ' : ''}${p.name}`;
        const d = el('small', '');
        d.textContent = `appairé le ${fmt(p.added)} · vu ${fmt(p.seen)}`;
        const rm = el('button', 'icon-btn danger', '✕');
        rm.title = 'Oublier cet appareil (il devra être approuvé à nouveau)';
        rm.addEventListener('click', async () => render(await window.api.relayForgetPhone(p.id)));
        r.append(n, d, rm);
        list.appendChild(r);
      }
      body.appendChild(el('div', 'set-label', 'Téléphones et tablettes appairés'));
      body.appendChild(list);
    };
    const refresh = () => window.api.relayStatus().then((s) => { if (sec.isConnected || !sec.parentNode) render(s); }).catch(() => {});
    refresh();
    window.api.onRemoteChanged(() => { if (sec.isConnected && !sec.querySelector('.relay-login button[disabled]')) refresh(); });
    return sec;
  }

  function robotSkillSection() {
    const sec = section('Skills RobotConsole');
    sec.id = 'set-robot-skill';
    sec.appendChild(el('p', 'set-help', 'Installe les skills RobotConsole pour Claude Code, Codex et Copilot : messages, fichiers, navigateur, onglets, services, tests, préparation du workspace et diagnostic.'));
    sec.appendChild(el('p', 'set-help', 'robot-say · robot-open · robot-rename-tab · robot-services · robot-tests · robot-open-url · robot-run-tests · robot-service-logs · robot-workspace-setup · robot-task-layout · robot-diagnose'));
    const actions = el('div', 'skill-actions');
    const user = el('button', 'tb-btn primary', 'Installer pour tous mes projets');
    const workspace = el('button', 'tb-btn', 'Installer dans ce workspace');
    const folder = el('button', 'tb-btn', 'Choisir un dossier…');
    const status = el('p', 'set-help');
    actions.append(user, workspace, folder);
    sec.append(actions, status);
    const buttons = [user, workspace, folder];
    let hasWorkspace = false;
    let busy = false;
    const enable = () => {
      buttons.forEach((button) => { button.disabled = busy; });
      workspace.disabled = busy || !hasWorkspace;
    };
    const refresh = async () => {
      const state = await window.api.skillStatus();
      hasWorkspace = !!state.workspace;
      const label = (files) => files.some((file) => file.state === 'conflict') ? I18n.t('Copie différente — confirmation avant remplacement') :
        files.every((file) => file.state === 'installed') ? I18n.t('Installé et à jour') : I18n.t('Installation incomplète ou absente');
      status.textContent = I18n.t('Utilisateur : {0} · Workspace : {1}', label(state.user), state.workspace ? label(state.workspace) : I18n.t('Aucun workspace ouvert'));
      enable();
    };
    const install = async (scope) => {
      if (busy) return;
      busy = true;
      enable();
      try {
        const options = { scope };
        if (scope === 'folder') {
          options.root = await window.api.pickFolder();
          if (!options.root) return;
        }
        let result = await window.api.installSkill(options);
        if (result.conflict) {
          const message = I18n.t('Les copies suivantes diffèrent des skills fournis. Les remplacer effacera leurs personnalisations :') +
            '<br><br>' + result.files.map((file) => `<code>${UI.esc(file)}</code>`).join('<br>');
          if (!await UI.confirm('Remplacer les skills existants ?', message, { ok: 'Remplacer', danger: true })) return;
          result = await window.api.installSkill({ ...options, force: true });
        }
        UI.toast(I18n.t('Skills installés pour Claude Code, Codex et Copilot. Redémarrez votre assistant.'), { ms: 6000 });
        await refresh();
      } catch (error) {
        UI.toast(I18n.t("Impossible d'installer les skills : {0}", error.message), { kind: 'error', ms: 6000 });
      } finally {
        busy = false;
        enable();
      }
    };
    user.addEventListener('click', () => install('user'));
    workspace.addEventListener('click', () => install('workspace'));
    folder.addEventListener('click', () => install('folder'));
    busy = true;
    enable();
    refresh().catch((error) => {
      status.textContent = I18n.t("Impossible de vérifier les skills : {0}", error.message);
    }).finally(() => { busy = false; enable(); });
    sec.appendChild(el('p', 'set-help', 'Les skills sont des instructions. Les commandes RobotConsole sont disponibles dans les nouveaux terminaux intégrés. Lire les logs et préparer une disposition ne démarre aucun service ni test.'));
    return sec;
  }

  function section(title, ...rows) {
    const s = el('section', 'set-section');
    s.appendChild(el('h3', '', title));
    rows.forEach((r) => s.appendChild(r));
    return s;
  }

  function promptAssistantForm(run) {
    const form = el('div', 'prompt-assistant-config');
    const fields = el('div', 'prompt-assistant-fields');
    const status = el('div', 'set-help prompt-assistant-config-status');
    status.setAttribute('role', 'status');
    const error = el('div', 'prompt-error');
    error.setAttribute('role', 'alert');
    let keyStorageAvailable = false;
    let busy = false;
    let loaded = false;
    const field = (name, text, tag = 'input') => {
      const input = el(tag, 'set-input');
      input.dataset.promptField = name;
      const label = el('label', 'prompt-assistant-field');
      const caption = el('span');
      caption.textContent = I18n.t(text);
      label.append(caption, input);
      fields.appendChild(label);
      return input;
    };
    const provider = field('provider', 'Fournisseur', 'select');
    for (const [value, text] of [['cli', 'Claude CLI (connexion existante)'], ['api', 'API Anthropic (clé API)']]) {
      const option = el('option');
      option.value = value;
      option.textContent = I18n.t(text);
      provider.appendChild(option);
    }
    const cliPath = field('cliPath', 'Chemin Claude CLI (vide = automatique)');
    const model = field('model', 'Modèle (obligatoire pour l’API)');
    const apiKey = field('apiKey', 'Clé API Anthropic');
    apiKey.type = 'password';
    apiKey.autocomplete = 'off';
    const removeKey = field('removeKey', 'Supprimer la clé enregistrée');
    removeKey.type = 'checkbox';
    removeKey.classList.remove('set-input');
    const instructions = field('instructions', 'Instructions de pré-rédaction', 'textarea');
    instructions.rows = 3;
    const save = el('button', 'tb-btn prompt-save-assistant');
    save.type = 'button';
    save.textContent = I18n.t('Enregistrer la configuration IA');
    function setBusy(value) {
      busy = value;
      for (const control of form.querySelectorAll('input, select, textarea, button')) control.disabled = busy || !loaded;
      apiKey.disabled = busy || !loaded || !keyStorageAvailable;
      form.setAttribute('aria-busy', String(busy || !loaded));
    }
    function show(config) {
      provider.value = config.provider;
      cliPath.value = config.cliPath;
      model.value = config.model;
      instructions.value = config.instructions;
      apiKey.value = '';
      removeKey.checked = false;
      keyStorageAvailable = config.encryptionAvailable;
      apiKey.placeholder = I18n.t(config.hasKey ? 'Clé enregistrée (chiffrée)' : 'Aucune clé enregistrée');
      status.textContent = I18n.t(config.encryptionAvailable
        ? 'La clé est chiffrée par le système et conservée hors du workspace.'
        : 'Stockage sécurisé indisponible : utilisez Claude CLI.');
      loaded = true;
      setBusy(busy);
    }
    async function perform(action) {
      if (busy) return;
      error.textContent = '';
      setBusy(true);
      try { await action(); }
      catch (failure) { error.textContent = I18n.t(failure.message); }
      finally { setBusy(false); }
    }
    save.addEventListener('click', () => {
      void (run || perform)(async () => {
        const config = await window.api.savePromptAssistantSettings({
          provider: provider.value, cliPath: cliPath.value, model: model.value,
          instructions: instructions.value, apiKey: apiKey.value, removeKey: removeKey.checked,
        });
        show(config);
        status.textContent = I18n.t('Configuration IA enregistrée');
      });
    });
    form.append(fields, status, error, save);
    setBusy(false);
    return { element: form, setBusy, load: async () => show(await window.api.promptAssistantSettings()) };
  }

  function promptAssistantSection() {
    const sec = section('IA des prompts');
    sec.id = 'set-prompt-ai';
    sec.appendChild(el('p', 'set-help', I18n.t('Configurez l’assistant du prompt injecteur. Ces réglages sont communs à tous les workspaces ; la clé reste dans le stockage sécurisé, hors de settings.json.')));
    const form = promptAssistantForm();
    sec.appendChild(form.element);
    let started = false;
    sec.load = () => {
      if (started) return;
      started = true;
      void form.load().catch((failure) => {
        sec.querySelector('.prompt-error').textContent = I18n.t(failure.message);
        started = false;
      });
    };
    return sec;
  }

  function build() {
    overlay = el('div', 'overlay settings-overlay');
    const card = el('div', 'settings-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', I18n.t('Paramètres'));
    const head = el('div', 'settings-head', '<h2>Paramètres</h2>');
    const reset = el('button', 'tb-btn', 'Réinitialiser');
    const close = el('button', 'icon-btn', '✕');
    close.title = 'Fermer (Échap)';
    head.append(reset, close);

    const body = el('div', 'settings-body');
    const tabs = el('div', 'settings-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', I18n.t('Catégories des paramètres'));
    const categories = [
      ['appearance', 'Apparence', [0], '🎨'],
      ['terminal', 'Terminal', [1], '💻'],
      ['editor', 'Éditeur de code', [2], '📝'],
      ['robots', 'Robots', [3, 4, 5], '🤖'],
      ['explorer', 'Explorateur de fichiers', [6, 7], '📁'],
      ['remote', 'Accès à distance', [8, 9], '📡'],
      ['templates', 'Modèles', [10], '🧩'],
      ['shortcuts', 'Raccourcis clavier', [11], '⌨️'],
      ['prompt-ai', 'IA des prompts', [12], '✨'],
      ['icons', 'Icônes', [13], '◈'],
      ['sidebar', 'Sidebar', [14], '▥'],
      ['density', 'Densité et boutons', [15], '▭'],
    ];
    const tabButtons = [];
    selectPanel = (id, focus = false) => {
      const category = categories.find(([key]) => key === id) || categories[0];
      selectedTab = category[0];
      [...body.children].forEach((sec, index) => { sec.hidden = index !== categories.indexOf(category); });
      tabButtons.forEach((button) => {
        const active = button.dataset.tab === selectedTab;
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
        if (active && focus) button.focus();
      });
      body.scrollTop = 0;
      if (selectedTab === 'prompt-ai') body.querySelector('#set-prompt-ai')?.load();
    };
    categories.forEach(([id, label, indexes, icon], index) => {
      const button = el('button', 'settings-tab');
      const symbol = el('span', 'settings-tab-icon');
      symbol.textContent = icon;
      symbol.setAttribute('aria-hidden', 'true');
      symbol.setAttribute('data-no-i18n', '');
      const caption = el('span', 'settings-tab-label');
      caption.textContent = label;
      button.append(symbol, caption);
      button.dataset.tab = id;
      button.id = `settings-tab-${id}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', `settings-panel-${id}`);
      button.addEventListener('click', () => selectPanel(id));
      button.addEventListener('keydown', (e) => {
        let next;
        if (e.key === 'ArrowRight') next = (index + 1) % categories.length;
        else if (e.key === 'ArrowLeft') next = (index + categories.length - 1) % categories.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = categories.length - 1;
        else return;
        e.preventDefault();
        selectPanel(categories[next][0], true);
      });
      tabButtons.push(button); tabs.appendChild(button);
    });
    const fill = () => {
      body.innerHTML = '';
      body.append(
        section('Apparence',
          row('Langue', select('language', I18n.LANGS), 'Langue de l\'interface'),
          themeCards(),
          row('Police du terminal', select('fontFamily', FONTS)),
          row('Taille du texte', range('fontSize', 9, 24, 1, (v) => `${v} px`)),
          row('Interligne', range('lineHeight', 1, 1.6, 0.05, (v) => v.toFixed(2))),
          row('Écran de démarrage', toggle('showSplash'), 'Au lancement : choisir un workspace, en créer un ou reprendre la session'),
        ),
        section('Terminal',
          row('Shell par défaut', select('defaultShell', [['', 'Automatique (premier détecté)'], ...shells.map((s) => [s.id, s.label])])),
          row('Style du curseur', select('cursorStyle', [['bar', 'Barre'], ['block', 'Bloc'], ['underline', 'Souligné']])),
          row('Curseur clignotant', toggle('cursorBlink')),
          row('Historique', select('scrollback', [[1000, '1 000 lignes'], [5000, '5 000 lignes'], [8000, '8 000 lignes'], [20000, '20 000 lignes'], [50000, '50 000 lignes']].map(([v, l]) => [String(v), l]), Number), 'Lignes conservées pour le défilement'),
          row('Clic droit', select('rightClick', [['menu', 'Menu contextuel (copier, coller, rechercher…)'], ['smart', 'Copier la sélection, sinon coller'], ['none', 'Ne rien faire']])),
          row('Confirmer le collage de plusieurs lignes', toggle('confirmMultilinePaste'), 'Évite d\'exécuter un bloc collé par erreur'),
          row('Rendu GPU (WebGL)', toggle('gpuRendering'), 'Le texte des terminaux est dessiné par la carte graphique : bien plus fluide'),
        ),
        section('Éditeur de code',
          row('Mini-carte', toggle('editorMinimap')),
          row('Retour à la ligne automatique', toggle('editorWordWrap')),
          row('Numéros de ligne', select('editorLineNumbers', [['on', 'Normaux'], ['relative', 'Relatifs'], ['off', 'Masqués']])),
          row('Caractères invisibles', select('editorWhitespace', [['none', 'Jamais'], ['selection', 'Dans la sélection'], ['all', 'Toujours']])),
          row('Règle verticale', select('editorRuler', [['0', 'Aucune'], ['80', '80 colonnes'], ['100', '100 colonnes'], ['120', '120 colonnes']], Number)),
          row("Guides d'indentation", toggle('editorIndentGuides')),
          row('En-têtes collants', toggle('editorStickyScroll'), "Garde visible la fonction ou le bloc en cours en haut de l'éditeur"),
          row('Surligner la ligne courante', toggle('editorLineHighlight')),
          row('Indenter avec', select('editorInsertSpaces', [['true', 'Des espaces'], ['false', 'Des tabulations']], (v) => v === 'true'), "Pour les nouveaux fichiers : l'indentation d'un fichier existant est détectée"),
          row('Taille des tabulations', select('editorTabSize', [['2', '2'], ['4', '4'], ['8', '8']], Number)),
          row("Supprimer les espaces de fin à l'enregistrement", toggle('editorTrimOnSave')),
          row("Saut de ligne final à l'enregistrement", toggle('editorFinalNewline')),
        ),
        section('Barre des robots', crewStyleCards()),
        Object.assign(section('Robots',
          row('Animations', toggle('robotAnimations'), 'Clignement, bouche qui parle, antenne'),
          row('Bulles de dialogue', toggle('robotBubbles')),
          row('Voix de synthèse', toggle('robotVoice'), 'Active la voix uniquement pour les robots autorisés dans leur menu → Voix'),
          row('Parler au robot : mode', select('voiceMode', [['toggle', 'Clic pour démarrer / arrêter'], ['hold', 'Maintenir pour parler (push-to-talk)'], ['auto', 'Écoute automatique (s’arrête au silence)']]), 'Bouton 🎙 de l’éditeur de prompt et raccourci clavier'),
          row('Dire « envoie » pour valider', toggle('voiceSayEnter'), 'Terminer la phrase par « envoie » ou « valide » envoie le texte au terminal'),
          row('Langue parlée', select('voiceLanguage', [['fr', 'Français'], ['en', 'English'], ['es', 'Español'], ['de', 'Deutsch'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['auto', 'Détection automatique']])),
          row('Précision de l’écoute', select('voiceModel', [['tiny', 'Rapide (~40 Mo)'], ['base', 'Équilibrée (~80 Mo)'], ['small', 'Précise (~250 Mo)']]), 'La dictée en direct (français, anglais, allemand, espagnol) utilise sherpa-onnx en local : texte mot à mot, gratuit et hors-ligne, modèle de ~57 Mo téléchargé une seule fois. Ce réglage ne concerne que Whisper, utilisé pour les autres langues et la voix à distance.'),
          toolAnimBlock(),
          row('Corps du robot dans la zone', toggle('robotBodyInZone'), "Le robot de l'en-tête dépasse un peu sur l'onglet courant"),
          row('Volume des sons', range('robotVolume', 0, 100, 5, (v) => `${v} %`), 'Son joué quand un robot a fini (clic droit sur un robot → 🔔)'),
        ), { id: 'set-robots' }),
        robotSkillSection(),
        section('Explorateur de fichiers',
          row('Afficher les fichiers cachés', toggle('showHidden'), 'Fichiers commençant par un point'),
          row('Ouvrir sur la vue Modifications', toggle('explorerChangesFirst'), 'Si le dossier est un dépôt Git'),
          row('Taille max. d\'aperçu', select('previewMaxKB', [[256, '256 Ko'], [1024, '1 Mo'], [4096, '4 Mo'], [16384, '16 Mo']].map(([v, l]) => [String(v), l]), Number)),
        ),
      );
      body.appendChild(favoritesSection());
      body.appendChild(remoteSection());
      body.appendChild(relaySection());
      // Les modèles d'onglet ont leur propre fenêtre (bouton 🧩 Modèles) : simple raccourci ici
      const tm = el('section', 'set-section');
      tm.id = 'set-templates';
      tm.appendChild(el('h3', '', 'Modèles'));
      const cnt = (k) => (data[k] || []).length;
      tm.appendChild(el('p', 'set-help', `Modèles généraux : ${cnt('tabModels')} d'onglet, ${cnt('zoneModels')} de zone, ${cnt('screenModels')} d'écran. Un modèle d'onglet prépare un terminal, un explorateur, des tests… ; un modèle de zone recrée un espace et tous ses onglets ; un modèle d'écran recrée un set de zones avec sa disposition.`));
      const open = el('button', 'tb-btn primary', '🧩 Gérer les modèles…');
      open.addEventListener('click', () => { closePanel(); window.TabModels?.openManager(); });
      tm.appendChild(open);
      body.appendChild(tm);
      body.appendChild(shortcutsSection());
      body.appendChild(promptAssistantSection());
      body.appendChild(iconsSection());
      body.appendChild(sidebarSection());
      body.appendChild(densitySection());
      const sections = [...body.children];
      body.replaceChildren();
      categories.forEach(([id, , indexes]) => {
        const panel = el('div', 'settings-panel');
        panel.id = `settings-panel-${id}`;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', `settings-tab-${id}`);
        indexes.forEach((index) => panel.appendChild(sections[index]));
        body.appendChild(panel);
      });
      selectPanel(selectedTab);
    };
    fill();
    // Réinitialiser ne touche pas aux modèles d'espace
    reset.addEventListener('click', () => { const { templates, tabModels, zoneModels, screenModels, explorerFavorites, settingsVersion, ...rest } = DEFAULTS; set({ ...rest }); fill(); });
    close.addEventListener('click', closePanel);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closePanel(); });
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const focusable = [...card.querySelectorAll('button, input, select, textarea, [tabindex="0"]')]
        .filter((node) => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    });
    card.append(head, tabs, body);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  function openPanel(sectionId) {
    if (!overlay) { previousFocus = document.activeElement; build(); }
    if (sectionId) {
      const target = overlay.querySelector(`#set-${sectionId}`);
      const panel = target?.closest('.settings-panel');
      if (panel) selectPanel(panel.id.replace('settings-panel-', ''));
      if (target) requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
    overlay.querySelector('[aria-selected="true"]')?.focus();
  }
  function closePanel() {
    overlay?.remove();
    overlay = null;
    selectPanel = null;
    refreshShortcuts = null;
    if (previousFocus?.isConnected) previousFocus.focus();
    previousFocus = null;
  }

  window.Settings = {
    DEFAULTS,
    load,
    set,
    get data() { return data; },
    get isOpen() { return !!overlay; },
    onChange: (cb) => listeners.push(cb),
    setShells: (s) => { shells = s; },
    open: openPanel,
    close: closePanel,
    promptAssistantForm,
  };
  window.api.onShortcutsChanged?.((shortcuts) => {
    if (JSON.stringify(data.shortcuts) === JSON.stringify(shortcuts)) return;
    data.shortcuts = shortcuts;
    for (const cb of listeners) cb(['shortcuts'], data);
    refreshShortcuts?.();
  });
})();
