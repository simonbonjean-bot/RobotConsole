# Plan — RobotConsole sur un serveur de développement distant

> Statut : **à faire plus tard**. Rédigé le 2026-12-04.

## Objectif

1. Faire tourner RobotConsole en **démon sans interface** (`robotconsole-server`) sur un petit serveur de dev.
2. Piloter ce serveur **depuis le téléphone via le relais**, même quand le PC est éteint.
3. Ouvrir depuis le RobotConsole de bureau un **workspace distant via SSH** (`ssh://serveur/chemin`), à la manière de VS Code Remote-SSH.
4. **Aucune régression de performance** sur le desktop en usage local.

## Architecture cible

```
                         ┌──────────────── serveur (service systemd) ────────────────┐
Téléphone ──► relais ◄───┤  robotconsole-server (Node, sans Electron)                 │
 (PC éteint OK)          │   - ptyhost : terminaux et robots persistants              │
                         │   - Remote : protocole de l'interface mobile               │
PC RobotConsole ──ssh───►│   - Relay  : connexion sortante vers le relais             │
 (workspace ssh://…)     │   - fichiers / git / recherche / services / tests          │
                         └────────────────────────────────────────────────────────────┘
```

- Le téléphone et le PC voient **les mêmes sessions** (lancer un robot depuis le PC, le suivre depuis le téléphone).
- Le démon ne fait que des **connexions sortantes** vers le relais. SSH n'est accessible que par Tailscale : aucun port ouvert sur Internet.

## Ce qui existe déjà (réutilisable)

| Module | État |
|---|---|
| `main/ptyhost.js` | Processus Node indépendant (`ELECTRON_RUN_AS_NODE=1`), qui garde les shells vivants et rejoue la sortie |
| `main/remote.js` | N'importe pas Electron ; dépendances injectées (`ptyHost`, `getWc`, `workspaces`, `sleep`, `getSpeechHistory`) |
| `main/relay.js` | N'importe pas Electron ; chiffrement de bout en bout, approbation injectée (`approve`) |
| Relais | Gère déjà plusieurs machines par compte (erreur `too_many_devices`) : le serveur sera un appareil de plus |

## Points bloquants à traiter

1. **État des robots lié aux fenêtres** : `Remote` passe par `getWc(wcId)` → `webContents`. Il faut une source de vérité sans fenêtre.
2. **Approbation d'un téléphone** : aujourd'hui `dialog.showMessageBox` sur le PC (`main.js`, construction de `Relay`).
3. **Connexion au relais** : OAuth avec redirection vers `127.0.0.1` et ouverture d'un navigateur ; impossible tel quel sur un serveur sans écran.
4. **Fonctions propres au PC** : `sleep` (mise en veille) et l'historique vocal n'ont pas de sens sur le serveur.

---

## Phase 0 — Préparer le serveur (infra, sans code)

- [ ] VPS de 4 Go de RAM minimum (ex. Hetzner CX22, ~5 €/mois), Debian ou Ubuntu.
- [ ] Node LTS, git, outils de build pour `@lydell/node-pty` (`build-essential`, `python3`).
- [ ] Tailscale sur le serveur et sur le PC ; SSH par clé uniquement, mots de passe désactivés.
- [ ] Claude Code et les autres CLI de robots installés sur le serveur.

## Phase 1 — Mesures de référence (avant toute modification)

- [ ] Script de benchmark local : débit d'un terminal qui affiche beaucoup (ex. `yes | head -n 2000000`), latence de frappe, temps d'ouverture d'un workspace, mémoire du processus principal.
- [ ] Enregistrer les chiffres (à côté de `TODO-PERF.md` / `performance-profile.json`).
- [ ] Ces mesures servent de **garde-fou** : à chaque phase, les chiffres en local ne doivent pas bouger.

## Phase 2 — Sortir l'état des robots des fenêtres

- [ ] Créer un module `shared/` ou `main/` qui tient la liste des robots, sessions et workspaces **en mémoire**, sans dépendre de `webContents`.
- [ ] Le desktop alimente ce module à partir des fenêtres ; `Remote` le lit au lieu d'appeler `getWc`.
- [ ] Écritures disque espacées (debounce) ; diffusion d'état uniquement aux clients abonnés.
- [ ] Non-régression : `scripts/test-remote-terminal.js`, `scripts/test-remote-tabs.js` + benchmark de la phase 1.

