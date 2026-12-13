# RobotConsole sans Electron (en cours)

Coquille [Tauri 2](https://tauri.app) en Rust autour de l'application actuelle. `main.js`, `preload.js` et
`renderer/` sont partagés avec la version Electron.

```text
fenêtre WebView2  ──IPC Tauri──  coquille Rust  ──entrée/sortie standard──  Node (main.js)
renderer/ + preload.js           src-tauri/                                 host/
```

- `host/electron-shim.js` remplace le module `electron` pour `main.js`.
- `web/bridge.js` remplace `contextBridge` et `ipcRenderer` pour `preload.js`.
- Les dialogues, le presse-papiers, la corbeille et les fenêtres sont gérés en Rust (`src-tauri/src/native.rs`,
  `window.rs`). `main.js` demande les fenêtres ; chaque message indique celle dont il vient.
- Sous Windows, l'en-tête de l'interface remplace la barre de titre (`web/titlebar.js`).

## Essayer

Prérequis : Rust, Node dans le `PATH`, `npm install` à la racine.

```sh
cd tauri/src-tauri
cargo run
```

Les données vont dans `RobotConsole-Tauri`, à côté de celles de la version Electron, qui peut rester ouverte.
Vérification de bout en bout : `cargo build` puis `node tauri/verify.js`.

## Workspace distant

```sh
cargo run -- --remote utilisateur@serveur:/chemin/absolu
```

L'écran de démarrage propose aussi **Workspace distant…** : serveur, dossier (les workspaces déjà connus du
serveur sont suggérés) et, au besoin, création du dossier. Les workspaces distants sont mémorisés
(`remotes.json`), repris dans le menu des workspaces, et s'ouvrent chacun dans leur propre processus.
Vérification : `node server/verify-splash.js`.

Se connecte par `ssh` (clés uniquement) au démon installé sur le serveur (`server/install.sh`). La dictée et
la voix restent sur ce PC (`host/voice.js`) ; le reste s'exécute sur le serveur. Vérification avec un faux
`ssh`, sous Windows : `cargo build` puis `node server/verify-tauri.js`.

## Pas encore porté

- Fenêtres multiples avec un workspace distant (refusées avec un message).
- Onglet navigateur et sa diffusion vers le mobile (approche validée dans `tauri-proto/`).
- Enregistrement chiffré de la clé d'API de l'assistant de prompt.
- Menu du correcteur orthographique propre à l'application (celui de WebView2 reste).
- Installeur, Node embarqué, essais sous Linux et macOS.
