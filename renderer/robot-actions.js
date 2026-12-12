(function () {
  function existing(space, spec) {
    return space.tabs.find((tab) => {
      if (tab.kind !== spec.kind) return false;
      if (spec.kind === 'browser') return (tab.url || tab.spec?.url) === spec.url;
      if (spec.kind === 'service-logs') return Platform.pathKey(tab.root || tab.spec?.root) === Platform.pathKey(spec.root) &&
        (tab.serviceId || tab.spec?.serviceId) === spec.serviceId;
      if (spec.kind === 'terminal') return !tab.attachOnly && Platform.pathKey(tab.cwd) === Platform.pathKey(spec.cwd);
      return Platform.pathKey(tab.root || tab.spec?.root) === Platform.pathKey(spec.root);
    });
  }

  function open(space, spec) {
    const { title, ...rest } = spec;
    let tab;
    if (spec.kind === 'editor') tab = CAI.openFile(space, spec.file);
    else tab = existing(space, spec) || CAI.openTab(space, rest, { title });
    if (!tab) throw new Error('Impossible d’ouvrir cet onglet.');
    if (title) CAI.setTabTitle(tab, title);
    return tab;
  }

  async function apply(space, request) {
    if (request.action === 'open-url') {
      const tab = open(space, { kind: 'browser', url: request.url });
      CAI.revealTab(tab);
      return { tabId: tab.id, url: request.url };
    }
    if (request.action === 'service-logs') {
      const tab = open(space, { kind: 'service-logs', ...request });
      tab.updateLogs?.(request);
      CAI.revealTab(tab);
      return { tabId: tab.id };
    }
    if (request.action !== 'task-layout') throw new Error('Action inconnue.');
    const tabs = request.tabs.map((spec) => open(space, spec));
    CAI.revealTab(tabs[request.activeTab]);
    CAI.save();
    return { name: request.name, tabs: tabs.map((tab) => ({ id: tab.id, kind: tab.kind })) };
  }

  window.RobotActions = { apply };
})();
