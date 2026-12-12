function webUrl(value) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x20\x7f]/.test(value)) throw new Error('Adresse HTTP ou HTTPS requise.');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Utilisez HTTP ou HTTPS sans identifiants dans l’URL.');
  return url.href;
}

module.exports = { webUrl };
