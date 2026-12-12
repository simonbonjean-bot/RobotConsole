# RobotConsole sur un serveur de développement

> Remplace le plan du 2026-12-04 (démon léger et portage de chaque fonction).

## Principe

Le serveur exécute l'application complète sans écran : `main.js` sous Node (shim de `tauri/host/`) et
l'interface dans un Chromium headless. Une seule interface pilote un workspace à la fois ; le PC connecté
par SSH prend la place de la page headless, et la rend en se déconnectant (ou après 35 s de silence).
Les terminaux restent dans `main/ptyhost.js`.

| Fichier | Rôle |
|---|---|
| `server/daemon.js`, `server/cli.js` | démon et commande `robotconsole-server` |
| `server/web.js`, `server/headless.js` | page servie sur 127.0.0.1, pilotage du navigateur |
| `tauri/host/core.js` | partie commune avec le backend local de Tauri |
| `tauri/src-tauri/src/remote.rs` | connexion SSH, tunnel du retour OAuth |

## Fait

- Démon, relais, approbation en ligne de commande, installation systemd.
- `--remote hôte:/chemin` dans Tauri : passation, sélecteur de chemin, reconnexion, dictée locale.
- Vérifications : `node server/verify.js` et `node server/verify-tauri.js` (sous Windows).

## Reste à faire

- [ ] Essai sur un vrai Linux (installation, Chromium, systemd), puis relais et téléphone réels.
- [ ] Mesurer la mémoire du navigateur headless.
- [ ] Fenêtres multiples dans Tauri : plusieurs workspaces (locaux et distants) à la fois, entrée
      « Ouvrir un workspace distant… » dans l'interface, badge « distant ».
- [ ] Après une passation, redemander les aperçus qu'un téléphone regardait (hors terminaux).
- [ ] Onglet navigateur : diffusion vers le téléphone et redirection des ports `localhost`.
