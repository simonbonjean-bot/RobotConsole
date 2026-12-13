const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { RobotActions } = require('../main/robot-actions');
const { Speech } = require('../main/speech');
const { parse } = require('../bin/robot-command');
const { pathKey } = require('../main/platform');
const Services = require('../main/services');

const env = { ROBOTCONSOLE_SESSION: 'p1', ROBOTCONSOLE_SPEECH_PIPE: 'pipe' };

function fixture(t) {
  // Chemin réel : sous macOS le dossier temporaire est un lien, et les commandes voient la cible.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'robotconsole-actions-')));
  fs.mkdirSync(path.join(root, '.robot'));
  const sessions = [
    { id: 'old|api', scope: `svc:${pathKey(root)}`, alive: false, exitCode: 1, started: 1 },
    { id: 'current|api', scope: `svc:${pathKey(root)}`, alive: true, started: 2 },
    { id: 'other|api', scope: `svc:${pathKey(root + '-other')}`, alive: true, started: 3 },
  ];
  fs.writeFileSync(path.join(root, '.robot', 'services.json'), JSON.stringify({ services: [
    { id: 'api', name: 'API', command: 'must-not-run', autostart: true },
    { id: 'worker', name: 'Worker', command: 'must-not-run', autostart: true },
  ] }));
  const delivered = [], attached = [];
  const host = {
    sessions: async () => sessions,
    attach: async (...args) => { attached.push(args); return { found: true, alive: true, data: '\x1b[31mone\x1b[0m\r\ntwo\r\nthree\r\n' }; },
  };
  const actions = new RobotActions({ ptyHost: host, deliver: async (target, action) => { delivered.push([target, action]); return { tabId: 't1' }; } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, actions, sessions, attached, delivered, host };
}

test('commands require integrated identity and validate URL, service and layout arguments', () => {
  assert.equal(parse('open-url', ['http://localhost:3000'], env).url, 'http://localhost:3000/');
  assert.equal(parse('service-logs', ['API', '--lines', '12', '--open'], env).lines, 12);
  assert.equal(parse('task-layout', ['layout.json', '--root', 'project'], env).file, path.resolve('layout.json'));
  assert.equal(parse('task-layout', ['layout.json', '--root', 'project'], env).cwd, path.resolve('project'));
  for (const url of ['file:///tmp/test', 'javascript:alert(1)', 'https://user:secret@example.org', 'not-a-url']) {
    assert.throws(() => parse('open-url', [url], env));
  }
  for (const args of [['--list', 'api'], ['--list', '--open'], ['api', '--lines', '0'], ['api', '--lines', '2001'], ['api', '--lines', '2x'], ['--unknown']]) {
    assert.throws(() => parse('service-logs', args, env));
  }
  assert.throws(() => parse('open-url', ['https://example.org'], {}), /terminal intégré/);
  assert.deepEqual(parse('open-url', ['--help'], {}), { action: 'help' });
});

test('service snapshots are read-only, scoped to the project, bounded and optionally opened', async (t) => {
  const { root, actions, attached, delivered } = fixture(t);
  const target = { rid: 'r1' };
  const list = await actions.handle(target, { action: 'service-logs', cwd: root, list: true });
  assert.equal(list.services[0].sessionId, 'current|api');
  assert.equal(list.services[1].state, 'stopped');
  assert.equal(attached.length, 0, 'Listing never attaches or starts a service');
  const logs = await actions.handle(target, { action: 'service-logs', cwd: root, service: 'API', lines: 2, open: true });
  assert.deepEqual(attached, [['current|api']], 'Reading logs does not resize the terminal or execute a command');
  assert.equal(logs.text, 'two\nthree');
  assert.equal(logs.truncated, true);
  assert.equal(delivered[0][1].action, 'service-logs');
  await assert.rejects(actions.logs(root, 'worker'), /Aucun journal/);
  await assert.rejects(actions.logs(root, 'unknown'), /introuvable/);
  await assert.rejects(actions.logs(root, 'api', 0), /lignes/);
});

test('service snapshots report malformed configuration, ambiguous names and missing retained output', async (t) => {
  const { root, actions, host } = fixture(t);
  host.attach = async () => ({ found: false });
  await assert.rejects(actions.logs(root, 'api'), /introuvable/);
  const file = path.join(root, '.robot', 'services.json');
  fs.writeFileSync(file, '{"services":[{"id":"a","name":"Same"},{"id":"b","name":"Same"}]}');
  await assert.rejects(actions.logs(root, 'Same'), /ambigu/);
  fs.writeFileSync(file, '{"services":[{"id":"a"},{"id":"a"}]}');
  await assert.rejects(actions.services(root), /double/);
  fs.writeFileSync(file, '{bad');
  await assert.rejects(actions.services(root), SyntaxError);
});

test('layout validation checks every tab before delivery and rejects implicit project commands', async (t) => {
  const { root, actions, delivered } = fixture(t);
  const source = path.join(root, 'api.js');
  fs.writeFileSync(source, '// api');
  const file = path.join(root, 'layout.json');
  const tabs = [{ kind: 'terminal', cwd: '.' }, { kind: 'editor', file: 'api.js' }, { kind: 'browser', url: 'http://localhost:3000' },
    { kind: 'services', root: '.' }, { kind: 'tests', root: '.' }];
  fs.writeFileSync(file, JSON.stringify({ name: 'API', tabs, activeTab: 1 }));
  await actions.handle({ rid: 'r1' }, { action: 'task-layout', cwd: root, file });
  assert.equal(delivered[0][1].tabs[1].file, source);
  assert.equal(delivered[0][1].tabs[3].autostart, false);
  assert.equal(delivered[0][1].tabs[4].watch, false);
  for (const invalid of [
    { tabs: [...tabs, { kind: 'editor', file: 'missing.js' }] },
    { tabs: [{ kind: 'terminal', commands: 'dangerous-command' }] },
    { tabs: [{ kind: 'browser', url: 'file:///tmp/test' }] },
    { tabs: [{ kind: 'editor', file: '.' }] },
    { tabs: [{ kind: 'services', cwd: '.' }] },
    { tabs, activeTab: 99 },
  ]) {
    fs.writeFileSync(file, JSON.stringify(invalid));
    await assert.rejects(actions.handle({ rid: 'r1' }, { action: 'task-layout', cwd: root, file }));
  }
  assert.equal(delivered.length, 1, 'Invalid layouts do not partially open tabs');
});

test('a services pane with autostart suppressed preserves normal explicit-open behavior', async (t) => {
  const { root } = fixture(t);
  const services = new Services({ ptyHost: { sessions: async () => [] }, shells: [] });
  const starts = [];
  services.start = (_root, id) => starts.push(id);
  services.ensureTimer = () => {};
  services.probe = () => {};
  await services.open(root, undefined, { autostart: false });
  assert.deepEqual(starts, []);
  assert.equal(services.ws.get(root).autostarted, false);
  await services.open(root);
  assert.deepEqual(starts, ['api', 'worker']);
});

test('renderer actions reuse matching tabs without touching other robots or executing commands', async () => {
  const root = path.resolve('project');
  const first = { rid: 'one', tabs: [] }, other = { rid: 'two', tabs: [] };
  const opened = [], revealed = [];
  let serial = 0;
  const context = {
    window: {}, Platform: { pathKey },
    CAI: {
      openTab: (space, spec) => {
        const tab = { id: `t${++serial}`, ...spec, space };
        space.tabs.push(tab); opened.push(spec); return tab;
      },
      openFile: (space, file) => {
        let tab = [...first.tabs, ...other.tabs].find((entry) => entry.kind === 'editor' && entry.file === file);
        if (!tab) { tab = { id: `t${++serial}`, kind: 'editor', file, space }; space.tabs.push(tab); }
        return tab;
      },
      revealTab: (tab) => revealed.push(tab),
      setTabTitle: (tab, title) => { tab.title = title; },
      save: () => {},
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'robot-actions.js'), 'utf8'), context);
  const apply = context.window.RobotActions.apply;
  await apply(other, { action: 'open-url', url: 'http://localhost:3000/' });
  const layout = { action: 'task-layout', activeTab: 1, tabs: [
    { kind: 'terminal', cwd: root }, { kind: 'browser', url: 'http://localhost:3000/' },
    { kind: 'services', root, autostart: false }, { kind: 'tests', root, watch: false },
  ] };
  await apply(first, layout);
  const count = first.tabs.length;
  await apply(first, layout);
  assert.equal(first.tabs.length, count);
  assert.equal(other.tabs.length, 1);
  assert.equal(revealed.at(-1), first.tabs[1]);
  assert.ok(opened.every((spec) => spec.commands === undefined));
  assert.equal(first.tabs[2].autostart, false);
  assert.equal(first.tabs[3].watch, false);
});