## Phase 3 — `robotconsole-server` minimal (téléphone → relais → serveur)

- [ ] Point d'entrée `bin/robotconsole-server.js` (Node pur) : lance ptyhost + `Remote` + `Relay`, avec le store de la phase 2.
- [ ] Workspaces définis par configuration (`~/.robotconsole/server.json` : racines, robots).
- [ ] `approve` → file d'attente + commande `robotconsole-server approve <code>` / `deny <code>` (lancée en SSH).
- [ ] `robotconsole-server login` : connexion au relais. Version 1 : afficher l'URL et faire passer la redirection par `ssh -L <port>:127.0.0.1:<port>`. Plus tard : *device code flow* côté relais.
- [ ] `sleep` / `getSpeechHistory` non fournis (le protocole répond déjà « Indisponible »).
- [ ] Unité systemd (`robotconsole-server.service`, `Restart=always`, utilisateur dédié).
- [ ] **Jalon** : piloter un robot sur le serveur depuis le téléphone, PC éteint.

## Phase 4 — Workspace SSH depuis le desktop : terminaux

- [ ] Couche de transport : `transport.pty`, `transport.fs`, `transport.exec`.
  - **Local** : appel direct aux implémentations actuelles, sans sérialisation ni socket supplémentaire.
  - **SSH** : canal vers le démon (`ssh serveur robotconsole-server attach` en stdio, ou socket Unix redirigée via `ssh -L`).
- [ ] Utiliser le binaire `ssh` du système (réutilise `~/.ssh/config`, l'agent SSH et Tailscale).
- [ ] Module SSH **chargé à la demande** : aucun coût si aucun workspace distant n'est ouvert.
- [ ] Racines de workspace `ssh://hôte/chemin` dans `main/workspace.js` ; badge « distant » dans l'interface.
- [ ] Reconnexion automatique ; les shells survivent (ptyhost côté serveur).
- [ ] **Jalon** : ouvrir un workspace distant et lancer Claude Code dans un terminal du serveur depuis le PC.

## Phase 5 — Fichiers, git et recherche distants

- [ ] Exposer côté démon les opérations de `main/fs-git.js` et `main/file-search.js`.
- [ ] Recherche et parcours de l'arborescence **exécutés sur le serveur** ; seuls les résultats transitent.
- [ ] Surveillance des fichiers côté serveur, avec notifications regroupées (pas de polling depuis le PC).
- [ ] Éditeur : lecture et écriture via `transport.fs`.

## Phase 6 — Services, tests et navigateur

- [ ] `main/services.js` et `main/tests.js` lancent leurs commandes via `transport.exec` sur le serveur (`.robot/services.json`, `.robot/tests.json` lus à distance).
- [ ] Logs de services (`renderer/service-logs-tab.js`) transmis en streaming.
- [ ] Ports : redirection automatique (`ssh -L`) des ports déclarés dans `services.json`, pour que l'onglet navigateur ouvre `localhost:<port>`.
- [ ] Docker et Prisma (`main/docker.js`, `main/prisma.js`) : exécution côté serveur.

## Phase 7 — Installation et mise à jour de l'agent

- [ ] Première connexion : RobotConsole copie la bonne version du démon sur le serveur (`~/.robotconsole/server/<version>`), comme le fait VS Code.
- [ ] Contrôle de version du protocole entre le desktop et le démon ; mise à jour proposée en cas d'écart.
- [ ] Section dans le README (installation, systemd, Tailscale, login relais, approbation).

## Garde-fous de performance (desktop)

- Workspaces locaux : **chemin d'exécution inchangé** (named pipe ptyhost, `fs-git.js` en direct).
- Pas de module, processus ou connexion supplémentaire tant qu'aucun workspace distant n'est ouvert.
- Store des robots en mémoire, écritures disque espacées.
- Benchmark de la phase 1 relancé à la fin de chaque phase ; toute régression bloque la phase.

## Questions ouvertes

- Le démon doit-il aussi exposer `remote.js` en réseau local (via Tailscale) en plus du relais ?
- Un utilisateur Linux par projet, ou un seul utilisateur pour tous les projets ?
- *Device code flow* sur le relais : à faire dans le dépôt `robotconsole-relay`.
- Un seul démon partagé par plusieurs PC ou utilisateurs : hors périmètre pour l'instant.
