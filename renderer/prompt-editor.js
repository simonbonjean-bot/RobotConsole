// Éditeur de prompts : les commandes / restent locales, les commandes des CLI restent intactes.
(function () {
  const { h } = UI;
  const api = window.api;
  const editors = new Map();
  let nextId = 0;
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const label = (tag, cls, text) => { const el = h(tag, cls); el.textContent = I18n.t(text); return el; };
  const userLabel = (tag, cls, text) => { const el = h(tag, cls); el.textContent = text; el.setAttribute('data-no-i18n', ''); return el; };
  api.onPromptSpelling((status) => editors.forEach((editor) => editor.spelling(status)));

  function open(tab, opts = {}) {
    const existing = editors.get(tab);
    if (existing && opts.host) existing.close(false);
    else if (existing) { existing.focus(); if (opts.listen) existing.toggleMic(); return; }
    const initial = tab.promptDraft || { text: '', documents: [] };
    let documents = copy(initial.documents);
    let library = { history: [], favorites: [], drafts: [] };
    let listKind = 'history';
    let busy = false;
    let command = null;
    let matches = [];
    let chosen = 0;
    let fileMenu = null;
    let autosaveTimer;
    let loaded = false;
    let revision = 0;
    let savedRevision = -1;
    if (!tab.promptDraftId) {
      tab.promptDraftId = crypto.randomUUID();
      CAI.save();
    }

    const hosted = !!opts.host;
    const overlay = h('div', hosted ? 'prompt-overlay prompt-hosted' : 'overlay prompt-overlay');
    const controller = new AbortController();
    const dialogOptions = { parent: overlay, signal: controller.signal };
    const id = 'prompt-' + (++nextId);
    const card = h('section', 'prompt-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-labelledby', id + '-heading');
    const heading = label('h3', '', 'Rédiger un prompt');
    heading.id = id + '-heading';
    const target = userLabel('div', 'prompt-target', tab.title + ' · ' + tab.space.name);
    const toolbar = h('div', 'prompt-toolbar');
    const body = h('div', 'prompt-body');
    const editor = h('div', 'prompt-main');
    const input = h('textarea', 'set-input prompt-input');
    input.value = initial.text;
    input.maxLength = PromptText.MAX_TEXT;
    input.setAttribute('aria-label', I18n.t('Texte du prompt'));
    input.placeholder = I18n.t('Rédigez ici. Tapez / pour les documents, l’historique et les favoris. Entrée ajoute une ligne ; Ctrl+Entrée envoie.');
    input.spellcheck = Settings.data.promptSpellcheck !== false;
    input.lang = I18n.lang === 'fr' ? 'fr' : 'en-US';
    const commands = h('div', 'prompt-commands');
    commands.hidden = true;
    commands.setAttribute('role', 'listbox');
    commands.id = id + '-commands';
    input.setAttribute('aria-controls', commands.id);
    input.setAttribute('aria-expanded', 'false');
    const documentList = h('div', 'prompt-documents');
    const preview = h('pre', 'prompt-preview');
    preview.hidden = true;
    const count = h('div', 'prompt-count');
    const saveStatus = h('div', 'prompt-hint prompt-save-status');
    saveStatus.setAttribute('role', 'status');
    const hint = label('div', 'prompt-hint', 'Les chemins sont ajoutés au prompt ; le CLI reste responsable de lire les documents. « Contenu texte » inclut le fichier.');
    const error = h('div', 'prompt-error');
    error.setAttribute('role', 'alert');
    const assistantPanel = h('details', 'prompt-assistant');
    assistantPanel.appendChild(label('summary', '', 'Assistant IA'));
    const assistantForm = Settings.promptAssistantForm(perform);
    const assistantStatus = h('div', 'prompt-hint');
    assistantStatus.setAttribute('role', 'status');
    const proposal = h('textarea', 'set-input prompt-proposal');
    proposal.rows = 5;
    proposal.readOnly = true;
    proposal.setAttribute('aria-label', I18n.t('Proposition IA'));
    const proposalBox = h('div', 'prompt-proposal-box');
    proposalBox.hidden = true;
    proposalBox.append(label('strong', '', 'Proposition IA'), proposal,
      button('Appliquer la proposition', async () => {
        await api.savePromptDraft(crypto.randomUUID(), draft());
        input.value = proposal.value;
        proposalBox.hidden = true;
        changed();
        state.focusAfter = input;
      }, 'prompt-apply-proposal'),
      button('Ignorer', () => { proposalBox.hidden = true; }));
    const configureAssistant = button('Configurer dans les paramètres', () => Settings.open('prompt-ai'), 'prompt-open-settings');
    const improve = button('Améliorer avec l’IA', async () => {
      if (!input.value.trim()) throw new Error('Rédigez un prompt ou ajoutez un document');
      if (!await UI.confirm('Envoyer ce texte à l’assistant IA ?',
        'Seul le texte du prompt sera transmis au fournisseur configuré. Les documents ne sont pas envoyés. Cette opération peut consommer votre quota ou des crédits API.',
        { ...dialogOptions, ok: 'Améliorer' })) return;
      assistantStatus.textContent = I18n.t('Reformulation en cours…');
      try {
        const result = await api.improvePrompt(input.value);
        if (state.closed) return;
        proposal.value = result;
        proposalBox.hidden = false;
      } finally { assistantStatus.textContent = ''; }
    }, 'prompt-improve');
    assistantPanel.append(assistantForm.element, assistantStatus, configureAssistant, improve, proposalBox);
    editor.append(input, commands, documentList, preview, count, saveStatus, hint, assistantPanel);

    const aside = h('aside', 'prompt-library');
    const libraryTabs = h('div', 'prompt-library-tabs');
    const filter = h('label', 'prompt-all-workspaces');
    const allWorkspaces = h('input');
    allWorkspaces.type = 'checkbox';
    filter.append(allWorkspaces, label('span', '', 'Tous les workspaces'));
    const librarySearch = h('input', 'set-input prompt-library-search');
    librarySearch.placeholder = I18n.t('Rechercher un prompt');
    librarySearch.setAttribute('aria-label', I18n.t('Rechercher un prompt'));
    const entries = h('div', 'prompt-entries');
    const clear = button('Effacer l’historique', async () => {
      if (!await UI.confirm('Effacer l’historique des prompts ?', allWorkspaces.checked
        ? 'Les prompts de tous les workspaces seront supprimés de l’historique local.'
        : 'Les prompts de ce workspace seront supprimés de l’historique local.', { ...dialogOptions, danger: true, ok: 'Effacer' })) return;
      await api.clearPromptHistory(allWorkspaces.checked);
      await refresh();
    }, 'prompt-clear');
    aside.append(libraryTabs, filter, librarySearch, entries, clear,
      label('div', 'prompt-hint', 'Brouillons, historique et favoris conservés sur cet ordinateur, hors du workspace. Évitez d’y enregistrer des secrets.'));
    body.append(editor, aside);

    const footer = h('div', 'prompt-footer');
    const closeButton = label('button', 'tb-btn prompt-close', 'Fermer');
    closeButton.type = 'button';
    closeButton.addEventListener('click', () => state.close());
    const favorite = button('Enregistrer un favori', () => saveFavorite(draft()), 'prompt-favorite');
    const saveDraft = button('Sauvegarder le brouillon', async () => {
      await persistDraft();
      listKind = 'drafts';
      await refresh();
    }, 'prompt-save-draft');
    const newDraft = button('Nouveau brouillon', async () => {
      await persistDraft();
      tab.promptDraftId = crypto.randomUUID();
      input.value = '';
      documents = [];
      proposalBox.hidden = true;
      renderDocuments();
      changed();
      CAI.save();
      listKind = 'drafts';
      await refresh();
      state.focusAfter = input;
    }, 'prompt-new-draft');
    const insert = button('Insérer sans envoyer', () => transmit(false), 'prompt-insert');
    const send = button('Envoyer au terminal', () => transmit(true), 'primary prompt-send');
    send.title = I18n.t('Envoyer au terminal (Ctrl+Entrée)');
    footer.append(closeButton, newDraft, saveDraft, favorite, insert, send);
    const spelling = h('label', 'prompt-spelling');
    const spellingCheck = h('input');
    spellingCheck.type = 'checkbox';
    spellingCheck.checked = input.spellcheck;
    spellingCheck.addEventListener('change', () => {
      input.spellcheck = spellingCheck.checked;
      Settings.set({ promptSpellcheck: spellingCheck.checked });
      state.spelling(state.spellingInfo);
    });
    spelling.append(spellingCheck, label('span', '', 'Orthographe FR / EN (clic droit)'));
    const spellingStatus = h('div', 'prompt-spelling-status');
    spellingStatus.setAttribute('role', 'status');
    toolbar.append(button('Document…', pickDocuments, 'prompt-add-document'),
      button('Fichiers ouverts', openFiles, 'prompt-open-files'),
      button('Aperçu', async () => {
        preview.textContent = await build();
        preview.hidden = false;
      }, 'prompt-show-preview'), spelling);
    // En-tête : le robot en grand, qui écoute et répond, et le bouton micro
    const hero = h('div', 'prompt-hero');
    const bot = h('div', 'prompt-robot robot');
    try { bot.innerHTML = Robot.generate(tab.space.seed, { legs: true, mic: true, traits: tab.space.traits, context: { tabKind: tab.kind } }).svg; } catch {}
    bot.setAttribute('aria-hidden', 'true');
    const heroText = h('div', 'prompt-hero-text');
    const voiceStatus = h('div', 'prompt-voice-status');
    voiceStatus.setAttribute('role', 'status');
    voiceStatus.setAttribute('aria-live', 'polite');
    const meter = h('div', 'prompt-meter');
    meter.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 14; i++) meter.appendChild(h('i'));
    // Les mots reconnus s'affichent en grand ; Retour arrière retire le dernier
    const live = h('div', 'prompt-stage');
    live.setAttribute('aria-hidden', 'true');
    live.hidden = true;
    const stageWords = h('div', 'stage-words');
    const stageHint = label('div', 'stage-hint', '⌫ ou ← retire le dernier mot · ↓ valide la phrase · Entrée ajoute une ligne · Échap arrête');
    live.append(stageWords, stageHint);
    let shownWords = [];
    const renderWords = (words) => {
      stageWords.replaceChildren(...words.map((word, i) => {
        const el = userLabel('span', 'stage-word' + (i === words.length - 1 ? ' current' : '') + (i >= shownWords.length ? ' pop' : ''), word);
        return el;
      }));
      shownWords = words;
      live.classList.toggle('empty', !words.length);
    };
    const mic = h('button', 'prompt-mic');
    mic.type = 'button';
    mic.innerHTML = '<span class="mic-ico" aria-hidden="true">🎙</span><span class="mic-label"></span>';
    const micLabel = mic.querySelector('.mic-label');
    const tools = h('div', 'prompt-voice-tools');
    for (const [id, icon, text, action, shortcut] of [
      ['voiceEditHome', '⏮', 'Début', 'home'], ['voiceEditUndo', '↶', 'Retour', 'undo'],
      ['voiceEditWord', '⌫', 'Dernier mot', 'word'], ['voiceEditClear', '🗑', 'Tout effacer', 'clear'],
    ]) {
      const b = h('button', 'voice-tool' + (action === 'clear' ? ' danger' : ''));
      b.type = 'button';
      b.dataset.action = action;
      b.innerHTML = `<span aria-hidden="true">${icon}</span><span class="voice-tool-label"></span>`;
      b.querySelector('.voice-tool-label').textContent = I18n.t(text);
      const binding = Shortcuts.bindings(Shortcuts.actions.find((a) => a.id === id), Settings.data.shortcuts)[0];
      b.title = I18n.t(Shortcuts.actions.find((a) => a.id === id).label) + (binding ? ' (' + Shortcuts.format(binding, Platform.isMac) + ')' : '');
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => voiceEdit[action]());
      tools.appendChild(b);
    }
    heroText.append(heading, target, voiceStatus, meter, tools);
    hero.append(bot, heroText, mic);
    const idleStatus = () => I18n.t(Settings.data.voiceMode === 'hold' ? 'Maintenez le micro et parlez-moi.' : 'Clique sur le micro et parle-moi : j’écris pour toi.');
    voiceStatus.textContent = idleStatus();
    micLabel.textContent = I18n.t('Parler');
    mic.title = I18n.t('Parler au robot (Ctrl+Alt+M)');
    // Tout ce qui suit l'en-tête (texte, documents, bibliothèque, envoi) peut être replié
    const rest = h('div', 'prompt-rest');
    rest.append(toolbar, spellingStatus, body, footer);
    const fold = h('button', 'prompt-fold');
    fold.type = 'button';
    fold.innerHTML = '<span class="fold-chevron" aria-hidden="true">▾</span><span class="fold-label"></span><span class="fold-info"></span>';
    const foldLabel = fold.querySelector('.fold-label');
    const foldInfo = fold.querySelector('.fold-info');
    const applyFold = (folded) => {
      rest.hidden = folded;
      fold.classList.toggle('folded', folded);
      fold.setAttribute('aria-expanded', String(!folded));
      foldLabel.textContent = I18n.t(folded ? 'Afficher le prompt, les documents et l’historique' : 'Replier le prompt');
    };
    fold.addEventListener('click', () => { const folded = !rest.hidden; Settings.set({ promptFolded: folded }); applyFold(folded); if (!folded) input.focus(); });
    applyFold(Settings.data.promptFolded === true);
    card.append(hero, live, error, fold, rest);
    overlay.appendChild(card);
    (opts.host || tab.pane).appendChild(overlay);

    // ---------- Voix ----------
    let session = null;
    let voiceTimer;
    const setVoice = (mode, text) => {
      hero.classList.toggle('listening', mode === 'listening');
      CAI.setListening?.(tab.space, mode === 'listening');
      hero.classList.toggle('thinking', mode === 'thinking');
      hero.classList.toggle('heard', mode === 'heard');
      mic.classList.toggle('on', mode === 'listening');
      micLabel.textContent = I18n.t(mode === 'listening' ? 'Stop' : mode === 'thinking' ? '…' : 'Parler');
      mic.setAttribute('aria-pressed', String(mode === 'listening'));
      voiceStatus.textContent = text ?? idleStatus();
      clearTimeout(voiceTimer);
      if (mode === 'heard' || mode === 'idle-note') voiceTimer = setTimeout(() => { if (!session && !state.closed) setVoice('idle'); }, 4500);
      if (mode !== 'listening') meter.style.removeProperty('--lvl');
      if (mode === 'listening') { renderWords([]); live.hidden = false; }
      else if (mode !== 'thinking') live.hidden = true;
    };
    let starting = false;
    let insertChain = Promise.resolve();
    async function micStart() {
      if (session || starting || busy || state.closed) return;
      starting = true;
      error.textContent = '';
      CAI.giveMic?.(tab.space);
      const mode = Settings.data.voiceMode || 'toggle';
      let current;
      try {
        current = await Voice.start({
          owner: tab,
          mode,
          onLevel: (level) => meter.style.setProperty('--lvl', level.toFixed(2)),
          onPartial: (_text, words) => renderWords(words || []),
          onState: (kind, info) => {
            if (kind === 'listening') setVoice('listening', I18n.t('Je t’écoute…'));
            else if (kind === 'thinking') {
              // Arrêt (bouton, Échap ou autre micro) : l'interface quitte l'écoute sans attendre le texte final
              if (current && session === current) { session = null; state.session = null; }
              if (!session) setVoice('thinking', I18n.t('Je réfléchis…'));
            }
            else if (kind === 'downloading') {
              hero.classList.add('thinking');
              voiceStatus.textContent = I18n.t('Je télécharge mes oreilles (une seule fois)… {0} %', String(info.total ? Math.round(info.loaded / info.total * 100) : 0));
            }
          },
        });
      } catch (failure) { setVoice('idle-note', failure.message); error.textContent = failure.message; return; }
      finally { starting = false; }
      session = current;
      state.session = current;
      void current.done.then((result) => {
        if (session === current) { session = null; state.session = null; }
        insertChain = insertChain.then(() => applySegment(current, result)).catch(() => {});
      });
    }
    // Résultat d'une phrase : insertion dans le prompt (dans l'ordre), éventuellement suivie d'un envoi
    async function applySegment(segment, result) {
      const listening = !!session;
      if (state.closed || !result) { if (!state.closed && !listening) setVoice('idle'); return; }
      if (result.error) { if (!listening) setVoice('idle-note', ''); error.textContent = result.error; return; }
      const empty = () => { if (!listening) setVoice('idle-note', I18n.t('Je n’ai rien entendu. Réessaie ?')); };
      if (result.empty) return empty();
      const parsed = VoiceText.parse(result.text, { allowSubmit: Settings.data.voiceSayEnter !== false });
      if (!parsed.text) return empty();
      const before = input.value.slice(0, input.selectionStart);
      const lead = before && !/\s$/.test(before) ? ' ' : '';
      try { insertText(lead + parsed.text + (segment.newline && !parsed.submit ? '\n' : '')); } catch (failure) { error.textContent = I18n.t(failure.message); return; }
      const quote = '« ' + (parsed.text.length > 60 ? '…' + parsed.text.slice(-58) : parsed.text) + ' »';
      if (listening) { voiceStatus.textContent = I18n.t('Je t’écoute…') + ' · ✓ ' + quote; }
      else setVoice('heard', quote);
      if (parsed.submit) await perform(() => transmit(true));
      else if (!listening) input.focus();
    }
    // Entrée pendant la dictée : la phrase en cours est ajoutée au prompt et une nouvelle phrase commence aussitôt
    function commitSegment(newline = true) {
      const current = session;
      if (!current) return false;
      current.newline = newline;
      session = null; state.session = null;
      void current.stop();
      void micStart();
      return true;
    }
    function micStop() { return session?.stop(); }
    function toggleMic() { if (session) void micStop(); else void micStart(); }
    mic.addEventListener('mousedown', (e) => e.preventDefault());
    mic.addEventListener('pointerdown', (e) => { if (Settings.data.voiceMode === 'hold' && e.button === 0) { e.preventDefault(); void micStart(); } });
    const release = () => { if (Settings.data.voiceMode === 'hold' && session) void micStop(); };
    mic.addEventListener('pointerup', release);
    mic.addEventListener('pointerleave', release);
    mic.addEventListener('click', () => { if (Settings.data.voiceMode !== 'hold') toggleMic(); });

    const state = {
      tab, input, closed: false, toggleMic, commitSegment,
      focus() {
        (overlay.querySelector('.dlg-input') || overlay.querySelector('.dlg-actions .primary') || (busy ? closeButton : input)).focus();
      },
      spelling(status) {
        state.spellingInfo = status;
        spellingStatus.textContent = '';
        if (!input.spellcheck || !status || status.native) return;
        const failed = status.languages.filter((item) => item.state === 'failed').map((item) => item.language);
        if (!status.languages.length) spellingStatus.textContent = I18n.t('Dictionnaires FR / EN indisponibles');
        else if (failed.length) spellingStatus.textContent = I18n.t('Dictionnaire indisponible : {0}. Vérifiez votre connexion puis redémarrez l’application.', failed.join(', '));
        else if (status.languages.some((item) => item.state === 'loading')) spellingStatus.textContent = I18n.t('Chargement des dictionnaires orthographiques…');
      },
      close(focus = true) {
        if (state.closed) return;
        tab.promptDraft = draft();
        clearTimeout(autosaveTimer);
        window.removeEventListener('beforeunload', saveFinal);
        if (loaded) void persistDraft().catch((failure) => UI.toast(I18n.t('Brouillon non sauvegardé : {0}', failure.message), { ms: 7000 }));
        state.closed = true;
        session?.cancel();
        CAI.setListening?.(tab.space, false);
        clearTimeout(voiceTimer);
        controller.abort();
        if (fileMenu?.isConnected) UI.closeMenus();
        overlay.remove();
        if (editors.get(tab) === state) editors.delete(tab);
        opts.onClose?.();
        if (hosted) return;
        if (focus && !tab.disposed && CAI.activeSpace === tab.space && tab.space.activeTab === tab) tab.term.focus();
      },
    };
    editors.set(tab, state);
    function draft() { return { text: input.value, documents: copy(documents) }; }
    function changed(save = true) {
      tab.promptDraft = draft();
      revision++;
      preview.hidden = true;
      proposalBox.hidden = true;
      count.textContent = I18n.t('{0} caractères · {1} documents', String(input.value.length), String(documents.length));
      foldInfo.textContent = input.value.trim() ? '· ' + I18n.t('{0} caractères', String(input.value.length)) : '';
      if (save && loaded) {
        saveStatus.textContent = I18n.t('Sauvegarde en attente…');
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => {
          void persistDraft().catch(() => {});
        }, 400);
      }
      updateButtons();
    }
    async function persistDraft() {
      clearTimeout(autosaveTimer);
      if (!loaded || savedRevision === revision) return;
      const currentRevision = revision;
      const value = draft();
      try {
        await api.savePromptDraft(tab.promptDraftId, value);
        savedRevision = currentRevision;
        if (revision === currentRevision) saveStatus.textContent = I18n.t('Brouillon sauvegardé automatiquement');
      } catch (failure) {
        saveStatus.textContent = I18n.t('Brouillon non sauvegardé : {0}', failure.message);
        throw failure;
      }
    }
    function saveFinal() {
      clearTimeout(autosaveTimer);
      if (loaded && savedRevision !== revision && !api.savePromptDraftFinal(tab.promptDraftId, draft())) {
        console.error('Brouillon non sauvegardé');
      }
    }
    window.addEventListener('beforeunload', saveFinal);
    function updateButtons() {
      const empty = !input.value.trim() && !documents.length;
      for (const element of card.querySelectorAll('button, input, textarea, select')) element.disabled = busy;
      closeButton.disabled = false;
      send.disabled = insert.disabled = favorite.disabled = busy || empty;
      saveDraft.disabled = busy || empty;
      improve.disabled = busy || !input.value.trim();
      assistantForm.setBusy(busy);
      card.setAttribute('aria-busy', String(busy));
    }
    async function perform(action) {
      if (busy || state.closed) return;
      const focused = document.activeElement;
      busy = true;
      error.textContent = '';
      updateButtons();
      try { await action(); }
      catch (failure) {
        if (!state.closed) error.textContent = I18n.t(failure.message);
        else UI.toast(failure.message, { ms: 6000 });
      } finally {
        busy = false;
        updateButtons();
        if (!state.closed && CAI.activeSpace === tab.space && tab.space.activeTab === tab &&
            (document.activeElement === document.body || overlay.contains(document.activeElement))) {
          (state.focusAfter || (card.contains(focused) ? focused : input)).focus();
        }
        state.focusAfter = null;
      }
    }
    function button(text, action, cls = '') {
      const element = label('button', 'tb-btn ' + cls, text);
      element.type = 'button';
      element.addEventListener('click', () => { void perform(action); });
      return element;
    }
    async function refresh() {
      const [result, spelling] = await Promise.all([api.listPrompts(), api.promptSpellingStatus()]);
      if (state.closed) return;
      library = result;
      state.spelling(spelling);
      renderLibrary();
    }
    function renderLibrary() {
      entries.replaceChildren();
      filter.hidden = listKind === 'favorites';
      clear.hidden = listKind !== 'history';
      for (const tabButton of libraryTabs.children) tabButton.classList.toggle('active', tabButton.dataset.kind === listKind);
      const query = librarySearch.value.toLocaleLowerCase();
      const workspace = CAI.ws?.root || null;
      const items = library[listKind].filter((entry) =>
        (listKind === 'favorites' || allWorkspaces.checked || Platform.pathKey(entry.workspace) === Platform.pathKey(workspace)) &&
        ((entry.title || '') + ' ' + entry.text + ' ' + entry.documents.map((doc) => doc.path).join(' ')).toLocaleLowerCase().includes(query));
      for (const entry of items) {
        const item = h('article', 'prompt-entry');
        const description = h('div', 'prompt-entry-description');
        description.setAttribute('data-no-i18n', '');
        description.append(userLabel('strong', '', entry.title || entry.text.trim().split('\n')[0].slice(0, 80) || entry.documents[0]?.path),
          userLabel('small', '', new Date(entry.updated || entry.created).toLocaleString() + (entry.workspace ? '\n' + entry.workspace : '')));
        const actions = h('div', 'prompt-entry-actions');
        actions.append(button('Reprendre', async () => {
          const value = PromptText.validate(entry, { allowEmpty: listKind === 'drafts' });
          if ((input.value.trim() || documents.length) && !await UI.confirm('Remplacer le brouillon ?', 'Le brouillon actuel sera remplacé par ce prompt.', { ...dialogOptions, ok: 'Reprendre' })) return;
          if (input.value.trim() || documents.length) await api.savePromptDraft(crypto.randomUUID(), draft());
          input.value = value.text;
          documents = value.documents;
          renderDocuments();
          changed();
          state.focusAfter = input;
        }, 'prompt-reuse'));
        if (listKind === 'history') actions.append(button('Favori', () => saveFavorite(entry)));
        actions.append(button('Supprimer', async () => {
          if (!await UI.confirm('Supprimer ce prompt ?', 'Cette suppression est définitive.', { ...dialogOptions, danger: true, ok: 'Supprimer' })) return;
          await api.removePrompt(listKind, entry.id);
          if (listKind === 'drafts' && entry.id === tab.promptDraftId) {
            tab.promptDraftId = crypto.randomUUID();
            CAI.save();
          }
          await refresh();
        }, 'prompt-remove'));
        item.append(description, actions);
        entries.appendChild(item);
      }
      if (!items.length) entries.appendChild(label('div', 'prompt-hint', 'Aucun prompt dans cette liste.'));
    }
    async function saveFavorite(value) {
      PromptText.validate(value);
      const title = await UI.dialog({ ...dialogOptions, title: 'Nom du favori', input: true,
        value: value.title || value.text.trim().split('\n')[0].slice(0, 80) || 'Document', ok: 'Enregistrer' });
      if (title === null || state.closed) return;
      if (!title.trim()) throw new Error('Donnez un nom au favori');
      await api.addPrompt('favorites', { ...value, title });
      listKind = 'favorites';
      await refresh();
      state.focusAfter = input;
    }
    function renderDocuments() {
      documentList.replaceChildren();
      for (const document of documents) {
        const row = h('div', 'prompt-document');
        const path = userLabel('span', 'prompt-document-path', document.path);
        path.title = document.path;
        const mode = h('select', 'set-input prompt-document-mode');
        mode.setAttribute('aria-label', I18n.t('Mode de référence du document'));
        for (const [value, text] of [['path', 'Chemin uniquement'], ['content', 'Contenu texte']]) {
          const option = label('option', '', text);
          option.value = value;
          mode.appendChild(option);
        }
        mode.value = document.mode;
        mode.addEventListener('change', () => { document.mode = mode.value; changed(); });
        const remove = button('Retirer', () => {
          documents = documents.filter((item) => item !== document);
          renderDocuments();
          changed();
        }, 'prompt-document-remove');
        row.append(path, mode, remove);
        documentList.appendChild(row);
      }
    }
    function addDocuments(paths) {
      const additions = paths.filter((path, index) => !documents.some((doc) => Platform.pathKey(doc.path) === Platform.pathKey(path)) &&
        paths.findIndex((other) => Platform.pathKey(other) === Platform.pathKey(path)) === index);
      if (documents.length + additions.length > PromptText.MAX_DOCUMENTS) throw new Error('Maximum 20 documents par prompt');
      documents.push(...additions.map((path) => ({ path, mode: 'path' })));
      renderDocuments();
      changed();
    }
    async function pickDocuments() {
      const paths = await api.pickPromptDocuments(tab.cwd || CAI.ws?.root);
      if (!state.closed) addDocuments(paths);
      state.focusAfter = input;
    }
    function openFiles() {
      const files = [...new Set(CAI.spaces.flatMap((space) => space.tabs.filter((item) => item.kind === 'editor' && (item.file || item.spec?.file)).map((item) => item.file || item.spec.file)))];
      fileMenu = UI.menu(files.length ? files.map((path) => ({
        label: path, action: () => { void perform(() => addDocuments([path])); },
      })) : [{ label: 'Aucun fichier ouvert', disabled: true }], toolbar.querySelector('.prompt-open-files'));
    }
    async function build() {
      return PromptText.build(draft(), (path) => api.readPromptDocument(path));
    }
    async function transmit(submit) {
      const value = draft();
      const text = await build();
      if (state.closed || !await TabKinds.terminal.inject(tab, text, submit, dialogOptions)) return;
      if (!state.closed) {
        input.value = '';
        documents = [];
        changed();
      }
      try { await api.addPrompt('history', value); }
      catch (failure) { UI.toast(I18n.t('Texte inséré, mais historique non enregistré : {0}', failure.message), { ms: 7000 }); }
      if (state.closed) UI.toast(I18n.t(submit ? 'Texte envoyé au terminal' : 'Texte inséré dans le terminal'));
      else state.close();
    }
    function insertText(text) {
      if (input.value.length + text.length > PromptText.MAX_TEXT) throw new Error('Prompt trop long (maximum 64 Ko)');
      input.focus();
      if (!document.execCommand('insertText', false, text)) { input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end'); changed(); }
      state.focusAfter = input;
    }
    // Édition « à la voix » : tout passe par execCommand pour que « revenir en arrière » fonctionne
    function removeRange(start, end) {
      if (start >= end) return false;
      input.focus();
      input.setSelectionRange(start, end);
      if (!document.execCommand('delete')) { input.setRangeText('', start, end, 'end'); changed(); }
      return true;
    }
    const voiceEdit = {
      word() {
        const caret = input.selectionStart;
        const start = input.value.slice(0, caret).search(/\S+\s*$/);
        if (start < 0) return;
        removeRange(input.selectionEnd > caret ? caret : start, input.selectionEnd > caret ? input.selectionEnd : caret);
      },
      clear() {
        if (!input.value) return;
        removeRange(0, input.value.length);
        setVoice('idle-note', I18n.t('Tout effacé. Alt+Z pour revenir en arrière.'));
      },
      undo() { input.focus(); document.execCommand('undo'); },
      home() { input.focus(); input.setSelectionRange(0, 0); input.scrollTop = 0; },
    };
    const options = [
      { name: 'fichier', text: 'Référencer des documents', run: pickDocuments },
      { name: 'selection', text: 'Insérer la sélection du terminal', run: () => {
        const text = tab.term.getSelection();
        if (!text) throw new Error('Aucun texte sélectionné dans le terminal');
        insertText(text);
      } },
      { name: 'dossier', text: 'Insérer le dossier de départ', run: () => {
        const root = tab.cwd || CAI.ws?.root;
        if (!root) throw new Error('Aucun dossier de départ disponible');
        insertText(root);
      } },
      { name: 'historique', text: 'Consulter l’historique', run: async () => { listKind = 'history'; await refresh(); state.focusAfter = librarySearch; } },
      { name: 'brouillons', text: 'Consulter les brouillons', run: async () => { listKind = 'drafts'; await refresh(); state.focusAfter = librarySearch; } },
      { name: 'favoris', text: 'Consulter les favoris', run: async () => { listKind = 'favorites'; await refresh(); state.focusAfter = librarySearch; } },
      { name: 'favori', text: 'Enregistrer un favori', run: () => saveFavorite(draft()) },
    ];
    function hideCommands() {
      command = null;
      commands.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function renderCommands() {
      command = PromptText.commandAt(input.value, input.selectionStart, input.selectionEnd);
      matches = command ? options.filter((option) => option.name.startsWith(command.query)) : [];
      chosen = 0;
      commands.replaceChildren();
      if (!matches.length) { hideCommands(); return; }
      commands.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      matches.forEach((option, index) => {
        const item = h('button', 'prompt-command');
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.id = id + '-command-' + index;
        const name = label('b', '', '/' + option.name);
        name.setAttribute('data-no-i18n', '');
        item.append(name, label('span', '', option.text));
        item.addEventListener('mousedown', (event) => event.preventDefault());
        item.addEventListener('click', () => { chosen = index; void perform(chooseCommand); });
        commands.appendChild(item);
      });
      markCommand();
    }
    function markCommand() {
      [...commands.children].forEach((item, index) => item.setAttribute('aria-selected', String(index === chosen)));
      input.setAttribute('aria-activedescendant', commands.children[chosen].id);
    }
    function chooseCommand() {
      if (!command) return;
      const option = matches[chosen];
      input.setRangeText('', command.start, command.end, 'end');
      hideCommands();
      changed();
      return option.run();
    }
    input.addEventListener('input', () => { changed(); renderCommands(); });
    input.addEventListener('click', renderCommands);
    input.addEventListener('keyup', (event) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) renderCommands(); });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (!commands.hidden && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key) && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') hideCommands();
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          chosen = (chosen + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
          markCommand();
        } else void perform(chooseCommand);
      }
    });
    card.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.isComposing) return;
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      // Pendant l'écoute : ⌫ / ← retirent un mot, ↓ valide la phrase, Échap arrête sans fermer
      if (session && plain && (event.key === 'Backspace' || event.key === 'ArrowLeft') && session.words().length) {
        event.preventDefault();
        session.removeLast();
        return;
      }
      if (session && plain && event.key === 'ArrowDown' && commands.hidden && session.words().length) {
        event.preventDefault();
        commitSegment(false);
        return;
      }
      if ((session?.active || starting) && plain && event.key === 'Escape') {
        event.preventDefault();
        Voice.stop();
        return;
      }
      if (session && event.key === 'Enter' && plain && commands.hidden) {
        event.preventDefault();
        commitSegment();
        return;
      }
      const shortcut = Shortcuts.match(event, Settings.data.shortcuts, Platform.isMac);
      const editActions = { voiceEditWord: 'word', voiceEditClear: 'clear', voiceEditUndo: 'undo', voiceEditHome: 'home' };
      if (shortcut === 'voice') {
        event.preventDefault();
        toggleMic();
      } else if (editActions[shortcut]) {
        event.preventDefault();
        voiceEdit[editActions[shortcut]]();
      } else if (Platform.primary(event) && !event.shiftKey && !event.altKey && event.key === 'Enter') {
        event.preventDefault();
        if (!send.disabled) void perform(() => transmit(true));
      } else if (event.key === 'Escape') {
        event.preventDefault();
        state.close();
      }
    });
    allWorkspaces.addEventListener('change', renderLibrary);
    librarySearch.addEventListener('input', renderLibrary);
    for (const [kind, text] of [['drafts', 'Brouillons'], ['history', 'Historique'], ['favorites', 'Favoris']]) {
      const element = button(text, async () => { listKind = kind; await refresh(); });
      element.dataset.kind = kind;
      libraryTabs.appendChild(element);
    }
    renderDocuments();
    changed(false);
    input.focus();
    if (opts.listen) setTimeout(() => { if (!state.closed) void micStart(); }, 60);
    void perform(async () => {
      await refresh();
      const saved = library.drafts.find((entry) => entry.id === tab.promptDraftId);
      if (!tab.promptDraft.text && !tab.promptDraft.documents.length && saved) {
        const value = PromptText.validate(saved, { allowEmpty: true });
        input.value = value.text;
        documents = value.documents;
        renderDocuments();
        changed(false);
      }
      if (state.closed) return;
      loaded = true;
      await persistDraft();
      await assistantForm.load();
    });
  }

  window.PromptEditor = {
    open,
    focusFor(tab) {
      const editor = editors.get(tab);
      if (!editor) return false;
      editor.focus();
      return true;
    },
    closeFor: (tab) => editors.get(tab)?.close(false),
  };
})();
