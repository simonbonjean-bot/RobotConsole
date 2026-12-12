const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Remote = require('../main/remote');

function rendererSetup(mode = 'control') {
  const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const start = source.indexOf('  api.onRemoteAction(async ');
  const end = source.indexOf('  function wave', start);
  assert.ok(start >= 0 && end > start, 'Remote action handler is present');
  const space = { rid: 'robot', remote: mode, tabs: [] };
  const tab = { id: 'tab', kind: 'browser', space, el: { querySelector: () => null } };
  space.tabs.push(tab);
  const results = [], opened = [];
  let handler, cancelled = false, published = 0;
  const context = {
    api: { onRemoteAction(fn) { handler = fn; }, remoteActionResult(id, result) { results.push(result); } },
    spaces: [space], findTab: (id) => space.tabs.find((t) => t.id === id),
    KIND_INFO: { terminal: {}, browser: {}, explorer: {}, editor: {}, tests: {} },
    TabKinds: { terminal: {}, browser: {}, explorer: {}, editor: {}, tests: {} },
    ctx: { ws: null }, tr: (value) => value,
    UI: {}, Settings: { data: {} }, CAI: { ws: null }, window: {},
    Platform: require('../shared/platform')('win32'),
    kindOf: () => ({ remoteReadActions: [] }),
    async openKind(sp, kind, spec) { opened.push({ sp, kind, spec }); return { id: 'new-tab' }; },
    async closeTab(t) { if (!cancelled) { t.disposed = true; space.tabs.splice(space.tabs.indexOf(t), 1); } },
    publishRemote() { published++; }, setTimeout() {},
    setTabTitle(t, title) { t.title = title || 'auto'; }, tabIconHtml: (t) => t.icon || '', renderCrewTabs() {}, save() {},
    moveTab(t, target) { t.space.tabs.splice(t.space.tabs.indexOf(t), 1); target.tabs.push(t); t.space = target; },
  };
  vm.createContext(context);
  for (const file of ['model-presets.js', 'tab-models.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', file), 'utf8'), context);
  }
  context.TabModels = context.window.TabModels;
  vm.runInContext(source.slice(start, end), context);
  return { space, tab, results, opened, context, handler: (...args) => handler('request', ...args), cancel: () => { cancelled = true; }, publications: () => published };
}

test('remote creation works for an empty shared robot and rejects invalid kinds or missing paths', async () => {
  const setup = rendererSetup();
  setup.space.tabs = [];
  await setup.handler('', 'tab:create', { robotKey: 'robot', kind: 'terminal' });
  assert.equal(setup.results.at(-1).tabId, 'new-tab');
  assert.equal(setup.opened[0].sp, setup.space);
  for (const kind of ['unknown', 'toString', 'explorer', 'editor', 'tests']) {
    await setup.handler('', 'tab:create', { robotKey: 'robot', kind });
    assert.ok(setup.results.at(-1).error, kind);
  }
  assert.equal(setup.opened.length, 1);
  await setup.handler('', 'tab:create', { robotKey: 'robot', kind: 'tests', root: 'C:\\project' });
  assert.equal(setup.opened.at(-1).spec.root, 'C:\\project');
  assert.ok(setup.publications());
});

test('remote management preserves read-only permissions and desktop close cancellation', async () => {
  const read = rendererSetup('read');
  await read.handler('', 'tab:create', { robotKey: 'robot', kind: 'terminal' });
  await read.handler('tab', 'tab:close', {});
  assert.equal(read.opened.length, 0);
  assert.equal(read.tab.disposed, undefined);
  assert.ok(read.results.every((result) => result.error));
  const cancelled = rendererSetup();
  cancelled.cancel();
  await cancelled.handler('tab', 'tab:close', {});
  assert.ok(cancelled.results.at(-1).error);
  assert.equal(cancelled.tab.disposed, undefined);
  const control = rendererSetup();
  await control.handler('tab', 'tab:close', {});
  assert.equal(control.tab.disposed, true);
  assert.equal(control.space.tabs.length, 0);
  assert.equal(control.results.at(-1).error, undefined);
});