test('command subprocesses route to the moved terminal and return failures rather than false success', async (t) => {
  const { root, actions } = fixture(t);
  const speech = new Speech({ userData: root, command: (target, message) => actions.handle(target, message) });
  t.after(() => speech.stop());
  const targets = [];
  actions.deliver = async (target, action) => { targets.push(target.rid); return { tabId: 't1', action: action.action }; };
  speech.publish(1, [{ rid: 'one', name: 'One', roots: [root], sessions: ['p1'] }]);
  await speech.start();
  const cli = (name, args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', name + '.js'), ...args], {
      cwd: root, env: { ...process.env, ROBOTCONSOLE_SESSION: 'p1', ROBOTCONSOLE_SPEECH_PIPE: speech.pipe },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal((await cli('robot-open-url', ['https://example.org'])).code, 0);
  speech.publish(1, [{ rid: 'one', name: 'One', roots: [root], sessions: [] }]);
  speech.publish(2, [{ rid: 'two', name: 'Two', roots: [root], sessions: ['p1'] }]);
  assert.equal((await cli('robot-open-url', ['https://example.org'])).code, 0);
  assert.deepEqual(targets, ['one', 'two']);
  assert.equal(JSON.parse((await cli('robot-service-logs', ['api', '--lines', '1'])).stdout).text, 'three');
  const failed = await cli('robot-service-logs', ['worker']);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /Aucun journal/);
  fs.writeFileSync(path.join(root, 'layout.json'), JSON.stringify({ tabs: [{ kind: 'terminal' }] }));
  assert.equal((await cli('robot-task-layout', ['layout.json'])).code, 0);
  actions.deliver = async () => { throw new Error('Window closed'); };
  assert.equal((await cli('robot-open-url', ['https://example.org'])).code, 1);
});
