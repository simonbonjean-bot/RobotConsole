const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../renderer/density.js');
const { UiDensity } = global.window;

test('chaque préréglage est reconnu et complet', () => {
  for (const preset of UiDensity.presets) {
    const out = UiDensity.normalize({ ...UiDensity.defaults, ...preset.values });
    assert.equal(out.densityPreset, preset.id);
    for (const key of Object.keys(UiDensity.ranges)) assert.equal(typeof preset.values[key], 'number', `${preset.id}.${key}`);
  }
});
test('modifier une valeur bascule sur « custom » et les valeurs sont bornées', () => {
  const out = UiDensity.normalize({ ...UiDensity.defaults, btnBorder: 99, btnRadius: -5, btnStyle: 'inconnu', btnPadX: 'abc' });
  assert.equal(out.densityPreset, 'custom');
  assert.equal(out.btnBorder, UiDensity.ranges.btnBorder[1]);
  assert.equal(out.btnRadius, UiDensity.ranges.btnRadius[0]);
  assert.equal(out.btnStyle, 'solid');
  assert.equal(out.btnPadX, UiDensity.defaults.btnPadX);
});
test('les préréglages sont de plus en plus compacts', () => {
  const sizes = ['comfortable', 'normal', 'compact', 'ultra'].map((id) => UiDensity.presets.find((p) => p.id === id).values);
  for (const key of ['actionBox', 'tabH', 'headH', 'pad', 'barH', 'btnPadY']) {
    for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i][key] <= sizes[i - 1][key], key);
  }
});
