// Les thèmes partagent les mêmes pictogrammes pour garder les actions reconnaissables.
window.IconThemes = (() => {
  const list = [
    ['retro', 'Bureau 90', 'pixel', '#ffda61 #62c9ee #b696ef #79dca7 #ff7788 #fff8dd #243044'],
    ['win95', 'Windows 95', 'bevel', '#ffff80 #00a8a8 #8080ff #00b860 #ff6060 #ffffff #202020'],
    ['mac', 'Mac classique', 'mono', '#e7e7e7 #e7e7e7 #e7e7e7 #e7e7e7 #ff8888 #ffffff #555555'],
    ['amiga', 'Amiga', 'pixel', '#ffaa22 #3388ff #bb77ff #55dd77 #ff5555 #ffffee #182560'],
    ['arcade', 'Arcade', 'pixel', '#ffec00 #00d9ff #ff55cc #66ff55 #ff4455 #ffffff #25133e'],
    ['gameboy', 'Game Boy', 'pixel', '#b6cf6c #8faa55 #8faa55 #b6cf6c #c7db86 #e3edac #344d30'],
    ['terminal', 'Phosphore', 'glow', '#76f59a #76f59a #76f59a #76f59a #ff8c8c #baffe0 #1d7145'],
    ['amber', 'Ambre', 'glow', '#ffc354 #ffc354 #ffc354 #ffc354 #ff8e52 #ffe3a2 #78501b'],
    ['neon', 'Néon', 'glow', '#ffee66 #44edff #e67cff #7dffa1 #ff638e #eeffff #6676b5'],
    ['cyber', 'Cyberpunk', 'angular', '#f9f044 #22cfff #f46bdf #22ffc0 #ff4d73 #eeebff #555381'],
    ['synth', 'Synthwave', 'glow', '#ffcf83 #67bdff #d092ff #78eccd #ff7ca3 #ffe7f9 #79539b'],
    ['pastel', 'Pastel', 'soft', '#f5dca6 #a6d9ee #d0b9ed #b5dfc3 #efa9ba #fff9f0 #696278'],
    ['candy', 'Bonbon', 'soft', '#ffd46d #70d7f0 #caa0ff #9ae9c2 #ff94bc #fff2fb #775575'],
    ['paper', 'Papier', 'paper', '#dabb86 #9ebbc9 #b5a7c7 #a9bea3 #d69a93 #fcf6e8 #686153'],
    ['ink', 'Encre', 'outline', '#d4dae5 #d4dae5 #d4dae5 #d4dae5 #f4949e #ffffff #b3c1d5'],
    ['blueprint', 'Plan technique', 'outline', '#7ebeff #7ebeff #7ebeff #7ebeff #ff9fbb #bedfff #77bdff'],
    ['nord', 'Nord', 'smooth', '#ebcb8b #88c0d0 #b48ead #a3be8c #bf616a #eceff4 #4c566a'],
    ['solar', 'Solarisé', 'smooth', '#d4ab48 #59afbf #b096c2 #a6b75c #e77e69 #fdf6e3 #657b83'],
    ['ocean', 'Océan', 'glass', '#84dec9 #57b6ed #99a6ee #69d6af #ef9fac #def7ff #396e93'],
    ['chrome', 'Chrome', 'metal', '#c5cfdf #a9bdd3 #b6b5ce #b2d0c3 #f18e9d #f7fbff #62718b'],
  ].map(([id, name, style, colors]) => ({ id, name, style, colors: colors.split(' ') }));
  const hover = [['none', 'Aucun'], ['lift', 'Soulèvement'], ['zoom', 'Zoom'], ['glow', 'Halo lumineux'], ['tilt', 'Inclinaison'], ['bounce', 'Rebond']];
  const click = [['none', 'Aucun'], ['press', 'Bouton enfoncé'], ['shrink', 'Réduction'], ['ring', 'Onde lumineuse'], ['flash', 'Éclair']];
  const defaults = { iconTheme: 'retro', iconSize: 16, tabIconSize: 14, sidebarTabIconSize: 14, iconHover: 'none', iconClick: 'press', iconIntensity: 50 };
  const roles = ['gold', 'blue', 'purple', 'green', 'red', 'paper', 'ink'];

  function normalize(value) {
    const number = (key, min, max) => Number.isFinite(Number(value[key])) ? Math.min(max, Math.max(min, Number(value[key]))) : defaults[key];
    return {
      iconTheme: list.some((theme) => theme.id === value.iconTheme) ? value.iconTheme : defaults.iconTheme,
      iconSize: number('iconSize', 8, 42),
      tabIconSize: number('tabIconSize', 8, 42),
      sidebarTabIconSize: number('sidebarTabIconSize', 8, 42),
      iconHover: hover.some(([id]) => id === value.iconHover) ? value.iconHover : defaults.iconHover,
      iconClick: click.some(([id]) => id === value.iconClick) ? value.iconClick : defaults.iconClick,
      iconIntensity: number('iconIntensity', 0, 100),
    };
  }

  function paint(element, id) {
    const theme = list.find((entry) => entry.id === id) || list[0];
    element.dataset.iconStyle = theme.style;
    roles.forEach((role, i) => element.style.setProperty('--icon-' + role, theme.colors[i]));
    element.style.setProperty('--icon-render', ['pixel', 'bevel'].includes(theme.style) ? 'crispEdges' : 'geometricPrecision');
    element.style.setProperty('--icon-join', ['soft', 'smooth', 'glass'].includes(theme.style) ? 'round' : 'miter');
    element.style.setProperty('--icon-fill-opacity', theme.style === 'outline' ? '0' : '1');
    element.style.setProperty('--icon-stroke', theme.style === 'outline' ? '1.6' : '1');
    element.style.setProperty('--icon-filter', theme.style === 'glow' ? `drop-shadow(0 0 3px ${theme.colors[1]}88)` : theme.style === 'metal' ? 'drop-shadow(1px 1px 0 #ffffff70)' : 'none');
    element.style.setProperty('--icon-button-radius', ['soft', 'glass'].includes(theme.style) ? '12px' : theme.style === 'smooth' ? '7px' : '3px');
    element.style.setProperty('--icon-button-shadow', ['pixel', 'bevel', 'metal'].includes(theme.style) ? 'inset 1px 1px 0 #ffffff50, inset -2px -2px 0 #0008' : theme.style === 'glass' ? 'inset 0 1px 0 #ffffff60, 0 3px 8px #0003' : 'none');
  }

  function apply(value) {
    const settings = normalize(value);
    const root = document.documentElement;
    paint(root, settings.iconTheme);
    root.dataset.iconTheme = settings.iconTheme;
    root.dataset.iconHover = settings.iconHover;
    root.dataset.iconClick = settings.iconClick;
    root.style.setProperty('--action-icon-size', settings.iconSize + 'px');
    root.style.setProperty('--tab-icon-size', settings.tabIconSize + 'px');
    root.style.setProperty('--sidebar-tab-icon-size', settings.sidebarTabIconSize + 'px');
    root.style.setProperty('--icon-intensity', settings.iconIntensity / 100);
  }
  return { list, hover, click, defaults, normalize, paint, apply };
})();
