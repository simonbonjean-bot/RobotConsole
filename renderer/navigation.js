// Navigation des écrans, zones et onglets ; les actions restent celles de l'application.
window.Navigation = (() => {
  let hooks, panel, list, toggle, view, query = '', pending = false, workspaceRequest = 0;
  let workspaceData = { context: {}, opened: [] }, workspaceExpanded = false;
  const folded = new Set();
  const { h, esc } = UI;

  function init(actions) {
    hooks = actions;
    panel = document.getElementById('navigation');
    list = document.getElementById('navigation-list');
    toggle = document.getElementById('btn-navigation');
    for (const [id, icon, label] of [
      ['nav-new-zone', 'add', 'Nouvelle zone'],
      ['nav-models', 'model', 'Modèles'],
      ['nav-open-workspace', 'folder', 'Ouvrir un dossier…'],
      ['nav-add-screen', 'expand', 'Nouvel écran'],
    ]) {
      const button = document.getElementById(id);
      button.innerHTML = UI.robotActionIcon(icon);
      button.setAttribute('aria-label', I18n.t(label));
      button.title = I18n.t(label);
    }
    view = document.getElementById('workspace-view');
    let mode = 'sidebar';
    try { mode = localStorage.getItem('rc-workspace-view') || (localStorage.getItem('rc-navigation') === 'closed' ? 'classic' : 'sidebar'); } catch {}
    const show = (value, user = false) => {
      mode = ['sidebar', 'classic', 'full'].includes(value) ? value : 'sidebar';
      panel.hidden = mode === 'classic';
      document.body.dataset.workspaceView = mode;
      document.body.classList.toggle('navigation-closed', panel.hidden);
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      view.value = mode;
      if (user) {
        document.documentElement.dataset.topRobotBar = String(mode !== 'sidebar');
        hooks.topBar?.(mode !== 'sidebar');
      }
      try { localStorage.setItem('rc-workspace-view', mode); } catch {}
      requestAnimationFrame(() => { hooks.resize(); refresh(); });
    };
    show(mode);
    view.addEventListener('change', () => show(view.value, true));
    toggle.addEventListener('click', () => {
      show(panel.hidden ? 'full' : 'classic', true);
    });
    document.getElementById('nav-search').addEventListener('input', (e) => { query = normalize(e.target.value.trim()); refresh(); });
    document.getElementById('nav-new-zone').addEventListener('click', () => hooks.addZone(CAI.currentScreen));
    document.getElementById('nav-models').addEventListener('click', () => hooks.models());
    document.getElementById('nav-open-workspace').addEventListener('click', () => hooks.openWorkspace());
    document.getElementById('nav-workspace-menu').addEventListener('click', (event) => hooks.workspaceMenu(event.currentTarget, true));
    document.getElementById('nav-workspace-avatar').addEventListener('click', (event) => hooks.workspaceMenu(event.currentTarget, true));
    const workspaceSelect = document.getElementById('nav-workspaces');
    workspaceSelect.addEventListener('pointerdown', () => { if (!workspaceExpanded) renderWorkspaceOptions(true); });
    workspaceSelect.addEventListener('keydown', (event) => {
      if (!workspaceExpanded && ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'F4'].includes(event.key)) renderWorkspaceOptions(true);
      if (event.key === 'Escape') renderWorkspaceOptions(false);
    });
    workspaceSelect.addEventListener('blur', () => renderWorkspaceOptions(false));
    workspaceSelect.addEventListener('change', async (e) => {
      const option = e.target.selectedOptions[0];
      renderWorkspaceOptions(false);
      if (!option || option.value === 'current') return;
      try {
        if (option.dataset.window) await api.focusWindow(Number(option.dataset.window));
        else if (option.dataset.root) await api.openWorkspace(option.dataset.root);
      } catch (error) { UI.toast(error.message, { kind: 'error' }); }
      refreshWorkspaces();
    });
    window.addEventListener('focus', refreshWorkspaces);
    document.getElementById('nav-add-screen').addEventListener('click', () => CAI.createPaletteScreen());
    refreshWorkspaces();
    refresh();
  }

  const normalize = (text) => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // Conserver les boutons et leurs listeners pendant les mises à jour d'activité.
  function syncChildren(parent, source) {
    const key = (node) => {
      if (node.nodeType !== 1) return null;
      for (const attr of ['id', 'data-nav-key', 'data-workspace-robot', 'data-screen', 'data-zone', 'data-tab', 'data-kind']) {
        if (node.hasAttribute(attr)) return attr + ':' + node.getAttribute(attr);
      }
      return node.localName === 'option' ? 'option:' + node.value : null;
    };
    const previous = [...parent.childNodes];
    const keyed = new Map(previous.map((node) => [key(node), node]).filter(([id]) => id !== null));
    const used = new Set();
    let cursor = parent.firstChild;
    [...source.childNodes].forEach((next, index) => {
      const id = key(next);
      let current = id !== null ? keyed.get(id) : previous[index];
      if (!current || used.has(current) || (id === null && key(current) !== null) || current.nodeType !== next.nodeType || current.nodeName !== next.nodeName || current.namespaceURI !== next.namespaceURI) {
        current = next;
      } else if (!current.isEqualNode(next)) {
        if (current.nodeType === 1) {
          for (const attr of [...current.attributes]) if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
          for (const attr of next.attributes) if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
          syncChildren(current, next);
        } else if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
      }
      if (current !== cursor) parent.insertBefore(current, cursor);
      cursor = current.nextSibling;
      used.add(current);
    });
    for (const node of previous) if (!used.has(node)) node.remove();
  }

  async function refreshWorkspaces() {
    if (!hooks) return;
    const request = ++workspaceRequest;
    try {
      const [context, opened] = await Promise.all([api.context(), api.listOpenWorkspaces()]);
      if (request !== workspaceRequest) return;
      workspaceData = { context, opened };
      renderWorkspaceOptions(workspaceExpanded);
      refresh();
    } catch (error) { UI.toast(error.message, { kind: 'error' }); }
  }

  function renderWorkspaceOptions(expanded) {
    workspaceExpanded = expanded;
    const select = document.getElementById('nav-workspaces');
    const next = h('select');
    const previousValue = select.value;
    const { context, opened } = workspaceData;
    const add = (parent, workspace, value, current) => {
      const option = h('option');
      option.value = value;
      option.textContent = workspace.name || I18n.t('Sans workspace');
      option.dataset.noI18n = '';
      if (workspace.wcId != null) option.dataset.window = workspace.wcId;
      if (workspace.root) option.dataset.root = workspace.root;
      option.selected = !!current;
      parent.append(option);
    };
    if (!expanded) {
      add(next, CAI.ws || context.ws || opened.find((workspace) => workspace.current) || { name: I18n.t('Sans workspace') }, 'current', true);
      syncChildren(select, next);
      if (select.value !== 'current') select.value = 'current';
      return;
    }
    const live = h('optgroup'); live.label = I18n.t('Workspaces ouverts');
    opened.forEach((workspace, i) => add(live, workspace, 'open-' + i, workspace.current));
    if (!opened.some((workspace) => workspace.current)) add(live, CAI.ws || context.ws || { name: I18n.t('Sans workspace') }, 'current', true);
    next.append(live);
    const recent = h('optgroup'); recent.label = I18n.t('Workspaces récents');
    for (const workspace of context.recent || []) {
      if (!opened.some((other) => other.root && Platform.pathKey(other.root) === Platform.pathKey(workspace.root))) add(recent, workspace, 'recent-' + recent.children.length);
    }
    if (recent.children.length) next.append(recent);
    const value = [...next.options].some((option) => option.value === previousValue) ? previousValue : next.value;
    syncChildren(select, next);
    if (select.value !== value) select.value = value;
  }

  function refresh() {
    if (!hooks || pending || panel.hidden) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; render(); });
  }

  function context(button, items) {
    button.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      UI.menu(items(button), e.clientX, e.clientY);
    });
  }

  function group(parent, key, label, icon, count, action, menu, scope = 'screen') {
    const section = h('section');
    section.dataset.objectScope = scope;
    section.setAttribute('aria-label', I18n.t(scope === 'zone' ? 'Zone « {0} »' : 'Écran « {0} »', label));
    const row = h('div', 'nav-row');
    const fold = h('button', 'nav-fold');
    fold.type = 'button';
    fold.dataset.navKey = 'fold-' + key;
    fold.title = I18n.t(scope === 'zone' ? 'Déplier ou replier la zone « {0} »' : 'Déplier ou replier l’écran « {0} »', label);
    fold.setAttribute('aria-label', fold.title);
    fold.dataset.actionScope = scope; fold.dataset.actionOwner = key;
    const target = h('button', 'nav-target', `<span class="nav-icon">${icon}</span><span class="nav-object-copy"><span class="nav-object-type">${I18n.t(scope === 'zone' ? 'Zone' : 'Écran')}</span><span class="nav-label" data-no-i18n>${esc(label)}</span></span><span class="nav-count">${count}</span>`);
    target.type = 'button';
    target.dataset.navKey = key;
    target.querySelector('.nav-label').title = label;
    target.addEventListener('click', action);
    context(target, menu);
    const children = h('div');
    children.id = 'nav-children-' + key;
    fold.setAttribute('aria-controls', children.id);
    const sync = () => {
      children.hidden = folded.has(key) && !query;
      fold.textContent = children.hidden ? '▸' : '▾';
      fold.setAttribute('aria-expanded', String(!children.hidden));
    };
    sync();
    fold.addEventListener('click', () => { if (folded.has(key)) folded.delete(key); else folded.add(key); sync(); });
    row.append(fold, target);
    const more = h('button', 'nav-action', '⋯');
    more.type = 'button'; more.dataset.navKey = 'menu-' + key;
    more.dataset.actionScope = scope; more.dataset.actionOwner = key;
    more.title = I18n.t(scope === 'zone' ? 'Actions de la zone « {0} »' : 'Actions de l’écran « {0} »', label);
    more.setAttribute('aria-label', more.title);
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', () => UI.menu(menu(target), more));
    row.append(more);
    section.append(row, children);
    parent.append(section);
    return { section, children, row, target, more };
  }

  function addAction(row, label, action) {
    const button = h('button', 'nav-action', '＋');
    button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
    button.dataset.navKey = 'add-' + row.querySelector('.nav-target').dataset.navKey;
    button.addEventListener('click', action);
    row.append(button);
    return button;
  }

  function actionButtons(items, key, scope, label) {
    const toolbar = h('div', 'nav-command-grid');
    toolbar.dataset.actionScope = scope; toolbar.dataset.actionOwner = key;
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', I18n.t(scope === 'zone' ? 'Actions de la zone « {0} »' : 'Actions de l’onglet « {0} »', label));
    items.forEach((item, index) => {
      if (!item || item === '-' || item.title) return;
      const button = h('button', 'nav-command' + (item.danger ? ' danger' : ''),
        `<span class="nav-command-icon" aria-hidden="true">${item.icon || UI.robotActionIcon('icon')}</span>${item.submenu ? '<span class="nav-command-arrow" aria-hidden="true">▾</span>' : ''}`);
      button.type = 'button';
      button.dataset.navKey = key + '-action-' + index;
      button.dataset.actionScope = scope; button.dataset.actionOwner = key;
      button.title = I18n.t(scope === 'zone' ? 'Zone « {0} » : {1}' : 'Onglet « {0} » : {1}', label, I18n.t(item.label));
      button.setAttribute('aria-label', button.title);
      button.disabled = !!item.disabled;
      if (item.id) button.dataset.command = item.id;
      if (item.submenu) button.setAttribute('aria-haspopup', 'menu');
      button.addEventListener('click', async () => {
        try {
          if (item.submenu) UI.menu(item.submenu, button);
          else await item.action?.();
        } catch (error) { UI.toast(error.message, { kind: 'error' }); }
      });
      toolbar.append(button);
    });
    return toolbar;
  }

  function render() {
    renderWorkspaceCard();
    const focus = list.contains(document.activeElement) ? document.activeElement.dataset.navKey : null;
    const scroll = list.scrollTop;
    const next = h('div');
    let matches = 0;
    for (const screen of CAI.screens) {
      const screenMatch = normalize(screen.name).includes(query);
      const zones = CAI.spaces.filter((space) => space.screenId === screen.id &&
        (screenMatch || normalize(space.name).includes(query) || space.tabs.some((tab) => normalize(tab.title).includes(query))));
      if (!screenMatch && !zones.length) continue;
      matches++;
      const groupScreen = group(next, screen.id, screen.name, '▣', zones.length,
        () => CAI.switchScreen(screen.id), () => hooks.screenMenu(screen));
      groupScreen.section.className = 'nav-screen' + (screen === CAI.currentScreen ? ' current' : '');
      groupScreen.section.dataset.screen = screen.id;
      groupScreen.children.className = 'nav-screen-zones';
      groupScreen.section.style.setProperty('--nav-accent', hooks.screenColor(screen));
      const addZone = addAction(groupScreen.row, I18n.t('Nouvelle zone dans l’écran « {0} »', screen.name), () => hooks.addZone(screen));
      addZone.dataset.actionScope = 'screen'; addZone.dataset.actionOwner = screen.id;
      if (!zones.length) groupScreen.children.append(h('p', 'nav-empty', I18n.t('Aucune zone')));
      const entries = [];
      for (const space of zones) {
        const zone = group(groupScreen.children, space.id, space.name, hooks.robotSvg(space),
          space.tabs.length, () => CAI.revealSpace(space), () => hooks.spaceMenu(space), 'zone');
        zone.section.className = 'nav-zone' + (space === CAI.activeSpace ? ' current' : '');
        zone.section.dataset.zone = space.id;
        zone.children.className = 'nav-zone-tabs';
        zone.section.style.setProperty('--robot-accent', hooks.spaceColor(space));
        zone.row.querySelector('.nav-icon').classList.add('nav-robot', 'robot');
        zone.row.querySelector('.nav-robot').title = I18n.t('Double-clic : modifier le robot');
        zone.row.querySelector('.nav-robot').addEventListener('dblclick', (event) => { event.stopPropagation(); hooks.editRobot?.(space); });
        const status = h('span', 'nav-robot-status', I18n.t(space.asleep ? 'Endormie' : space.parked ? 'Rangée' : space === CAI.activeSpace ? 'Zone active' : 'Disponible'));
        zone.row.querySelector('.nav-object-copy').append(status);
        const addTab = addAction(zone.row, I18n.t('Ouvrir un onglet dans la zone « {0} »', space.name), () => hooks.addTab(space, addTab));
        addTab.dataset.actionScope = 'zone'; addTab.dataset.actionOwner = space.id;
        const speak = h('button', 'nav-speak', UI.robotActionIcon('mic'));
        speak.type = 'button';
        speak.dataset.navKey = 'speak-' + space.id;
        speak.dataset.actionScope = 'zone'; speak.dataset.actionOwner = space.id;
        speak.setAttribute('aria-label', I18n.t('Parler au robot : {0}', space.name));
        speak.disabled = !space.activeTab;
        speak.title = I18n.t('Zone « {0} » : {1}', space.name, I18n.t(space.activeTab ? 'Parler au robot' : 'Ouvrez un onglet pour dicter du texte.'));
        speak.addEventListener('click', () => hooks.speak(space));
        const controls = h('div', 'nav-zone-controls');
        controls.setAttribute('role', 'group');
        controls.dataset.actionScope = 'zone'; controls.dataset.actionOwner = space.id;
        controls.setAttribute('aria-label', I18n.t('Actions de la zone « {0} »', space.name));
        const zoneActions = actionButtons(hooks.zoneActions(space).filter((item) => item?.id === 'edit-robot'), space.id, 'zone', space.name);
        controls.append(speak);
        const editRobot = zoneActions.querySelector('[data-command="edit-robot"]');
        if (editRobot) controls.append(editRobot);
        zone.row.insertBefore(controls, zone.more);
        const tabs = h('div', 'nav-tabs');
        zone.children.append(tabs);
        const cards = [];
        for (const tab of space.tabs) {
          if (query && !screenMatch && !normalize(space.name).includes(query) && !normalize(tab.title).includes(query)) continue;
          const card = h('article', 'nav-tab-card' + (tab === space.activeTab ? ' selected' : ''));
          card.dataset.objectScope = 'tab'; card.dataset.tab = tab.id;
          card.setAttribute('aria-label', I18n.t('Onglet « {0} »', tab.title));
          const button = h('button', 'nav-tab' + (tab.el.classList.contains('unread') ? ' unread' : ''),
            `<span class="nav-object-type">${I18n.t('Onglet')}</span><span class="nav-label" data-no-i18n>${esc(tab.title)}</span>`);
          button.type = 'button';
          button.dataset.navKey = tab.id;
          button.querySelector('.nav-label').title = tab.title;
          if (space === CAI.activeSpace && tab === space.activeTab) button.setAttribute('aria-current', 'page');
          button.addEventListener('click', () => CAI.revealTab(tab));
          button.addEventListener('dblclick', () => hooks.renameTab?.(tab, button));
          context(button, (anchor) => hooks.tabMenu(tab, anchor));
          const heading = h('div', 'nav-tab-heading');
          const emoji = h('button', 'nav-tab-emoji', CAI.tabIconHtml(tab));
          emoji.type = 'button'; emoji.dataset.navKey = 'emoji-' + tab.id;
          emoji.dataset.actionScope = 'tab'; emoji.dataset.actionOwner = tab.id;
          emoji.title = I18n.t('Onglet « {0} » : {1}', tab.title, I18n.t('Changer l’emoji ou l’icône'));
          emoji.setAttribute('aria-label', emoji.title);
          emoji.addEventListener('click', () => hooks.changeTabIcon?.(tab, emoji));
          const inlineActions = actionButtons(hooks.tabMenu(tab, button).filter((item) => ['rename-tab', 'close-tab'].includes(item?.id)), tab.id, 'tab', tab.title);
          inlineActions.classList.add('nav-tab-inline-actions');
          const more = h('button', 'nav-tab-more', '⋯');
          more.type = 'button'; more.dataset.navKey = 'tab-menu-' + tab.id;
          more.dataset.actionScope = 'tab'; more.dataset.actionOwner = tab.id;
          more.title = I18n.t('Actions de l’onglet « {0} »', tab.title);
          more.setAttribute('aria-label', more.title); more.setAttribute('aria-haspopup', 'menu');
          more.addEventListener('click', () => UI.menu(hooks.tabMenu(tab, emoji), more));
          inlineActions.append(more);
          heading.append(emoji, button, inlineActions);
          card.append(heading);
          tabs.append(card);
          cards.push({ tab, card });
        }
        if (!space.tabs.length) tabs.append(h('p', 'nav-empty', I18n.t('Aucun onglet')));
        entries.push({ space, zone, controls, cards });
      }
      arrange(groupScreen, entries);
    }
    if (document.documentElement.dataset.sidebarTheme === 'screen-tabs' && !query) {
      const selector = h('div', 'nav-screen-selector');
      selector.setAttribute('role', 'tablist');
      for (const screen of CAI.screens) {
        const button = h('button', '', esc(screen.name));
        button.type = 'button'; button.dataset.noI18n = '';
        button.dataset.navKey = 'screen-pick-' + screen.id;
        button.setAttribute('role', 'tab'); button.setAttribute('aria-selected', String(screen === CAI.currentScreen));
        button.addEventListener('click', () => CAI.switchScreen(screen.id));
        selector.append(button);
      }
      next.prepend(selector);
      next.querySelectorAll('.nav-screen').forEach((section) => { section.hidden = section.dataset.screen !== CAI.currentScreen.id; });
    }
    if (!matches) next.append(h('p', 'nav-empty', I18n.t('Aucun résultat')));
    syncChildren(list, next);
    if (focus && !list.contains(document.activeElement)) [...list.querySelectorAll('[data-nav-key]')].find((el) => el.dataset.navKey === focus)?.focus({ preventScroll: true });
    list.scrollTop = scroll;
  }

  function renderWorkspaceCard() {
    const workspace = CAI.ws;
    const identity = hooks.workspaceIdentity?.();
    const avatar = document.getElementById('nav-workspace-avatar');
    syncChildren(avatar, h('div', '', identity?.svg || UI.robotActionIcon('folder')));
    const card = avatar.closest('.nav-workspace');
    const accent = identity?.accent || 'var(--accent)';
    if (card.style.getPropertyValue('--workspace-accent') !== accent) card.style.setProperty('--workspace-accent', accent);
    const path = document.getElementById('nav-workspace-path');
    const root = workspace?.root || '';
    if (path.textContent !== root) path.textContent = root;
    if (path.title !== root) path.title = root;
    if (path.hidden !== !root) path.hidden = !root;
    const heading = document.getElementById('nav-workspace-team-title');
    const title = I18n.t(workspace ? 'Robots du workspace' : 'Robots de cette fenêtre');
    if (heading.textContent !== title) heading.textContent = title;
    const count = document.getElementById('nav-workspace-team-count');
    if (count.textContent !== String(CAI.spaces.length)) count.textContent = String(CAI.spaces.length);
    const roster = document.getElementById('nav-workspace-robots');
    const focused = roster.contains(document.activeElement) ? document.activeElement.dataset.workspaceRobot : null;
    const scroll = roster.scrollLeft;
    const next = h('div');
    for (const space of CAI.spaces) {
      const screen = CAI.screens.find((entry) => entry.id === space.screenId);
      const state = space.asleep ? 'Endormie' : space.parked ? 'Rangée' : 'Disponible';
      const button = h('button', 'nav-workspace-robot', `<span class="nav-team-face robot">${space.bot.svg}</span><span class="nav-team-name" data-no-i18n>${esc(space.name)}</span><i class="nav-team-state" aria-hidden="true"></i>`);
      button.type = 'button'; button.dataset.workspaceRobot = space.id;
      button.dataset.state = space.asleep ? 'asleep' : space.parked ? 'parked' : 'ready';
      button.style.setProperty('--team-accent', hooks.spaceColor(space));
      button.setAttribute('aria-pressed', String(space === CAI.activeSpace));
      button.title = I18n.t('Zone « {0} » dans « {1} » : {2}', space.name, screen?.name || '', I18n.t(state));
      button.setAttribute('aria-label', button.title);
      button.addEventListener('click', () => CAI.revealSpace(space));
      next.append(button);
    }
    if (!CAI.spaces.length) next.append(h('span', 'nav-team-empty', I18n.t('Aucun robot')));
    syncChildren(roster, next);
    if (focused && !roster.contains(document.activeElement)) [...roster.children].find((button) => button.dataset.workspaceRobot === focused)?.focus({ preventScroll: true });
    roster.scrollLeft = scroll;
  }

  function arrange(screen, entries) {
    if (!entries.length || query) return;
    const layout = document.documentElement.dataset.sidebarTheme || 'tree';
    const selected = entries.find((entry) => entry.space === CAI.activeSpace) || entries.find((entry) => !entry.space.parked) || entries[0];
    if (layout === 'accordion') {
      for (const entry of entries) if (entry !== selected) entry.zone.children.hidden = true;
    }
    if (['master', 'rail', 'top-dock', 'bottom-dock', 'launchpad', 'robot-tabs', 'focus'].includes(layout)) {
      const selectors = h('div', 'nav-robot-selector');
      selectors.setAttribute('aria-label', I18n.t('Choisir une zone'));
      selectors.append(h('span', 'nav-selector-label', I18n.t('Zones')));
      const detail = h('div', 'nav-robot-detail');
      const workspace = h('div', 'nav-master-detail');
      for (const entry of entries) {
        const button = h('button', 'nav-robot-pick', `<span class="robot">${hooks.robotSvg(entry.space)}</span><span data-no-i18n>${esc(entry.space.name)}</span>`);
        button.type = 'button'; button.dataset.navKey = 'pick-' + entry.space.id;
        button.title = entry.space.name; button.setAttribute('aria-pressed', String(entry === selected));
        button.addEventListener('click', () => { CAI.revealSpace(entry.space); refresh(); });
        selectors.append(button);
        if (entry !== selected) entry.zone.section.remove();
        else detail.append(entry.zone.section);
      }
      workspace.append(selectors, detail);
      screen.children.append(workspace);
    }
    if (layout === 'by-kind') {
      const groups = new Map();
      const directory = h('div', 'nav-robot-directory');
      for (const entry of entries) {
        directory.append(entry.zone.section);
        for (const { tab, card } of entry.cards) {
          if (!groups.has(tab.kind)) {
            const group = h('section', 'nav-kind-group');
            group.dataset.kind = tab.kind;
            group.append(h('h4', '', esc(CAI.paletteKinds?.find((kind) => kind.id === tab.kind)?.label || tab.kind || 'Onglets')));
            groups.set(tab.kind, group);
          }
          const owner = h('button', 'nav-tab-owner', esc(I18n.t('Zone « {0} »', entry.space.name)));
          owner.dataset.navKey = 'owner-' + entry.space.id + '-' + tab.id;
          owner.type = 'button'; owner.dataset.noI18n = '';
          owner.addEventListener('click', () => CAI.revealSpace(entry.space));
          card.prepend(owner); groups.get(tab.kind).append(card);
        }
        entry.zone.children.hidden = true;
      }
      screen.children.append(directory, ...groups.values());
    }
  }
  function topBar(visible) {
    if (!view) return;
    const mode = panel.hidden ? 'classic' : visible ? 'full' : 'sidebar';
    document.body.dataset.workspaceView = mode;
    view.value = mode;
    try { localStorage.setItem('rc-workspace-view', mode); } catch {}
  }
  return { init, refresh, refreshWorkspaces, topBar };
})();
