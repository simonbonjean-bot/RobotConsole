// RobotConsole — densité de l'interface et apparence des boutons (bordure, rayon, espacements, taille, style)
window.UiDensity = (() => {
  // Chaque préréglage est un ensemble complet de valeurs ; les curseurs modifient ensuite chaque valeur
  const presets = [
    ['comfortable', 'Confortable', 'Boutons larges, beaucoup d’air', { btnPadX: 14, btnPadY: 7, btnBorder: 1, btnRadius: 10, btnFont: 14, uiGap: 10, actionBox: 48, iconBox: 30, tabH: 38, headH: 54, pad: 18, barH: 66 }],
    ['normal', 'Normale', 'Apparence d’origine', { btnPadX: 10, btnPadY: 4, btnBorder: 1, btnRadius: 7, btnFont: 13, uiGap: 6, actionBox: 44, iconBox: 26, tabH: 34, headH: 48, pad: 14, barH: 62 }],
    ['compact', 'Compacte', 'Boutons resserrés, plus de place pour le travail', { btnPadX: 8, btnPadY: 3, btnBorder: 1, btnRadius: 5, btnFont: 12, uiGap: 4, actionBox: 30, iconBox: 22, tabH: 28, headH: 36, pad: 8, barH: 48 }],
    ['ultra', 'Ultra-compacte', 'Minimum d’espace perdu : tout est serré', { btnPadX: 6, btnPadY: 1, btnBorder: 1, btnRadius: 3, btnFont: 11, uiGap: 2, actionBox: 24, iconBox: 20, tabH: 24, headH: 30, pad: 4, barH: 40 }],
  ].map(([id, name, hint, values]) => ({ id, name, hint, values }));
  const styles = [
    ['solid', 'Plein (fond + bordure)'], ['outline', 'Contour seul'], ['soft', 'Doux (fond sans bordure)'],
    ['flat', 'Plat (sans fond)'], ['raised', 'Relief (ombre)'],
  ];
  // [clé, min, max, pas, unité]
  const ranges = {
    btnPadX: [0, 24, 1], btnPadY: [0, 14, 1], btnBorder: [0, 4, 1], btnRadius: [0, 24, 1], btnFont: [10, 16, 1],
    uiGap: [0, 14, 1], actionBox: [20, 56, 2], iconBox: [16, 36, 2], tabH: [20, 44, 1], headH: [26, 64, 2], pad: [2, 24, 1], barH: [36, 72, 2],
  };
  const defaults = { densityPreset: 'normal', btnStyle: 'solid', ...presets[1].values };
  const clamp = (value, [min, max], fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  function normalize(value) {
    const out = { btnStyle: styles.some(([id]) => id === value.btnStyle) ? value.btnStyle : defaults.btnStyle };
    for (const [key, [min, max]] of Object.entries(ranges)) out[key] = clamp(value[key], [min, max], defaults[key]);
    // Le préréglage est déduit des valeurs : modifier un curseur bascule sur « Personnalisée »
    out.densityPreset = presets.find((p) => Object.entries(p.values).every(([k, v]) => out[k] === v))?.id || 'custom';
    return out;
  }
  const VARS = { btnPadX: '--btn-px', btnPadY: '--btn-py', btnBorder: '--btn-bw', btnRadius: '--btn-r', btnFont: '--btn-fs', uiGap: '--ui-gap', actionBox: '--act-box', iconBox: '--icon-box', tabH: '--tab-h', headH: '--head-h', pad: '--pad', barH: '--bar-h' };
  function apply(value) {
    const s = normalize(value);
    const root = document.documentElement;
    for (const [key, name] of Object.entries(VARS)) root.style.setProperty(name, `${s[key]}px`);
    root.style.setProperty('--bar-zoom', Math.min(1, s.barH / 62).toFixed(3));
    root.dataset.btnStyle = s.btnStyle;
    root.dataset.density = s.densityPreset;
  }
  return { presets, styles, ranges, defaults, normalize, apply };
})();
