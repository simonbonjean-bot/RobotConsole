if (!process.versions.electron) require('./electron-test')(__filename);
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const temp = process.env.ROBOTCONSOLE_TEST_TEMP;
if (!temp) throw new Error('Run with Node to isolate the test profile.');
app.setPath('userData', path.join(temp, 'profile'));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  let win;
  let code = 0;
  try {
    const root = path.join(__dirname, '..', 'renderer');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<link[^>]*>/g, '');
    const fixture = path.join(temp, 'navigation.html');
    fs.writeFileSync(fixture, html);
    win = new BrowserWindow({ show: false, width: 1100, height: 750 });
    win.webContents.setBackgroundThrottling(false);
    await win.loadFile(fixture);
    for (const name of ['styles.css', 'tools.css', 'status-bar.css', 'navigation.css', 'sidebar-themes.css', 'navigation-hierarchy.css', 'workspace-card.css']) {
      await win.webContents.insertCSS(fs.readFileSync(path.join(root, name), 'utf8'));
    }
    for (const name of ['ui.js', 'robot.js', 'i18n-en.js', 'i18n.js', 'navigation.js']) {
      await win.webContents.executeJavaScript(fs.readFileSync(path.join(root, name), 'utf8') + '\n;void 0;');
    }
    // Les attentes de ce test sont en français, quelle que soit la langue de la machine.
    await win.webContents.executeJavaScript("I18n.setLang('fr'); void 0;");
    console.log(await win.webContents.executeJavaScript(`(async () => {
      const assert = (ok, message) => { if (!ok) throw new Error(message); };
      const tick = () => new Promise(requestAnimationFrame);
      const events = [];
      window.navigationEvents = events;
      document.documentElement.dataset.sidebarTheme = 'tree';
      let menuItems = [];
      window.api = { context: async () => ({ recent: [{ name: 'Récent', root: '/recent' }] }), listOpenWorkspaces: async () => [{ name: 'Actuel', current: true, wcId: 1, root: '/current' }], focusWindow: async (id) => events.push('window-' + id), openWorkspace: async (root) => events.push(root) };
      window.Platform = { pathKey: (value) => value };
      const screens = [{ id: 'a', name: 'Écran Dev' }, { id: 'b', name: 'Écran vide' }];
      const space = { id: 'zone', name: '<Zone & API>', seed: 42, screenId: 'a', parked: true, bot: Robot.generate(42), tabs: [] };
      const tab = { id: 'tab', title: '<script>Terminal</script>', el: document.createElement('div') };
      space.tabs.push(tab);
      space.activeTab = tab;
      window.CAI = {
        ws: { name: 'Actuel', root: '/current' },
        screens, spaces: [space], currentScreen: screens[0], activeSpace: space,
        tabIconHtml: () => '&gt;_',
        switchScreen: (id) => events.push(id),
        revealSpace: (sp) => events.push(sp.id),
        revealTab: (t) => events.push(t.id),
        createPaletteScreen: () => events.push('new'),
      };
      UI.menu = (items) => { menuItems = items; events.push(items[0].label); };
      Navigation.init({ resize: () => {}, screenColor: () => '#66aaff', addZone: () => events.push('zone-new'), addTab: () => events.push('tab-new'), models: () => {}, openWorkspace: () => {}, workspaceMenu: () => {},
        workspaceIdentity: () => ({ svg: Robot.generate(42, { legs: true }).svg, accent: '#66d5c0' }),
        zoneActions: () => [{ id: 'edit-robot', label: 'Modifier le robot', icon: UI.robotActionIcon('edit'), action: () => events.push('edit-zone') }],
        robotSvg: (sp) => Robot.generate(sp.seed, { legs: true }).svg, spaceColor: () => '#66d5c0', speak: (sp) => events.push('speak-' + sp.id),
        screenMenu: () => [{ label: 'screen-menu' }], spaceMenu: () => [{ label: 'zone-menu' }], tabMenu: () => [
          { id: 'rename-tab', label: 'tab-menu', icon: UI.robotActionIcon('rename'), action: () => events.push('rename-tab') },
          { label: 'Dupliquer', icon: UI.robotActionIcon('duplicate'), disabled: true, action: () => events.push('duplicate-tab') },
          { label: 'Déplacer vers', icon: UI.robotActionIcon('move'), submenu: [{ label: 'destination' }] },
          { id: 'close-tab', label: 'Fermer', icon: UI.robotActionIcon('close'), danger: true, action: () => events.push('close-tab') },
        ] });
      await tick(); await tick();
      const get = (key) => [...document.querySelectorAll('[data-nav-key]')].find((el) => el.dataset.navKey === key);
      assert(document.querySelectorAll('.nav-screen').length === 2, 'Includes empty screens');
      assert(document.querySelector('.nav-robot-status').textContent === 'Rangée', 'Parked zone remains visible');
      assert(document.querySelector('.nav-robot svg').getBoundingClientRect().height >= 40, 'Robot remains visible in zone header');
      get('speak-zone').click();
      assert(events.pop() === 'speak-zone', 'Microphone targets its own robot');
      assert(get('zone').textContent.includes('<Zone & API>'), 'Zone name is escaped');
      assert(get('tab').textContent.includes('<script>Terminal</script>') && !get('tab').querySelector('script'), 'Tab name is escaped');
      assert(get('tab').getAttribute('aria-current') === 'page', 'Active tab is identified');
      get('b').click(); get('zone').click(); get('tab').click();
      document.getElementById('nav-add-screen').click();
      for (const key of ['a', 'zone', 'tab']) get(key).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      assert(events.join() === 'b,zone,tab,new,screen-menu,zone-menu,tab-menu', 'Navigation and context menus use app actions');
      assert(document.querySelector('#nav-workspace-avatar svg'), 'Workspace has its own robot identity');
      assert(document.getElementById('nav-workspace-path').textContent === '/current', 'Project path is displayed');
      assert(document.getElementById('nav-workspace-team-count').textContent === '1', 'Workspace robot count is accurate');
      assert(document.querySelector('.nav-workspace-robot').dataset.state === 'parked', 'Parked robots appear in workspace roster');
      const other = { ...space, id: 'other-zone', name: '<Robot distant>', screenId: 'b', parked: false, bot: Robot.generate(7), tabs: [] };
      CAI.spaces.push(other); Navigation.refresh(); await tick();
      assert(document.querySelectorAll('.nav-workspace-robot').length === 2, 'Roster includes robots on every screen');
      const otherButton = [...document.querySelectorAll('.nav-workspace-robot')].find((button) => button.dataset.workspaceRobot === other.id);
      assert(otherButton.textContent.includes('<Robot distant>') && !otherButton.querySelector('robot'), 'Roster names are safely escaped');
      otherButton.click(); assert(events.pop() === other.id, 'Workspace robot reveals its own zone');
      const firstRobot = document.querySelector('.nav-workspace-robot'); firstRobot.focus();
      Navigation.refresh(); await tick();
      assert(document.activeElement.dataset.workspaceRobot === space.id, 'Roster preserves keyboard focus during refresh');
      CAI.spaces.pop(); Navigation.refresh(); await tick();
      assert(document.getElementById('nav-workspace-team-count').textContent === '1', 'Closing a zone updates workspace roster');
      const workspaceSelect = document.getElementById('nav-workspaces');
      assert(workspaceSelect.options.length === 1 && workspaceSelect.selectedOptions[0].textContent === CAI.ws.name, 'Only the current workspace is shown while closed');
      workspaceSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      assert(workspaceSelect.options.length === 2, 'Keyboard can open the workspace dropdown');
      workspaceSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      assert(workspaceSelect.options.length === 1, 'Closing dropdown hides other workspaces again');
      workspaceSelect.dispatchEvent(new Event('pointerdown'));
      assert(workspaceSelect.options.length === 2, 'Clicking dropdown reveals open and recent workspaces');
      workspaceSelect.value = 'recent-0';
      workspaceSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      assert(workspaceSelect.value === 'recent-0', 'Keyboard browsing does not reset the highlighted workspace');
      workspaceSelect.dispatchEvent(new Event('change'));
      await tick();
      assert(events.includes('/recent'), 'Recent workspace opens through existing API');
      assert(workspaceSelect.options.length === 1, 'Workspace choices collapse after selection');
      workspaceSelect.dispatchEvent(new Event('pointerdown'));
      workspaceSelect.value = 'open-0';
      workspaceSelect.dispatchEvent(new Event('change'));
      await tick();
      assert(events.includes('window-1'), 'Open workspace focuses its window');
      document.getElementById('nav-new-zone').click();
      get('add-zone').click();
      assert(events.includes('zone-new') && events.includes('tab-new'), 'Direct creation actions work');
      assert(document.querySelectorAll('.nav-tab-card .nav-command').length === 2, 'Only tab primary actions are inline');
      for (const button of document.querySelectorAll('.nav-command')) {
        assert(button.querySelector('.retro-action-icon'), 'Actions use retro pictograms');
        assert(!button.textContent.replace('▾', '').trim(), 'Action buttons have no visible label');
        assert(button.title && button.getAttribute('aria-label'), 'Icon-only actions retain tooltips and accessible names');
        assert(button.getBoundingClientRect().width >= 24, 'Action buttons remain easy to click');
        assert(button.closest('[data-object-scope]').dataset.objectScope === button.dataset.actionScope, 'Action belongs to its own object level');
      }
      assert(!get('speak-zone').textContent.trim() && get('speak-zone').getAttribute('aria-label'), 'Microphone is icon-only and accessible');
      for (const name of ['rename', 'icon', 'reset', 'duplicate', 'move', 'folder', 'model', 'close', 'closeOthers', 'add', 'expand', 'sleep', 'wake', 'mic']) {
        const svg = new DOMParser().parseFromString(UI.robotActionIcon(name), 'image/svg+xml');
        assert(!svg.querySelector('parsererror'), 'Retro SVG is valid: ' + name);
      }
      assert(get('tab').getBoundingClientRect().height >= 40, 'Tab target has a readable hit area');
      get('tab-action-0').click();
      get('tab-menu-tab').click();
      assert(menuItems.length === 4 && menuItems[1].disabled && menuItems[2].submenu, 'Tab menu preserves secondary commands, disabled state and destinations');
      UI.menu(menuItems[2].submenu);
      get('zone-action-0').click();
      await tick();
      assert(events.includes('rename-tab') && events.includes('destination') && events.includes('edit-zone'), 'Direct commands and menus retain their target');
      assert(!events.includes('duplicate-tab'), 'Unavailable commands do not execute');
      assert(get('tab-action-1').classList.contains('danger'), 'Close command is visually distinct');
      get('fold-zone').click();
      get('fold-zone').focus();
      tab.title = 'Renommé'; tab.el.classList.add('unread');
      Navigation.refresh(); Navigation.refresh();
      await tick();
      assert(get('fold-zone').getAttribute('aria-expanded') === 'false', 'Collapse survives refresh');
      assert(document.activeElement === get('fold-zone'), 'Keyboard focus survives refresh');
      assert(get('tab').textContent.includes('Renommé') && get('tab').classList.contains('unread'), 'Titles and unread state refresh');
      const search = document.getElementById('nav-search');
      search.value = 'RENOMME'; search.dispatchEvent(new Event('input'));
      await tick();
      assert(document.querySelectorAll('.nav-screen').length === 1 && get('tab'), 'Search ignores accents and case');
      assert(!document.getElementById('nav-children-zone').hidden, 'Search reveals collapsed matches');
      search.value = 'absent'; search.dispatchEvent(new Event('input'));
      await tick();
      assert(document.querySelector('#navigation-list').textContent === 'Aucun résultat', 'Search handles no results');
      search.value = ''; search.dispatchEvent(new Event('input')); await tick();
      assert(document.getElementById('nav-children-zone').hidden, 'Clearing search restores collapse');
      const toggle = document.getElementById('btn-navigation');
      assert(document.getElementById('spaces').getBoundingClientRect().left === 340, 'Sidebar reserves workspace width');
      toggle.click();
      assert(document.getElementById('navigation').hidden && toggle.getAttribute('aria-expanded') === 'false', 'Sidebar closes accessibly');
      assert(localStorage.getItem('rc-workspace-view') === 'classic', 'View preference is saved');
      assert(document.getElementById('spaces').getBoundingClientRect().left === 0, 'Closing restores workspace width');
      toggle.click(); await tick(); await tick();
      const view = document.getElementById('workspace-view');
      view.value = 'full'; view.dispatchEvent(new Event('change')); await tick();
      assert(!document.getElementById('navigation').hidden && getComputedStyle(document.getElementById('crew')).display !== 'none', 'Full view shows sidebar and top navigation');
      view.value = 'sidebar'; view.dispatchEvent(new Event('change')); await tick();
      assert(getComputedStyle(document.getElementById('crew')).display === 'none', 'Sidebar view replaces top navigation');
      I18n.setLang('en');
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert(toggle.title === 'Navigation sidebar', 'Sidebar labels translate');
      assert(get('zone').textContent.includes('<Zone & API>'), 'User names stay untouched');
      document.getElementById('boot').remove();
      get('fold-zone').click();
      space.activeTab = null; Navigation.refresh(); await tick();
      assert(get('speak-zone').disabled, 'Microphone is disabled without an active tab');
      space.activeTab = tab; Navigation.refresh(); await tick();
      await tick(); await tick();
      return 'Navigation: hierarchy, escaping, actions, menus, refresh, focus, collapse, layout, persistence and translation passed';
    })()`));
    await win.webContents.executeJavaScript(`(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const mutations = [];
      const observer = new MutationObserver((records) => mutations.push(...records));
      observer.observe(document.getElementById('navigation'), { childList: true, subtree: true, attributes: true, characterData: true });
      Navigation.refresh(); Navigation.refresh();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      observer.disconnect();
      if (mutations.length) throw new Error('Unchanged sidebar updates still mutate the DOM: ' + mutations.map((record) => record.type + ':' + record.target.nodeName + '.' + (record.target.className || '') + ':' + record.attributeName).join(', '));
    })()`);
    for (const [selector, event] of [['.nav-workspace-robot', 'zone'], ['.nav-zone [data-command="edit-robot"]', 'edit-zone']]) {
      const point = await win.webContents.executeJavaScript(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        button.scrollIntoView({ block: 'center' });
        window.pressedSidebarButton = button;
        window.previousClickCount = navigationEvents.filter((value) => value === ${JSON.stringify(event)}).length;
        const rect = button.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      })()`);
      win.webContents.sendInputEvent({ type: 'mouseMove', ...point });
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
      await win.webContents.executeJavaScript(`(async () => {
        CAI.spaces[0].name += 'x';
        CAI.spaces[0].tabs[0].title += 'x';
        Navigation.refresh();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (!pressedSidebarButton.isConnected || pressedSidebarButton !== document.querySelector(${JSON.stringify(selector)})) throw new Error('Sidebar replaces a button while the mouse is held down: ' + ${JSON.stringify(selector)});
      })()`);
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
      await win.webContents.executeJavaScript(`(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (navigationEvents.filter((value) => value === ${JSON.stringify(event)}).length !== previousClickCount + 1) throw new Error('Sidebar action did not fire exactly once on the first click');
      })()`);
    }
    console.log('Sidebar mouse interaction: background updates preserve pressed buttons and first-click actions');
    if (process.env.ROBOTCONSOLE_NAV_SCREENSHOT) {
      fs.writeFileSync(process.env.ROBOTCONSOLE_NAV_SCREENSHOT, (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(`document.querySelector('.nav-tab-card').scrollIntoView({ block: 'center' }); new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));`);
      fs.writeFileSync(process.env.ROBOTCONSOLE_NAV_SCREENSHOT.replace('.png', '-tabs.png'), (await win.webContents.capturePage()).toPNG());
    }
  } catch (error) { console.error(error); code = 1; }
  finally { win?.destroy(); app.exit(code); }
});
