(function () {
  const { h } = UI;
  const LogsTab = {
    icon: '▤',
    defaultTitle: (spec) => `Logs - ${spec.name || spec.serviceId}`,
    mount(tab, spec) {
      tab.root = spec.root;
      tab.serviceId = spec.serviceId;
      tab.lines = spec.lines || 200;
      tab.pane.classList.add('tool-pane');
      const bar = h('div', 'tool-bar');
      const label = h('span', 'tool-badge');
      const reload = h('button', 'tb-btn small', 'Recharger');
      const output = h('pre');
      output.style.cssText = 'flex:1;overflow:auto;margin:0;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text';
      output.setAttribute('data-no-i18n', '');
      bar.append(label, reload);
      tab.pane.append(bar, output);
      tab.updateLogs = (logs) => {
        tab.logs = logs;
        tab.lines = logs.lines;
        label.textContent = `${logs.name} - ${logs.state}`;
        output.textContent = logs.text;
      };
      const refresh = async () => {
        reload.disabled = true;
        try { tab.updateLogs(await window.api.robotServiceLogs(tab.root, tab.serviceId, tab.lines)); }
        catch (error) { UI.toast(error.message, { kind: 'error' }); output.textContent = error.message; }
        finally { reload.disabled = false; }
      };
      reload.addEventListener('click', refresh);
      if (typeof spec.text === 'string') tab.updateLogs(spec); else void refresh();
    },
    activate() {},
    resize() {},
    focus() {},
    dispose(tab) { tab.updateLogs = null; },
    serialize: (tab) => ({ root: tab.root, serviceId: tab.serviceId, lines: tab.lines }),
    remoteSnapshot: (tab) => ({ summary: tab.logs?.name || tab.serviceId, text: tab.logs?.text || '', textTitle: 'Logs', sections: [] }),
  };
  (window.TabKinds = window.TabKinds || {})['service-logs'] = LogsTab;
})();
