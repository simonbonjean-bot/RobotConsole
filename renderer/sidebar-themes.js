window.SidebarThemes = (() => {
  const list = [
    ['tree', 'Arborescence', 'Chaque robot précède sa liste d’onglets'],
    ['accordion', 'Accordéon', 'Les onglets d’un seul robot sont dépliés'],
    ['master', 'Liste + détail', 'Robots à gauche, onglets du robot choisi à droite'],
    ['rail', 'Rail vertical', 'Une colonne d’avatars et le détail du robot choisi'],
    ['top-dock', 'Dock en haut', 'Robots en ligne au-dessus de leurs onglets'],
    ['bottom-dock', 'Dock en bas', 'Onglets au-dessus du sélecteur de robots'],
    ['robot-grid', 'Grille de robots', 'Deux robots par rangée, chacun avec ses onglets'],
    ['launchpad', 'Lanceur', 'Grille d’avatars, puis onglets du robot choisi'],
    ['tabs-first', 'Onglets en premier', 'Les onglets apparaissent avant leur robot'],
    ['tabs-left', 'Onglets à gauche', 'Liste d’onglets à gauche, robot et actions à droite'],
    ['tabs-right', 'Onglets à droite', 'Robot et actions à gauche, liste d’onglets à droite'],
    ['timeline', 'Fil vertical', 'Robots sur un axe, onglets en retrait'],
    ['ledger', 'Liste détaillée', 'Une ligne par onglet, regroupée sous son robot'],
    ['by-kind', 'Par type d’onglet', 'Terminaux, fichiers et autres outils regroupés ensemble'],
    ['screen-tabs', 'Écrans en onglets', 'Sélecteur d’écrans, puis robots de l’écran choisi'],
    ['robot-tabs', 'Robots en onglets', 'Noms des robots en onglets, détail unique dessous'],
    ['focus', 'Robot au premier plan', 'Robot choisi en grand, autres robots en miniatures'],
    ['matrix', 'Matrice', 'Un robot par ligne et ses onglets alignés horizontalement'],
    ['columns', 'Colonnes', 'Une colonne par robot, défilement horizontal'],
    ['tab-grid', 'Grille d’onglets', 'Sous chaque robot, les onglets occupent deux colonnes'],
  ].map(([id, name, hint]) => ({ id, name, hint }));
  const defaults = { sidebarTheme: 'tree', topRobotBar: true };
  function normalize(value) {
    return {
      sidebarTheme: list.some((theme) => theme.id === value.sidebarTheme) ? value.sidebarTheme : defaults.sidebarTheme,
      topRobotBar: typeof value.topRobotBar === 'boolean' ? value.topRobotBar : true,
    };
  }
  function apply(value) {
    const settings = normalize(value);
    document.documentElement.dataset.sidebarTheme = settings.sidebarTheme;
    document.documentElement.dataset.topRobotBar = String(settings.topRobotBar);
    window.Navigation?.refresh();
  }

  function workspaceTree(id, ids) {
    const leaf = (key) => ({ t: 'leaf', id: key });
    const split = (dir, children, sizes) => children.length === 0 ? null : children.length === 1 ? children[0] : { t: 'split', dir, children, sizes: sizes || children.map(() => 1) };
    const nodes = ids.map(leaf);
    const main = (dir, ratio, reverse = false, secondary = dir === 'row' ? 'col' : 'row') => {
      if (nodes.length < 2) return nodes[0] || null;
      const rest = split(secondary, nodes.slice(1));
      return split(dir, reverse ? [rest, nodes[0]] : [nodes[0], rest], reverse ? [1, ratio] : [ratio, 1]);
    };
    const grid = (columns, vertical = false) => {
      const groups = [];
      for (let i = 0; i < nodes.length; i += columns) groups.push(split(vertical ? 'col' : 'row', nodes.slice(i, i + columns)));
      return split(vertical ? 'row' : 'col', groups);
    };
    switch (id) {
      case 'accordion': return main('col', 3);
      case 'master': return main('row', 3, true);
      case 'rail': return main('row', 4);
      case 'top-dock': return split('col', nodes);
      case 'bottom-dock': return main('col', 3, true);
      case 'robot-grid': return grid(2);
      case 'launchpad': return grid(3);
      case 'tabs-first': return main('col', 2);
      case 'tabs-left': return main('row', 2, true);
      case 'tabs-right': return main('row', 2);
      case 'timeline': return split('col', nodes, nodes.map((_, i) => i === 0 ? 2 : 1));
      case 'ledger': return split('row', nodes, nodes.map((_, i) => i === 0 ? 2 : 1));
      case 'by-kind': return grid(2, true);
      case 'screen-tabs': return main('col', 1, false, 'col');
      case 'robot-tabs': return main('row', 3);
      case 'focus': return main('row', 5);
      case 'matrix': return grid(Math.max(1, Math.ceil(Math.sqrt(nodes.length))), true);
      case 'columns': return split('row', nodes);
      case 'tab-grid': return main('col', 1, false, 'row');
      default: return main('row', 1.5);
    }
  }

  function preview(id) {
    const r = (x, y, w = 22, h = 22) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" class="slp-robot"/>`;
    const t = (x, y, w = 92, h = 9) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" class="slp-tab"/>`;
    const tabs = (x, y, w = 92) => [0, 1, 2].map((i) => t(x, y + i * 14, w)).join('');
    let drawing;
    switch (id) {
      case 'accordion': drawing = r(12, 12) + tabs(44, 13) + r(12, 68) + t(44, 74) + r(12, 100) + t(44, 106); break;
      case 'master': drawing = [12, 48, 84].map((y) => r(10, y) + t(38, y + 6, 32)).join('') + tabs(87, 30, 65); break;
      case 'rail': drawing = [12, 48, 84].map((y) => r(10, y)).join('') + tabs(48, 24, 104); break;
      case 'top-dock': drawing = [16, 68, 120].map((x) => r(x, 12)).join('') + tabs(16, 54, 126); break;
      case 'bottom-dock': drawing = tabs(16, 20, 126) + [16, 68, 120].map((x) => r(x, 90)).join(''); break;
      case 'robot-grid': drawing = [12, 89].map((x) => [10, 70].map((y) => r(x, y, 18, 18) + t(x, y + 25, 60) + t(x, y + 38, 60)).join('')).join(''); break;
      case 'launchpad': drawing = [16, 68, 120].map((x) => [10, 42].map((y) => r(x, y)).join('')).join('') + tabs(16, 79, 126); break;
      case 'tabs-first': drawing = tabs(16, 10, 126) + r(16, 57) + tabs(16, 86, 126); break;
      case 'tabs-left': drawing = tabs(12, 15, 88) + r(116, 22) + tabs(12, 80, 88) + r(116, 86); break;
      case 'tabs-right': drawing = r(12, 22) + tabs(52, 15, 100) + r(12, 86) + tabs(52, 80, 100); break;
      case 'timeline': drawing = '<path d="M25 14v104" class="slp-axis"/>' + r(14, 14) + tabs(50, 22, 100) + r(14, 80) + tabs(50, 86, 100); break;
      case 'ledger': drawing = r(12, 8, 14, 14) + t(34, 11, 115) + tabs(20, 32, 130) + r(12, 83, 14, 14) + t(34, 86, 115) + t(20, 108, 130); break;
      case 'by-kind': drawing = r(12, 8, 18, 18) + r(42, 8, 18, 18) + t(12, 38, 56, 5) + tabs(12, 50, 140) + t(12, 100, 56, 5) + t(12, 111, 140); break;
      case 'screen-tabs': drawing = [12, 62, 112].map((x) => t(x, 8, 42, 14)).join('') + r(12, 36) + tabs(46, 37, 106) + r(12, 94) + t(46, 99, 106); break;
      case 'robot-tabs': drawing = [12, 62, 112].map((x) => t(x, 10, 42, 20)).join('') + r(70, 42) + tabs(16, 75, 130); break;
      case 'focus': drawing = r(60, 10, 42, 42) + [18, 42, 66, 90, 114, 138].map((x) => r(x, 64, 15, 15)).join('') + tabs(16, 91, 130); break;
      case 'matrix': drawing = [12, 54, 96].map((y) => r(12, y) + [46, 83, 120].map((x) => t(x, y, 29, 22)).join('')).join(''); break;
      case 'columns': drawing = [10, 64, 118].map((x) => r(x + 10, 10) + tabs(x, 48, 44)).join(''); break;
      case 'tab-grid': drawing = r(12, 10) + t(44, 16, 108) + [12, 88].map((x) => [48, 84].map((y) => t(x, y, 64, 26)).join('')).join(''); break;
      default: drawing = r(12, 10) + tabs(48, 12, 104) + r(12, 78) + tabs(48, 80, 104);
    }
    const panes = (node, x, y, w, h) => {
      if (!node) return '';
      if (node.t === 'leaf') return `<rect x="${x + 2}" y="${y + 2}" width="${Math.max(1, w - 4)}" height="${Math.max(1, h - 4)}" rx="2" class="slp-pane"/><path d="M${x + 5} ${y + 8}h${Math.max(1, w - 10)}" class="slp-pane-head"/>`;
      const total = node.sizes.reduce((a, b) => a + b, 0);
      let offset = 0;
      return node.children.map((child, i) => {
        const ratio = node.sizes[i] / total;
        const result = panes(child, x + (node.dir === 'row' ? offset * w : 0), y + (node.dir === 'col' ? offset * h : 0), node.dir === 'row' ? w * ratio : w, node.dir === 'col' ? h * ratio : h);
        offset += ratio; return result;
      }).join('');
    };
    return `<span class="workspace-layout-preview"><svg class="sidebar-layout-preview" viewBox="0 0 168 132" aria-hidden="true">${drawing}</svg><svg class="workspace-pane-preview" viewBox="0 0 168 132" aria-hidden="true">${panes(id === 'focus' ? { t: 'leaf', id: 'a' } : workspaceTree(id, ['a', 'b', 'c', 'd']), 0, 0, 168, 132)}</svg></span>`;
  }
  return { list, defaults, normalize, apply, preview, workspaceTree };
})();
