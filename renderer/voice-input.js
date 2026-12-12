// RobotConsole — « parler au robot » : capture du micro, transcription Whisper locale, insertion dans l'onglet.
(function () {
  const api = window.api;
  const RATE = 16000;
  const WORKLET = `class R extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c)this.port.postMessage(c.slice());return true}}registerProcessor('rc-rec',R)`;
  const t = (s, ...a) => (window.I18n ? I18n.t(s, ...a) : s);
  const cfg = () => Settings.data;

  // Un seul micro actif à la fois : démarrer une écoute arrête la précédente, où qu'elle soit.
  let active = null, activeOwner = null, generation = 0;
  function stopActive() {
    generation++; // annule aussi une écoute encore en cours de démarrage
    const session = active;
    active = null; activeOwner = null;
    if (session) void session.stop();
  }
  async function start(options = {}) {
    stopActive();
    const mine = generation;
    activeOwner = options.owner || null;
    let session;
    try { session = await record(options); }
    catch (error) { if (mine === generation) activeOwner = null; throw error; }
    if (mine !== generation) { session.cancel(); return session; }
    active = session;
    void session.done.then(() => { if (active === session) { active = null; activeOwner = null; } });
    return session;
  }

  // Session d'enregistrement. mode : toggle | hold | auto (s'arrête au silence)
  // callbacks : onState('listening'|'thinking'|'downloading', info), onLevel(0..1)
  async function record({ mode = cfg().voiceMode || 'toggle', onState = () => {}, onLevel = () => {}, onPartial = null } = {}) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(t('Micro indisponible dans cette fenêtre.'));
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { throw new Error(t('Accès au micro refusé ou micro introuvable. Vérifiez les réglages de confidentialité du système.')); }
    const ctx = new AudioContext({ sampleRate: RATE });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'rc-rec');
    source.connect(node);

    const chunks = [];
    let samples = 0, peak = 0, spokeAt = 0, lastVoice = 0, finished = false, cancelled = false;
    const startedAt = performance.now();
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    let sid = 0, streamReady = null, pending = [], partialTimer = null;
    const join = (list) => { const all = new Float32Array(list.reduce((n, c) => n + c.length, 0)); let o = 0; for (const c of list) { all.set(c, o); o += c.length; } return all; };
    const flush = () => { if (sid && pending.length) api.sttStreamChunk(sid, join(pending).buffer); pending = []; };
    // Le moteur ne doit jamais bloquer l'interface : au-delà du délai, on abandonne l'attente.
    const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
    node.port.onmessage = (e) => {
      if (finished) return;
      const chunk = e.data;
      chunks.push(chunk); samples += chunk.length;
      if (sid) { pending.push(chunk); if (pending.length >= 12) flush(); } // envois par ~100 ms
      const level = VoiceText.rms(chunk);
      peak = Math.max(peak, level);
      onLevel(Math.min(1, level * 9));
      const now = performance.now();
      if (level > 0.02) { if (!spokeAt) spokeAt = now; lastVoice = now; }
      if (mode === 'auto') {
        if (spokeAt && now - lastVoice > 1400) stop();
        else if (!spokeAt && now - startedAt > 9000) cancel();
      }
      if (samples > RATE * 110) stop();
    };
    onState('listening');
    // Aperçu en direct : on retranscrit périodiquement ce qui a déjà été dit (un seul calcul à la fois)
    // Mots reconnus en direct. « Retour arrière » retire le dernier mot : ce qui est retiré ne revient pas
    // quand une transcription plus récente arrive (on ne garde que les mots situés après le point de retrait).
    const wordsOf = (t) => VoiceText.clean(t).split(' ').filter(Boolean);
    let hw = [], prefix = [], skip = 0, edited = false;
    const display = () => prefix.concat(hw.slice(skip));
    const emit = () => { const w = display(); if (onPartial) onPartial(w.join(' '), w); };
    function removeLast() {
      const w = display();
      if (!w.length || finished) return false;
      w.pop();
      prefix = w; skip = hw.length; edited = true;
      emit();
      return true;
    }
    let partialBusy = false, partialAt = 0;
    const offProgress = api.onSttProgress((loaded, total) => { if (!finished || finalStage) onState('downloading', { loaded, total }); });
    let finalStage = false;
    const snapshot = () => {
      const pcm = new Float32Array(samples);
      let o = 0; for (const c of chunks) { pcm.set(c, o); o += c.length; }
      return pcm;
    };
    // Moteur temps réel (sherpa-onnx) : le texte arrive mot à mot ; Whisper reste le repli (autres langues, erreur).
    const language = cfg().voiceLanguage || 'fr';
    const offPartial = api.onSttPartial((text) => { if (!finished && sid && !VoiceText.isGhost(VoiceText.clean(text))) { hw = wordsOf(VoiceText.clean(text)); skip = Math.min(skip, hw.length); emit(); } });
    if (await api.sttStreamSupports(language).catch(() => false)) {
      streamReady = api.sttStreamOpen(language).then((id) => {
        sid = id;
        pending = chunks.slice(); // ce qui a été dit pendant le chargement
        flush();
      }).catch(() => { sid = 0; });
    }
    partialTimer = onPartial && !streamReady ? setInterval(async () => {
      if (finished || partialBusy || !spokeAt || samples < RATE * 0.8 || samples === partialAt) return;
      partialBusy = true; partialAt = samples;
      try {
        const raw = await api.sttTranscribe(snapshot().buffer, { model: cfg().voiceModel || 'base', language: cfg().voiceLanguage || 'fr' });
        const text = VoiceText.clean(raw);
        if (!finished && !VoiceText.isGhost(text)) { hw = wordsOf(text); skip = Math.min(skip, hw.length); emit(); }
      } catch {} finally { partialBusy = false; }
    }, 1200) : null;

    function release() {
      finished = true;
      clearInterval(partialTimer);
      offPartial();
      node.port.onmessage = null;
      try { source.disconnect(); node.disconnect(); } catch {}
      stream.getTracks().forEach((track) => track.stop());
      ctx.close().catch(() => {});
    }
    function cancel() {
      cancelled = true;
      if (!finished) release();
      offProgress(); finish(null); // aussi pendant le traitement : la fenêtre doit toujours pouvoir se fermer
      streamReady?.then(() => sid && api.sttStreamClose(sid)).catch(() => {});
    }
    async function stop() {
      if (finished) return done;
      release();
      if (cancelled) return done;
      if (peak < 0.012 || samples < RATE * 0.4) { offProgress(); finish({ text: '', empty: true }); streamReady?.then(() => sid && api.sttStreamClose(sid)).catch(() => {}); return done; }
      const pcm = snapshot();
      finalStage = true;
      onState('thinking');
      try {
        let raw = null;
        if (streamReady) {
          await within(streamReady, 20000); // premier chargement du modèle : ~10 s
          if (sid) {
            flush();
            raw = await within(api.sttStreamClose(sid).catch(() => null), 4000);
            sid = 0;
          }
          if (raw === null && hw.length) raw = hw.join(' ');
        }
        if (cancelled) return done;
        if (raw === null) raw = await api.sttTranscribe(pcm.buffer, { model: cfg().voiceModel || 'base', language: cfg().voiceLanguage || 'fr' });
        let text = VoiceText.clean(raw);
        if (edited) text = prefix.concat(wordsOf(text).slice(skip)).join(' ');
        finish(VoiceText.isGhost(text) ? { text: '', empty: true } : { text });
      } catch (error) {
        finish({ error: error.message });
      } finally { offProgress(); }
      return done;
    }
    return { stop, cancel, done, removeLast, words: display, get active() { return !finished; } };
  }

  // Insère du texte dans la cible adaptée au type d'onglet. Retourne une description de ce qui a été fait.
  async function insert(tab, text, submit = false) {
    const el = document.activeElement;
    const field = el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|)$/.test(el.type))) && !el.readOnly && !el.disabled && !el.closest('.xterm, .monaco-editor');
    if (field) {
      el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return t('Texte inséré dans le champ');
    }
    if (tab?.kind === 'terminal') {
      await TabKinds.terminal.inject(tab, text, submit);
      return t(submit ? 'Texte envoyé au terminal' : 'Texte inséré dans le terminal');
    }
    if (tab?.kind === 'editor' && TabKinds.editor.insertText?.(tab, text)) return t('Texte inséré dans l’éditeur');
    if (tab?.kind === 'browser' && tab.browser) {
      try {
        tab.browser.focus();
        await tab.browser.executeJavaScript(`document.execCommand('insertText', false, ${JSON.stringify(text)})`);
        return t('Texte inséré dans la page');
      } catch {}
    }
    api.writeClipboard(text);
    return t('Texte copié dans le presse-papiers (aucun champ de saisie dans cet onglet)');
  }

  window.Voice = { start, insert, stop: stopActive, get owner() { return activeOwner; } };
})();