test('remote templates preserve their shell, commands, title, icon and browser URL', async () => {
  const setup = rendererSetup();
  setup.space.tabs = [];
  await setup.handler('', 'tab:create', { robotKey: 'robot', modelId: 'preset-tab-copilot' });
  assert.equal(setup.results.at(-1).tabId, 'new-tab');
  const spec = setup.opened.at(-1).spec;
  assert.equal(spec.title, 'GitHub Copilot CLI');
  assert.equal(spec.commands, 'copilot');
  assert.equal(spec.model.icon, 'tool:si:githubcopilot');
  await setup.handler('', 'tab:create', { robotKey: 'robot', modelId: 'preset-tab-browser' });
  assert.equal(setup.opened.at(-1).spec.url, 'http://localhost:3000');
  setup.context.Settings.data.tabModels = [{
    id: 'custom', name: 'Custom shell', kind: 'terminal', shellId: 'pwsh', dir: 'C:\\project', commands: 'npm test', icon: '🤖',
  }];
  await setup.handler('', 'tab:create', { robotKey: 'robot', modelId: 'custom', commands: 'must not override' });
  assert.equal(setup.opened.at(-1).spec.shellId, 'pwsh');
  assert.equal(setup.opened.at(-1).spec.cwd, 'C:\\project');
  assert.equal(setup.opened.at(-1).spec.commands, 'npm test');
  assert.equal(setup.opened.at(-1).spec.model.icon, '🤖');
});

test('unavailable templates and read-only template creation cannot open tabs', async () => {
  const setup = rendererSetup();
  setup.context.Settings.data.hiddenPresetIds = ['preset-tab-copilot'];
  for (const modelId of ['missing', 'preset-tab-copilot']) {
    await setup.handler('', 'tab:create', { robotKey: 'robot', modelId });
    assert.ok(setup.results.at(-1).error);
  }
  await setup.handler('', 'tab:create', { robotKey: 'robot', modelId: 'preset-tab-tests', root: 'C:\\project' });
  assert.equal(setup.opened.at(-1).spec.root, 'C:\\project');
  const read = rendererSetup('read');
  await read.handler('', 'tab:create', { robotKey: 'robot', modelId: 'preset-tab-copilot' });
  assert.ok(read.results.at(-1).error);
  assert.equal(read.opened.length, 0);
});

test('workspace and legacy template identifiers remain selectable between catalogue refreshes', async () => {
  const setup = rendererSetup();
  setup.context.CAI.ws = setup.context.ctx.ws = {
    root: 'C:\\workspace',
    tabModels: [{ id: 'workspace-model', name: 'Workspace tests', kind: 'tests', dir: 'subproject', icon: '🧪' }],
    templates: [{ name: 'Legacy shell', tabs: [{ kind: 'terminal', commands: 'legacy-command' }] }],
  };
  const first = setup.context.TabModels.all('tab').find((m) => m.name === 'Legacy shell');
  const refreshed = setup.context.TabModels.all('tab').find((m) => m.name === 'Legacy shell');
  assert.equal(first.id, refreshed.id);
  await setup.handler('', 'tab:create', { robotKey: 'robot', modelId: first.id, fromWs: true });
  assert.equal(setup.opened.at(-1).spec.commands, 'legacy-command');
  await setup.handler('', 'tab:create', { robotKey: 'robot', modelId: 'workspace-model', fromWs: true });
  assert.equal(setup.opened.at(-1).spec.root, 'C:\\workspace\\subproject');
});

test('published tabs and templates retain emoji, vector and file-based tool icons without local asset links', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  const remote = new Remote({ ptyHost: null, getWc: () => null });
  const context = {
    window: { ToolIconData: { cats: [], aliases: {}, icons: [
      { id: 'emoji', emoji: '🤖', kw: '', label: 'Robot' },
      { id: 'vector', body: '<circle cx="12" cy="12" r="10"/>', kw: '', label: 'Vector' },
      { id: 'file', src: 'docker/docker-original.svg', kw: '', label: 'Docker' },
    ] } },
    KIND_INFO: { terminal: { icon: '>_', label: 'Terminal' } }, TabKinds: { terminal: {} }, ctx: {},
    tr: (s) => s,
    spaces: [{ rid: 'robot', name: 'Shared', remote: 'control', bot: {}, tabs: [
      { id: 'emoji', kind: 'terminal', icon: 'tool:emoji' },
      { id: 'vector', kind: 'terminal', model: { icon: 'tool:vector' } },
      { id: 'file', kind: 'terminal', icon: 'tool:file' },
    ] }],
    TabModels: {
      all: () => [{ id: 'model', kind: 'terminal', name: 'Docker', icon: 'tool:file' }],
      specFor: (m) => ({ kind: m.kind }),
    },
    api: { remotePublish: (robots) => remote.publish(1, robots) },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'tool-icons.js'), 'utf8'), context);
  context.ToolIcons = context.window.ToolIcons;
  vm.runInContext(source.slice(source.indexOf('  function remoteIcon('), source.indexOf('  async function sendSnapshot(')), context);
  vm.runInContext(source.slice(source.indexOf("  let lastPublished = '';"), source.indexOf('  setInterval(publishRemote,')), context);
  vm.runInContext('publishRemote(true)', context);
  const robot = remote._list()[0];
  assert.equal(robot.tabs[0].icon, '🤖');
  for (const item of [robot.tabs[1], robot.tabs[2], robot.models[0]]) {
    assert.ok(item.iconImage.startsWith('data:image/svg+xml;'));
    assert.equal(item.iconFile, undefined);
    assert.ok(decodeURIComponent(item.iconImage).includes('<svg'));
    assert.ok(!item.iconImage.includes('../node_modules'));
  }
});

