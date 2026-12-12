// Messages échangés entre la page et le processus Node. JSON seul perdrait « undefined » (les paramètres
// par défaut recevraient null) et les tampons binaires (audio de la dictée).
(function (root, factory) {
  if (typeof module === 'object') module.exports = factory();
  else root.__codec = factory();
})(this, () => {
  const TYPES = { ArrayBuffer: null, Uint8Array, Int16Array, Float32Array };
  const toBase64 = (bytes) => {
    if (typeof Buffer === 'function') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  const fromBase64 = (text) => {
    const raw = atob(text), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };
  return {
    encode(value) {
      return JSON.stringify(value, function (key, item) {
        const raw = this[key]; // avant toJSON, que Buffer définit
        if (raw === undefined) return { $undefined: 1 };
        if (raw instanceof ArrayBuffer) return { $binary: toBase64(new Uint8Array(raw)), type: 'ArrayBuffer' };
        if (ArrayBuffer.isView(raw)) {
          const type = Object.keys(TYPES).find((name) => TYPES[name] && raw instanceof TYPES[name]) || 'Uint8Array';
          return { $binary: toBase64(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)), type };
        }
        return item;
      });
    },
    decode(text) {
      return JSON.parse(text, (_key, item) => {
        if (!item || typeof item !== 'object') return item;
        if (item.$undefined === 1) return undefined;
        if (typeof item.$binary === 'string' && item.type in TYPES) {
          const bytes = fromBase64(item.$binary);
          if (item.type === 'ArrayBuffer') return bytes.buffer;
          return new TYPES[item.type](bytes.buffer, 0, bytes.byteLength / TYPES[item.type].BYTES_PER_ELEMENT);
        }
        return item;
      });
    },
  };
});
