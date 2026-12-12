const { invoke, Channel } = window.__TAURI__.core;
const $ = (selector) => document.querySelector(selector);

const term = new Terminal({ fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 14, theme: { background: '#0e1117' } });
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open($('#terminal'));
fit.fit();

(async () => {
  const output = new Channel();
  output.onmessage = (data) => term.write(data);
  const id = await invoke('pty_spawn', { cols: term.cols, rows: term.rows, output });
  term.onData((data) => invoke('pty_write', { id, data }));
  term.onResize(({ cols, rows }) => invoke('pty_resize', { id, cols, rows }));
  window.proto = { term, id };
})().catch((error) => term.write(`Erreur : ${error}`));

const bounds = () => {
  const { x, y, width, height } = $('#browser-slot').getBoundingClientRect();
  return { x, y, width, height };
};
const open = (url) => invoke('browser_open', { url, bounds: bounds() });
$('#bar').addEventListener('submit', (event) => { event.preventDefault(); open($('#url').value).catch((error) => alert(error)); });
let still = null;
async function cover() {
  const bytes = await invoke('browser_cover');
  if (!bytes.byteLength) return;
  still = new Image();
  still.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  await still.decode();
  $('#browser-slot').append(still);
}
async function uncover() {
  await invoke('browser_uncover');
  if (still) { URL.revokeObjectURL(still.src); still.remove(); still = null; }
}
$('#menu-toggle').addEventListener('click', async () => {
  const opening = $('#menu').hidden;
  if (opening) await cover();
  $('#menu').hidden = !opening;
  if (!opening) await uncover();
});
$('#close').addEventListener('click', () => invoke('browser_close'));
addEventListener('resize', () => { fit.fit(); invoke('browser_bounds', { bounds: bounds() }); });