test('server refuses tab management for private, missing and read-only robots before forwarding', async () => {
  const sent = [], forwarded = [];
  const remote = new Remote({ ptyHost: null, getWc: () => ({ isDestroyed: () => false, send: (...args) => forwarded.push(args) }) });
  remote.publish(1, [{ key: 'read', mode: 'read', tabs: [{ id: 'tab' }] }]);
  const ws = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)) };
  for (const robotKey of ['private', 'read']) {
    await remote._handle(ws, { t: 'action', wcId: 1, action: 'tab:create', args: { robotKey, kind: 'terminal' }, req: 1 });
    assert.ok(sent.at(-1).result.error);
  }
  await remote._handle(ws, { t: 'action', wcId: 1, tabId: 'tab', action: 'tab:close', req: 2 });
  assert.ok(sent.at(-1).result.error);
  assert.equal(forwarded.length, 0);
});

test('remote tab editing renames, changes emoji and moves only between controlled zones', async () => {
  const setup = rendererSetup();
  await setup.handler('tab', 'tab:rename', { title: '  API server  ' });
  assert.equal(setup.tab.title, 'API server');
  await setup.handler('tab', 'tab:rename', { title: '' });
  assert.equal(setup.tab.title, 'auto');
  await setup.handler('tab', 'tab:icon', { icon: '🚀' });
  assert.equal(setup.tab.icon, '🚀');
  for (const icon of ['tool:emoji', 'x'.repeat(17)]) {
    await setup.handler('tab', 'tab:icon', { icon });
    assert.ok(setup.results.at(-1).error, icon);
  }
  await setup.handler('tab', 'tab:icon', { icon: '' });
  assert.equal(setup.tab.icon, null);
  const other = { rid: 'other', remote: 'control', tabs: [] }, hidden = { rid: 'hidden', remote: 'read', tabs: [] };
  setup.context.spaces.push(other, hidden);
  for (const robotKey of ['hidden', 'missing']) {
    await setup.handler('tab', 'tab:move', { robotKey });
    assert.ok(setup.results.at(-1).error, robotKey);
  }
  assert.equal(setup.tab.space, setup.space);
  await setup.handler('tab', 'tab:move', { robotKey: 'other' });
  assert.equal(setup.results.at(-1).error, undefined);
  assert.equal(setup.tab.space, other);
  assert.deepEqual(other.tabs, [setup.tab]);
  const read = rendererSetup('read');
  for (const [action, args] of [['tab:rename', { title: 'x' }], ['tab:icon', { icon: '🚀' }], ['tab:move', { robotKey: 'robot' }]]) {
    await read.handler('tab', action, args);
    assert.ok(read.results.at(-1).error, action);
  }
  assert.equal(read.tab.icon, undefined);
});

test('server refuses tab edits on read-only robots and moves to zones that are not controlled', async () => {
  const sent = [], forwarded = [];
  const remote = new Remote({ ptyHost: null, getWc: () => ({ isDestroyed: () => false, send: (...args) => forwarded.push(args) }) });
  remote.publish(1, [
    { key: 'ctl', mode: 'control', tabs: [{ id: 'tab' }] },
    { key: 'ro', mode: 'read', tabs: [{ id: 'rotab' }] },
  ]);
  remote.publish(2, [{ key: 'elsewhere', mode: 'control', tabs: [] }]);
  const ws = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)), _reqs: new Map() };
  for (const action of ['tab:rename', 'tab:icon', 'tab:move']) {
    await remote._handle(ws, { t: 'action', wcId: 1, tabId: 'rotab', action, args: { robotKey: 'ctl' }, req: 1 });
    assert.ok(sent.at(-1).result.error, action);
  }
  for (const robotKey of ['ro', 'elsewhere', 'missing']) {
    await remote._handle(ws, { t: 'action', wcId: 1, tabId: 'tab', action: 'tab:move', args: { robotKey }, req: 2 });
    assert.ok(sent.at(-1).result.error, robotKey);
  }
  assert.equal(forwarded.length, 0);
  await remote._handle(ws, { t: 'action', wcId: 1, tabId: 'tab', action: 'tab:rename', args: { title: 'x' }, req: 3 });
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0][3], 'tab:rename');
});

