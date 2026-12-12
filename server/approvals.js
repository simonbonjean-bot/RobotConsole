// Appairage d'un téléphone sans personne devant le serveur : la demande attend
// « robotconsole-server approve <code> ». Le code est celui affiché sur le téléphone.
const TIMEOUT_MS = 5 * 60 * 1000;
const pending = new Map(); // code sans espace -> { name, code, changed, resolve }

const key = (code) => String(code || '').replace(/\s+/g, '');

function request({ name, code, changed }) {
  return new Promise((resolve) => {
    const id = key(code);
    pending.get(id)?.resolve(false);
    const timer = setTimeout(() => entry.resolve(false), TIMEOUT_MS);
    const entry = {
      name, code, changed: !!changed,
      resolve(ok) {
        clearTimeout(timer);
        if (pending.get(id) === entry) pending.delete(id);
        resolve(ok);
      },
    };
    pending.set(id, entry);
    console.error(`[relay] Appareil « ${name} » en attente, code ${code}${changed ? ' (ATTENTION : appareil connu avec une nouvelle clé)' : ''}. Autoriser : robotconsole-server approve ${id}`);
  });
}

const list = () => [...pending.values()].map(({ name, code, changed }) => ({ name, code, changed }));

function answer(code, ok) {
  const entry = pending.get(key(code));
  if (!entry) return false;
  entry.resolve(ok);
  return true;
}

module.exports = { request, list, answer };
