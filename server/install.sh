#!/bin/sh
# Installe le démon RobotConsole pour l'utilisateur courant, sur un serveur Linux (Debian, Ubuntu).
# Usage, depuis le dépôt cloné sur le serveur : sh server/install.sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fail() { echo "Erreur : $*" >&2; exit 1; }
quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

[ "$(id -u)" -ne 0 ] || fail "ne pas installer en root : les robots auraient tous les droits sur la machine."
command -v node >/dev/null || fail "Node 22 ou plus récent est requis."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail "Node 22 ou plus récent est requis."
command -v git >/dev/null || fail "git est requis."
command -v google-chrome >/dev/null || command -v chromium >/dev/null || command -v chromium-browser >/dev/null \
  || [ -n "${ROBOTCONSOLE_BROWSER:-}" ] || fail "installez chromium (ou google-chrome), ou définissez ROBOTCONSOLE_BROWSER."
command -v claude >/dev/null || echo "Attention : la commande « claude » est absente du PATH."

node_bin=$(command -v node)
# La dictée tourne sur le PC : inutile de télécharger les bibliothèques CUDA d'onnxruntime.
(cd "$root" && ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=dev --no-audit --no-fund)

# Un script plutôt qu'un lien : « ssh serveur commande » n'a souvent pas node dans son PATH.
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\nexec %s %s "$@"\n' "$(quote "$node_bin")" "$(quote "$root/server/cli.js")" > "$HOME/.local/bin/robotconsole-server"
chmod 755 "$HOME/.local/bin/robotconsole-server"

unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/robotconsole.service"
mkdir -p "$(dirname "$unit")"
# KillMode=process : le service des terminaux (donc Claude) survit à un redémarrage du démon.
cat > "$unit" <<EOF
[Unit]
Description=RobotConsole (serveur)
After=network-online.target

[Service]
ExecStart="$node_bin" "$root/server/cli.js" start
WorkingDirectory=%h
Environment=LANG=C.UTF-8
Environment="PATH=$PATH"
Restart=on-failure
RestartSec=5
KillMode=process
PrivateTmp=no

[Install]
WantedBy=default.target
EOF

if command -v systemctl >/dev/null && systemctl --user daemon-reload 2>/dev/null; then
  systemctl --user enable --now robotconsole.service
  # Sans « linger », le démon s'arrêterait à la déconnexion SSH.
  loginctl enable-linger "$(id -un)" 2>/dev/null \
    || echo "À faire une fois : sudo loginctl enable-linger $(id -un)"
else
  echo "systemd (utilisateur) indisponible : lancez « robotconsole-server start » vous-même."
fi

echo "Installé. Ajoutez un workspace : robotconsole-server add <dossier>"
