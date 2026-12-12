const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../shared/voice');

test('retire le mot de validation final', () => {
  assert.deepEqual(V.parse('Lance les tests unitaires, envoie'), { text: 'Lance les tests unitaires', submit: true });
  assert.deepEqual(V.parse('Corrige le bug. Valide.'), { text: 'Corrige le bug', submit: true });
  assert.deepEqual(V.parse('fix the bug send it'), { text: 'fix the bug', submit: true });
});
test('ne touche pas au texte sans commande ni quand l’envoi est désactivé', () => {
  assert.deepEqual(V.parse('Je veux envoyer un mail au client'), { text: 'Je veux envoyer un mail au client', submit: false });
  assert.deepEqual(V.parse('Lance les tests, envoie', { allowSubmit: false }), { text: 'Lance les tests, envoie', submit: false });
  assert.deepEqual(V.parse('envoie'), { text: 'envoie', submit: false });
});
test('détecte les hallucinations de silence', () => {
  assert.ok(V.isGhost(''));
  assert.ok(V.isGhost(" Merci d'avoir regardé cette vidéo !"));
  assert.ok(V.isGhost('[Musique]'));
  assert.ok(!V.isGhost('Bonjour robot'));
});
test('rms', () => {
  assert.equal(V.rms(new Float32Array(10)), 0);
  assert.ok(Math.abs(V.rms(new Float32Array(10).fill(0.5)) - 0.5) < 1e-6);
});
