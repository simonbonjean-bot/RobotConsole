if (!process.versions.electron) require('./electron-test')(__filename);
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const temp = process.env.ROBOTCONSOLE_TEST_TEMP;
if (!temp) throw new Error('Run with Node to isolate the test profile.');
const profile = path.join(temp, 'profile');
fs.mkdirSync(profile);
const workspace = path.join(temp, 'Projet RobotConsole');
fs.mkdirSync(path.join(workspace, '.robot'), { recursive: true });
fs.writeFileSync(path.join(profile, 'windows.json'), JSON.stringify([{ ws: workspace, winId: 'main' }]));
fs.mkdirSync(path.join(temp, 'session'));
app.setPath('sessionData', path.join(temp, 'session'));
process.env.ROBOTCONSOLE_USERDATA = profile;
process.env.ROBOTCONSOLE_NO_SPLASH = '1';
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ showSplash: false, language: 'fr', robotVoice: false }));
const PtyClient = require('../main/ptyclient');
PtyClient.prototype.send = async () => {};
PtyClient.prototype.sessions = async () => [];
require('../main/subscriptions').Subscriptions.prototype.read = async () => [];
app.disableHardwareAcceleration();
require('../main');
app.whenReady().then(async () => {
  let code = 0;
  try {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    const result = await win.webContents.executeJavaScript(`(async () => {
      window.check = (ok, message) => { if (!ok) throw new Error(message); };
      window.waitFor = async (test) => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) { if (await test()) return; await new Promise((resolve) => setTimeout(resolve, 25)); }
        throw new Error('Icon settings timed out');
      };
      await waitFor(() => window.CAI?.activeSpace && !document.querySelector('#boot'));
      check(getComputedStyle(document.querySelector('#crew')).display !== 'none', 'Top robot bar is enabled by default');
      Settings.open('icons');
      check(!document.querySelector('#settings-panel-icons').hidden, 'Icons category opens directly');
      const cards = [...document.querySelectorAll('.icon-theme-card')];
      check(cards.length === 20 && new Set(cards.map((card) => card.dataset.iconTheme)).size === 20, 'Exactly 20 distinct themes');
      const fills = new Set();
      for (const card of cards) {
        card.click();
        check(document.documentElement.dataset.iconTheme === card.dataset.iconTheme, 'Theme applies immediately');
        check(card.getAttribute('aria-pressed') === 'true' && cards.filter((entry) => entry.getAttribute('aria-pressed') === 'true').length === 1, 'Selection is accessible');
        fills.add(getComputedStyle(document.querySelector('.nav-command svg [fill]')).fill);
      }
      check(fills.size >= 15, 'Themes visibly change the existing SVGs');
      const change = (key, value, event = 'change') => {
        const input = document.querySelector('[data-setting="' + key + '"]');
        input.value = value; input.dispatchEvent(new Event(event, { bubbles: true }));
      };
      change('iconSize', '42', 'input');
      check(document.querySelector('.nav-command svg').getBoundingClientRect().width === 42, 'Icon size updates existing sidebar icons');
      check(document.querySelector('.nav-command').getBoundingClientRect().width >= 46, 'Button grows with the icon');
      change('tabIconSize', '9', 'input');
      change('sidebarTabIconSize', '11', 'input');
      check(getComputedStyle(document.querySelector('#spaces .tab-icon')).width === '9px', 'Tab bar icons support odd sizes below 18px');
      check(getComputedStyle(document.querySelector('.nav-tab-emoji')).fontSize === '11px', 'Sidebar tab icons have an independent size');
      check(document.querySelector('.nav-command svg').getBoundingClientRect().width === 42, 'Tab icon sizing does not change action icons');
      change('iconSize', '8', 'input');
      for (const preset of UiDensity.presets) {
        Settings.set({ ...preset.values });
        if (preset.id !== 'normal') {
          const bottom = document.querySelector('#topbar').getBoundingClientRect().bottom;
          check(document.querySelector('#spaces').getBoundingClientRect().top === bottom, 'No empty strip above central windows: ' + preset.id);
          check(document.querySelector('#navigation').getBoundingClientRect().top === bottom, 'Sidebar follows the actual top bar height: ' + preset.id);
        }
        check(document.querySelector('.nav-command svg').getBoundingClientRect().width === 8, 'Action size is independent of density: ' + preset.id);
        check(getComputedStyle(document.querySelector('#spaces .tab-icon')).width === '9px', 'Tab bar size is independent of density: ' + preset.id);
        check(getComputedStyle(document.querySelector('.nav-tab-emoji')).fontSize === '11px', 'Sidebar icon size is independent of density: ' + preset.id);
      }
      Settings.set({ ...UiDensity.defaults });
      change('iconSize', '42', 'input');
      change('iconHover', 'zoom'); change('iconClick', 'shrink'); change('iconIntensity', '75', 'input');
      check(Settings.data.iconHover === 'zoom' && Settings.data.iconClick === 'shrink' && Settings.data.iconIntensity === 75, 'Effects and intensity update');
      await waitFor(async () => (await api.loadSettings()).iconSize === 42);
      check((await api.loadSettings()).iconTheme === 'chrome', 'Theme and controls persist');
      const safe = IconThemes.normalize({ iconTheme: '<invalid>', iconSize: 999, tabIconSize: -100, sidebarTabIconSize: 'bad', iconHover: 'bad', iconClick: 'bad', iconIntensity: -5 });
      check(safe.iconTheme === 'retro' && safe.iconSize === 42 && safe.iconIntensity === 0 && safe.iconHover === 'none', 'Invalid saved values fall back or clamp');
      check(safe.tabIconSize === 8 && safe.sidebarTabIconSize === 14, 'New icon sizes validate saved values');
      return 'Icon settings: 20 previews, live SVG themes, accessible selection, sizing, effects, intensity, validation and persistence passed';
    })()`);
    console.log(result);
    const debug = win.webContents.debugger;
    debug.attach('1.3');
    await debug.sendCommand('DOM.enable');
    await debug.sendCommand('CSS.enable');
    const { root } = await debug.sendCommand('DOM.getDocument');
    const { nodeId } = await debug.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '.icon-live-button' });
    await debug.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
    await win.webContents.executeJavaScript(`check(getComputedStyle(document.querySelector('.icon-live-button')).transform !== 'none', 'Hover effect is visible'); void 0;`);
    await debug.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
    await win.webContents.executeJavaScript(`check(getComputedStyle(document.querySelector('.icon-live-button')).transform !== 'none', 'Click effect is visible'); void 0;`);
    await debug.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await win.webContents.executeJavaScript(`check(getComputedStyle(document.querySelector('.icon-live-button')).transform === 'none', 'Reduced motion disables movement'); void 0;`);
    debug.detach();
    await win.webContents.executeJavaScript(`(async () => {
      Settings.set({ iconSize: 20 });
      for (let i = 0; i < 3; i++) {
        const space = CAI.createPaletteSpace(CAI.currentScreen.id);
        CAI.openTab(space, { kind: 'terminal' }, { defer: true });
        CAI.openTab(space, { kind: 'terminal' }, { defer: true });
      }
      const zoneIds = CAI.spaces.map((space) => space.id).sort().join();
      const totalTabs = CAI.spaces.reduce((total, space) => total + space.tabs.length, 0);
      Settings.open('sidebar');
      check(!document.querySelector('#settings-panel-sidebar').hidden, 'Sidebar category opens directly');
      const cards = [...document.querySelectorAll('.sidebar-theme-card')];
      check(cards.length === 20, 'Exactly 20 workspace dispositions');
      const organizations = new Set();
      for (const card of cards) {
        card.click();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        check(document.documentElement.dataset.sidebarTheme === card.dataset.sidebarTheme, 'Sidebar theme applies immediately');
        check(CAI.spaces.map((space) => space.id).sort().join() === zoneIds && CAI.spaces.reduce((total, space) => total + space.tabs.length, 0) === totalTabs, 'Layout preserves all zones and tabs');
        check(Layout.leaves().slice().sort().join() === zoneIds, 'Central windows include every visible zone: ' + card.dataset.sidebarTheme);
        check(document.querySelector('[data-command="edit-robot"]') && document.querySelector('.nav-speak') && document.querySelector('.nav-tab-emoji'), 'Essential actions remain available: ' + card.dataset.sidebarTheme);
        for (const button of document.querySelectorAll('#navigation button[data-action-scope]')) {
          const owner = button.closest('[data-object-scope]');
          check(owner && owner.dataset.objectScope === button.dataset.actionScope, 'Action is attached to its own hierarchy level: ' + card.dataset.sidebarTheme);
          const id = owner.dataset.tab || owner.dataset.zone || owner.dataset.screen;
          check(id === button.dataset.actionOwner, 'Action targets the named owner: ' + card.dataset.sidebarTheme);
        }
        const zone = document.querySelector('.nav-zone.current') || document.querySelector('.nav-zone');
        check(zone.querySelector(':scope > .nav-row .nav-zone-controls') && zone.querySelector(':scope > .nav-row .nav-object-type').textContent === 'Zone', 'Zone retains an identified header: ' + card.dataset.sidebarTheme);
        check(getComputedStyle(zone.querySelector(':scope > .nav-row')).display !== 'none', 'Zone commands retain visible context: ' + card.dataset.sidebarTheme);
        check(document.querySelector('.nav-screen > .nav-row .nav-object-type').textContent === 'Écran', 'Screen header is distinct');
        for (const tab of document.querySelectorAll('.nav-tab-card')) check(tab.querySelector('.nav-tab-inline-actions') && tab.querySelector('.nav-object-type').textContent === 'Onglet', 'Tab actions stay in the tab heading');
        const rectangles = [...document.querySelectorAll('.nav-zone, .nav-tab-heading, .nav-robot-selector')].slice(0, 10).map((element) => { const r = element.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; });
        organizations.add(JSON.stringify(rectangles));
      }
      check(organizations.size === 20, 'All 20 proposals differ in organization rather than colors: ' + organizations.size);
      const discreet = getComputedStyle(document.querySelector('.nav-command'));
      check(discreet.boxShadow === 'none' && discreet.borderTopWidth === '0px', 'Sidebar commands are integrated and discreet');
      for (const layout of SidebarThemes.list) {
        for (let count = 0; count <= 7; count++) {
          const ids = Array.from({ length: count }, (_, i) => String(i));
          const leaves = [];
          const collect = (node) => {
            if (!node) return;
            if (node.t === 'leaf') leaves.push(node.id);
            else { check(node.sizes.every((size) => Number.isFinite(size) && size > 0), 'Valid split sizes'); node.children.forEach(collect); }
          };
          collect(SidebarThemes.workspaceTree(layout.id, ids));
          check(leaves.sort().join() === ids.sort().join(), 'No lost or duplicated pane: ' + layout.id + '/' + count);
        }
      }
      const toggle = document.querySelector('#set-sidebar input[type="checkbox"]');
      toggle.click();
      check(getComputedStyle(document.querySelector('#crew')).display === 'none', 'Settings can hide top robot bar');
      toggle.click();
      check(getComputedStyle(document.querySelector('#crew')).display !== 'none', 'Settings can restore top robot bar');
      check(document.querySelector('#workspace-view').value === 'full', 'View selector stays synchronized');
      await waitFor(async () => (await api.loadSettings()).sidebarTheme === 'tab-grid' && (await api.loadSettings()).topRobotBar === true);
      check(SidebarThemes.normalize({ sidebarTheme: 'invalid', topRobotBar: 'false' }).topRobotBar === true, 'Invalid sidebar settings fall back safely');
    })()`);
    await win.reload();
    if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    await win.webContents.executeJavaScript(`(async () => {
      const deadline = Date.now() + 10000;
      while ((!window.CAI?.activeSpace || document.querySelector('#boot')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
      if (Settings.data.iconSize !== 20 || document.documentElement.dataset.iconTheme !== 'chrome') throw new Error('Icon preferences were lost after reload');
      if (Settings.data.tabIconSize !== 9 || Settings.data.sidebarTabIconSize !== 11) throw new Error('Independent tab icon sizes were lost after reload');
      if (Settings.data.sidebarTheme !== 'tab-grid' || getComputedStyle(document.querySelector('#crew')).display === 'none') throw new Error('Sidebar preferences were lost after reload');
      Settings.open('icons');
      document.querySelector('#set-icons').scrollIntoView();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    if (process.env.ROBOTCONSOLE_ICONS_SCREENSHOT) {
      await win.webContents.executeJavaScript(`Settings.open('icons'); new Promise((resolve) => setTimeout(resolve, 200));`);
      fs.writeFileSync(process.env.ROBOTCONSOLE_ICONS_SCREENSHOT, (await win.webContents.capturePage()).toPNG());
    }
    if (process.env.ROBOTCONSOLE_ICONS_SCREENSHOT) {
      await win.webContents.executeJavaScript(`Settings.open('sidebar'); document.querySelector('#set-sidebar').scrollIntoView(); new Promise((resolve) => setTimeout(resolve, 200));`);
      fs.writeFileSync(process.env.ROBOTCONSOLE_ICONS_SCREENSHOT.replace('.png', '-sidebar.png'), (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(`Settings.close(); Settings.set({ sidebarTheme: 'master' }); new Promise((resolve) => setTimeout(resolve, 200));`);
      fs.writeFileSync(process.env.ROBOTCONSOLE_ICONS_SCREENSHOT.replace('.png', '-workspace.png'), (await win.webContents.capturePage()).toPNG());
    }
    console.log('Icon effects: hover, click, reduced motion and reload passed');
    console.log('Workspace dispositions: 20 organizations, central windows, preserved sessions, essential actions, top bar and reload passed');
  } catch (error) { console.error(error); code = 1; }
  finally { app.exit(code); }
});