test('browser snapshots provide the live URL while preserving the optional screenshot action', () => {
  const context = { UI: {}, window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'browser-tab.js'), 'utf8'), context);
  const snap = context.window.TabKinds.browser.remoteSnapshot({ url: 'http://localhost:3000' });
  assert.equal(snap.browser.url, 'http://localhost:3000');
  assert.ok(snap.actions.some((action) => action.id === 'shot' && action.read));
  assert.equal(snap.image, undefined);
});

test('browser tabs stream from the PC to the phone, with input reserved to control mode', async () => {
  const { EventEmitter } = require('node:events');
  const calls = [];
  const startCast = (opts, cb) => {
    const handle = { opts, cb, acks: 0, inputs: [], stopped: null, ack() { handle.acks++; }, input(ev) { handle.inputs.push(ev); }, stop(r) { handle.stopped = r; } };
    calls.push(handle);
    return handle;
  };
  const remote = new Remote({ ptyHost: {}, getWc: () => ({ isDestroyed: () => false, send() {} }), startCast });
  const phone = Object.assign(new EventEmitter(), { readyState: 1, out: [], send(s) { this.out.push(JSON.parse(s)); } });
  remote.attachVirtual(phone);
  const msg = (m) => remote._handle(phone, m);
  remote.publish(3, [{ key: 'r', mode: 'read', tabs: [{ id: 'b', kind: 'browser' }, { id: 't', kind: 'terminal' }] }]);

  await msg({ t: 'cast', wcId: 3, tabId: 'b', width: 390, height: 700 });
  assert.equal(phone.out.at(-1).t, 'castEnd', 'no guest id yet');
  await msg({ t: 'cast', wcId: 3, tabId: 't' });
  assert.equal(phone.out.at(-1).error, 'Onglet introuvable');

  phone.watch = null;
  remote.snapshot(3, 'b', { browser: { url: 'http://localhost:3000/', guestId: 42 } });
  await msg({ t: 'watch', wcId: 3, tabId: 'b' });
  remote.snapshot(3, 'b', { browser: { url: 'http://localhost:3000/', guestId: 42 } });
  assert.equal(phone.out.at(-1).snap.browser.guestId, undefined, 'guest id stays on the PC');

  await msg({ t: 'cast', wcId: 3, tabId: 'b', width: 390, height: 700, dpr: 3 });
  assert.deepEqual(phone.out.at(-1), { t: 'castStart', tabId: 'b', control: false });
  const c = calls.at(-1);
  assert.equal(c.opts.hostId, 3); assert.equal(c.opts.guestId, 42); assert.equal(c.opts.mobile, true);
  c.cb.onFrame({ data: 'AAA', w: 390, h: 700, n: 1 });
  assert.deepEqual(phone.out.at(-1), { t: 'castFrame', tabId: 'b', data: 'AAA', w: 390, h: 700, n: 1 });
  await msg({ t: 'castAck' });
  assert.equal(c.acks, 1);
  await msg({ t: 'castInput', ev: { type: 'click', x: 1, y: 1 } });
  assert.equal(c.inputs.length, 0, 'read-only robots cannot drive the page');

  remote.publish(3, [{ key: 'r', mode: 'control', tabs: [{ id: 'b', kind: 'browser' }] }]);
  await msg({ t: 'cast', wcId: 3, tabId: 'b', width: 390, height: 700 });
  assert.equal(c.stopped, 'stopped');
  const c2 = calls.at(-1);
  await msg({ t: 'castInput', ev: { type: 'click', x: 1, y: 1 } });
  assert.equal(c2.inputs.length, 1);

  await msg({ t: 'unwatch' });
  assert.equal(c2.stopped, 'stopped', 'leaving the tab stops the stream');
  await msg({ t: 'cast', wcId: 3, tabId: 'b' });
  phone.emit('close');
  assert.equal(calls.at(-1).stopped, 'stopped', 'disconnecting stops the stream');
});
