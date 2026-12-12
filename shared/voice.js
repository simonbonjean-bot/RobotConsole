(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VoiceText = factory();
})(typeof window === 'object' ? window : globalThis, function () {
  // Phrases que Whisper « invente » sur du silence ou du bruit
  const GHOSTS = [
    /^merci d['’]avoir regard[ée]/i, /^sous-titrage/i, /^sous-titres/i, /^thanks for watching/i, /^thank you\.?$/i,
    /^amara\.org/i, /^\[?(musique|music|silence|applaudissements)\]?\.?$/i, /^\.+$/,
  ];
  // Mots prononcés en fin de phrase pour valider l'envoi (« … lance les tests, envoie »)
  const SUBMIT = /[\s,;.!?…]+(envoie(?:s|z)?(?:[\s-]le)?|envoyer|valide(?:s|z)?|entr[ée]e|send(?: it)?|submit)[\s.!?…]*$/i;

  function clean(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }
  function isGhost(text) {
    const value = clean(text);
    return !value || GHOSTS.some((pattern) => pattern.test(value));
  }
  // → { text, submit } : retire le mot de validation final s'il est présent
  function parse(text, { allowSubmit = true } = {}) {
    let value = clean(text);
    let submit = false;
    if (allowSubmit) {
      const match = value.match(SUBMIT);
      if (match && match.index > 0) { value = value.slice(0, match.index).trim(); submit = true; }
    }
    return { text: value, submit };
  }
  function rms(samples) {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / Math.max(1, samples.length));
  }
  return { clean, isGhost, parse, rms };
});
