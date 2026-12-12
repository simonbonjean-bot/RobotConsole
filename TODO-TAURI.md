# Sortie d'Electron : ce qui reste à faire avec Tauri

État au 12 décembre 2026, branche `serveur-distant`. L'interface actuelle démarre sous Tauri avec `main.js` exécuté par Node (voir [tauri/README.md](tauri/README.md)). Vérifié sous Windows seulement, par `node tauri/verify.js` : démarrage, terminal, liste de fichiers, état Git, presse-papiers, sauvegarde, rechargement, barre de titre, workspaces, fenêtres multiples, reprise de la session et fermeture.

Les points marqués **(à vérifier)** sont déduits de la lecture du code, sans essai sous Tauri.

## 1. Indispensable pour un usage quotidien

- [ ] **Déplacement à la souris (à vérifier à la main).** Glisser la fenêtre par l'en-tête, double-clic pour agrandir, redimensionnement par les bords.
- [ ] **Glisser un espace d'une fenêtre à l'autre (à vérifier à la main).** La sortie et le retour d'un espace sont testés, pas le geste à la souris.
- [ ] **Instance unique.** `requestSingleInstanceLock` répond toujours oui : deux instances peuvent écrire dans les mêmes données.
- [ ] **Liens externes (à vérifier).** `window.open` (liens du terminal, des services, de Docker, de Graphify, des aperçus) doit ouvrir le navigateur du système.
- [ ] **Reprise des données.** La version Tauri utilise `RobotConsole-Tauri` et démarre vierge. Prévoir l'import depuis `RobotConsole`, sans que les deux versions écrivent en même temps.

## 2. Fonctions non portées

- [ ] **Onglet navigateur.** Remplacer `<webview>` (`renderer/browser-tab.js`) par un webview Tauri. Masquage derrière les menus validé dans `tauri-proto/` ; à étendre aux dialogues, à la palette, au glisser-déposer et à plusieurs onglets, avec les raccourcis clavier depuis la page.
- [ ] **Rapport Graphify.** `renderer/graphify-tab.js` utilise aussi `<webview>`.
- [ ] **Diffusion du navigateur vers le mobile.** `main/browser-cast.js` repose sur `webContents`.
- [ ] **Clé d'API de l'assistant de prompt.** `safeStorage` est indisponible ; utiliser le coffre du système depuis Rust.
- [ ] **Correcteur orthographique.** Menu de suggestions, ajout au dictionnaire et état des dictionnaires.
- [ ] **Dispositions Windows** au survol du bouton « Agrandir » : absentes avec les boutons dessinés par l'application.
- [ ] **Fenêtres multiples avec un workspace distant**, voir [PLAN-SERVEUR-DISTANT.md](PLAN-SERVEUR-DISTANT.md).
- [ ] **Écran de démarrage** (`renderer/splash.html`), désactivé pour l'instant.
- [ ] **F12 (outils de développement)** et reconnexion du relais au réveil du PC (`powerMonitor`).
- [ ] **« Afficher dans le dossier »** ouvre le dossier sans sélectionner le fichier.

## 3. Jamais essayé sous Tauri

- [ ] Dialogues : choix de dossier et de documents, approbation d'un téléphone, messages d'erreur.
- [ ] Corbeille et ouverture de fichiers avec l'application du système.
- [ ] Dictée vocale (micro, `utilityProcess`, sherpa) et voix des robots.
- [ ] `robot-say`, `robot-open` et les autres commandes `bin/` depuis un terminal intégré.
- [ ] Docker, services, tests, base de données, Graphify, abonnements.
- [ ] Accès à distance et relais depuis un téléphone.
- [ ] Glisser-déposer des onglets et des espaces.
- [ ] Grosses sorties de terminal : débit, mémoire et latence de frappe (le relais passe par deux processus).
- [ ] Mesurer mémoire, CPU et temps de démarrage face à la version Electron.

## 4. Portage du backend en Rust

Objectif : retirer Node, module par module, en gardant les mêmes canaux que `preload.js`.

- [ ] Terminaux : `main/ptyhost.js` et `main/ptyclient.js` (base dans `tauri-proto/src-tauri/src/pty.rs`), avec survie après fermeture et régulation du flux.
- [ ] Fichiers et Git : `main/fs-git.js`, `main/file-search.js`.
- [ ] État et workspaces : `main/state-store.js`, `main/workspace.js`.
- [ ] Services, tests, Docker.
- [ ] Base de données, accès à distance, voix.
- [ ] Décider pour ce qui dépend de Node (Copilot SDK) : processus auxiliaire conservé ou remplacement.

## 5. Distribution

- [ ] Installeur et icône ; `bundle.active` est à `false`.
- [ ] Embarquer Node : il est pris dans le `PATH`.
- [ ] Embarquer l'interface et le backend : ils sont lus dans le dépôt (chemin fixé à la compilation ou `ROBOTCONSOLE_ROOT`).
- [ ] Linux et macOS.
- [ ] Tests automatisés : la suite d'interface actuelle pilote Electron, pas Tauri. Adapter aussi la CI.

## 6. Avant de fusionner dans `main`

- [ ] Fusionner `perf-mesure-animations` (robots au repos), incluse dans `tauri-prototype`, et contrôler à l'écran l'aspect des robots immobiles.
- [ ] Corriger les tests d'interface qui échouent aussi sans ces changements : `test-speech-ui.js`, `test-restore-perf.js`, `test-navigation-ui.js`.
- [ ] Supprimer `tauri-proto/` une fois le terminal et le navigateur repris dans `tauri/`.
