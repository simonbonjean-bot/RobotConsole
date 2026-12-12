// Windows uniquement : la fenêtre Tauri n'a pas de barre de titre, l'en-tête de l'application en tient lieu
// (ses zones « -webkit-app-region: drag » déplacent la fenêtre). On y ajoute réduire, agrandir et fermer.
document.addEventListener('DOMContentLoaded', () => {
  const { invoke } = window.__TAURI__.core;
  const style = document.createElement('style');
  style.textContent = `
    #topbar { padding-right: 150px !important; }
    .win-controls { position: fixed; top: 0; right: 0; z-index: 100001; display: flex; height: 40px; -webkit-app-region: no-drag; }
    .win-controls button { width: 46px; height: 100%; padding: 0; border: 0; background: transparent; color: var(--text);
      font: 10px "Segoe Fluent Icons", "Segoe MDL2 Assets"; -webkit-app-region: no-drag; }
    .win-controls button:hover { background: var(--hover); }
    .win-controls button[data-action="close"]:hover { background: #c42b1c; color: #fff; }`;
  document.head.appendChild(style);

  const controls = document.createElement('div');
  controls.className = 'win-controls';
  const icons = { minimize: '', maximize: '', close: '' };
  const buttons = {};
  for (const [action, label] of [['minimize', 'Réduire'], ['maximize', 'Agrandir'], ['close', 'Fermer']]) {
    const button = document.createElement('button');
    button.dataset.action = action;
    button.textContent = icons[action];
    button.title = label;
    button.setAttribute('aria-label', label);
    button.tabIndex = -1;
    // Le clic ne doit pas retirer le curseur du terminal ni fermer un menu.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', (event) => { event.stopPropagation(); invoke('window_control', { action }); });
    controls.appendChild(button);
    buttons[action] = button;
  }
  document.body.appendChild(controls);

  const refresh = async () => {
    const maximized = await invoke('window_control', { action: 'state' });
    buttons.maximize.textContent = maximized ? '' : icons.maximize;
    buttons.maximize.title = maximized ? 'Restaurer' : 'Agrandir';
    buttons.maximize.setAttribute('aria-label', buttons.maximize.title);
  };
  window.addEventListener('resize', refresh);
  refresh();

  // La hauteur de l'en-tête change avec la densité et le style des robots.
  const topbar = document.getElementById('topbar');
  if (topbar) new ResizeObserver(() => { controls.style.height = `${topbar.offsetHeight - 1}px`; }).observe(topbar);
});
