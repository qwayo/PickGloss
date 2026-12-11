'use strict';

// 动作目录是“有哪些动作”和“哪个窗口能执行”的唯一来源。
// 新增动作时先在这里登记，再在 main.cjs 的处理器表中实现；
// preload 白名单由 scripts/generate-preload-actions.cjs 生成，不手工维护。
const SURFACES = Object.freeze(['panel', 'orb', 'selection', 'menu', 'capture', 'translation', 'translation-overlay']);

function action(name, surfaces, extra = {}) {
  return Object.freeze({ name, surfaces: Object.freeze(surfaces), ...extra });
}

const ACTIONS = Object.freeze([
  // 七个窗口共用的启动动作。
  action('bootstrap', SURFACES),
  // 主面板的解释与会话操作。
  action('new-text', ['panel']),
  action('set-context', ['panel']),
  action('select-context', ['panel']),
  action('set-note', ['panel']),
  action('set-mode', ['panel']),
  action('set-draft', ['panel']),
  action('start-explanation', ['panel']),
  action('send-question', ['panel']),
  action('stop', ['panel']),
  action('copy-answer', ['panel']),
  action('open-link', ['panel', 'translation']),
  action('favorite', ['panel']),
  action('open-history', ['panel', 'menu']),
  action('open-session', ['panel']),
  action('delete-session', ['panel']),
  action('open-settings', ['panel', 'menu', 'translation']),
  action('save-settings', ['panel']),
  action('test-provider', ['panel']),
  // 截图说明与截图翻译。
  action('start-capture', ['panel', 'menu', 'translation']),
  action('capture-done', ['capture']),
  action('capture-cancel', ['capture']),
  action('close', ['panel']),
  action('pin', ['panel', 'menu']),
  action('wide', ['panel', 'menu']),
  action('show-orb', ['panel', 'menu']),
  action('selection-open', ['selection']),
  action('menu', ['panel', 'orb']),
  action('quit', ['panel', 'menu']),
  action('navigate', ['panel', 'menu']),
  action('reset-window-size', ['panel']),
  action('reset-general-settings', ['panel']),
  action('open-latest-session', ['panel', 'orb']),
  action('orb-activate', ['panel', 'orb']),
  action('orb-hover', ['orb']),
  action('panel-resize', ['panel']),
  action('delete-sessions', ['panel']),
  action('fetch-models', ['panel']),
  action('close-translation', ['panel', 'translation']),
  action('retry-translation', ['panel', 'translation']),
  action('set-translation-options', ['panel', 'translation']),
  action('set-translation-preferences', ['panel', 'capture', 'translation']),
  action('copy-translation', ['panel', 'translation']),
  action('preview-translation-original', ['panel', 'translation']),
  action('translation-content-height', ['translation']),
  action('pin-translation-controls', ['translation']),
  // 联网搜索与来源图标。
  action('set-web-search', ['panel']),
  action('retry-search', ['panel']),
  action('retry-without-search', ['panel']),
  action('test-search-provider', ['panel']),
  action('get-source-icon', ['panel']),
  // 更新、启动项、历史标题与外观入口。
  action('check-update', ['panel']),
  action('open-update-release', ['panel']),
  action('use-current-startup', ['panel']),
  action('rename-session', ['panel']),
  action('search-history', ['panel']),
  action('refresh-history', ['panel']),
  action('orb-drag', ['orb']),
  action('open-appearance', ['panel', 'menu']),
  action('toggle-selection', ['panel', 'menu']),
  action('open-shortcuts', ['panel', 'menu']),
  action('shortcut-command', ['panel', 'menu']),
  action('shortcut-recording', ['panel']),
  action('menu-close', ['menu']),
  action('menu-ready', ['menu']),
  action('capture-ready', ['capture']),
  // 桌面进程内部动作：由来源窗口跟踪直接交给主进程，不暴露给渲染进程。
  action('translation-source-invalid', [], { internal: true }),
  action('translation-source-closed', [], { internal: true }),
]);

const BY_NAME = new Map(ACTIONS.map(entry => [entry.name, entry]));
const ACTION_NAMES = Object.freeze(ACTIONS.map(entry => entry.name));
const RENDERER_ACTIONS = Object.freeze(ACTIONS.filter(entry => !entry.internal).map(entry => entry.name));

function can(surface, name) {
  const entry = BY_NAME.get(name);
  return Boolean(entry && entry.surfaces.includes(surface));
}

function actionsFor(surface) {
  return ACTIONS.filter(entry => entry.surfaces.includes(surface)).map(entry => entry.name);
}

function createActionRegistry(handlers = {}) {
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) throw new Error('动作处理器必须是对象。');
  const missing = ACTION_NAMES.filter(name => typeof handlers[name] !== 'function');
  const unknown = Object.keys(handlers).filter(name => !BY_NAME.has(name));
  if (missing.length || unknown.length) {
    const details = [];
    if (missing.length) details.push(`缺少处理器：${missing.join('、')}`);
    if (unknown.length) details.push(`未登记的动作：${unknown.join('、')}`);
    throw new Error(`动作目录不完整：${details.join('；')}。`);
  }
  return Object.freeze({
    can,
    actionsFor,
    rendererActions: RENDERER_ACTIONS,
    async invoke(name, payload) {
      if (!BY_NAME.has(name)) throw new Error('不支持此操作。');
      return handlers[name](payload);
    },
  });
}

module.exports = { SURFACES, ACTIONS, ACTION_NAMES, RENDERER_ACTIONS, can, actionsFor, createActionRegistry };
