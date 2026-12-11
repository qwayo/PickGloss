'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// <pickgloss-actions>
// 由 scripts/generate-preload-actions.cjs 根据 src/core/action-catalog.cjs 生成，请勿手工修改。
const allowed = new Set([
  'bootstrap', 'new-text', 'set-context', 'select-context', 'set-note', 'set-mode',
  'set-draft', 'start-explanation', 'send-question', 'stop', 'copy-answer', 'open-link',
  'favorite', 'open-history', 'open-session', 'delete-session', 'open-settings', 'save-settings',
  'test-provider', 'start-capture', 'capture-done', 'capture-cancel', 'close', 'pin',
  'wide', 'show-orb', 'selection-open', 'menu', 'quit', 'navigate',
  'reset-window-size', 'reset-general-settings', 'open-latest-session', 'orb-activate', 'orb-hover', 'panel-resize',
  'delete-sessions', 'fetch-models', 'close-translation', 'retry-translation', 'set-translation-options', 'set-translation-preferences',
  'copy-translation', 'preview-translation-original', 'translation-content-height', 'pin-translation-controls', 'set-web-search', 'retry-search',
  'retry-without-search', 'test-search-provider', 'get-source-icon', 'check-update', 'open-update-release', 'use-current-startup',
  'rename-session', 'search-history', 'refresh-history', 'orb-drag', 'open-appearance', 'toggle-selection',
  'open-shortcuts', 'shortcut-command', 'shortcut-recording', 'menu-close', 'menu-ready', 'capture-ready',
]);
// </pickgloss-actions>
contextBridge.exposeInMainWorld('pickgloss', Object.freeze({
  onLayout(callback) {
    const listener = (_event, message) => callback(message,
      () => ipcRenderer.send('pickgloss:layout-ready', message.id, true),
      () => ipcRenderer.send('pickgloss:layout-frame', message.id));
    ipcRenderer.on('pickgloss:layout', listener);
    return () => ipcRenderer.removeListener('pickgloss:layout', listener);
  },
  invoke(action, payload = {}) {
    if (!allowed.has(action)) return Promise.resolve({ ok: false, error: '不支持此操作。' });
    return ipcRenderer.invoke('pickgloss:action', action, payload);
  },
  onBeforeQuit(callback) {
    const listener = async (_event, token, options) => {
      try { ipcRenderer.send('pickgloss:flushed', token, await callback(options) === true); }
      catch { ipcRenderer.send('pickgloss:flushed', token, false); }
    };
    ipcRenderer.on('pickgloss:flush', listener);
    return () => ipcRenderer.removeListener('pickgloss:flush', listener);
  },
  onState(callback) {
    if (typeof callback !== 'function') throw new TypeError('状态订阅必须提供回调。');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('pickgloss:state', listener);
    return () => ipcRenderer.removeListener('pickgloss:state', listener);
  }
}));
