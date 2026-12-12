'use strict';

const { isDeepStrictEqual } = require('node:util');

// 每个窗口只收到它能展示的内容。主面板还要在切页后核对草稿，保留活动会话。
function project(kind, state, local) {
  if (kind === 'panel') {
    const { stateRevision, translationLanguages, captureMode, serviceCatalog, settingsFilePath, ...other } = state;
    const result = { ...other, history: state.view === 'history' ? state.history : [], translation: null, capture: null };
    if (state.view === 'settings') Object.assign(result, { serviceCatalog, settingsFilePath });
    if (state.session?.imageData && !['preview', 'explain'].includes(state.view)) {
      const { imageData, ...session } = state.session;
      result.session = session;
    }
    return result;
  }
  const { appearanceDark, appearanceMaterial, reducedMotion, nativeRoundedFrame, orbState, menuOpen, menuGeneration, menuOrigin } = state.status || {};
  const { appearance, orbAction, showOrb, selectionEnabled, shortcuts, screenshotTranslation } = state.settings?.prefs || {};
  const status = { appearanceDark, appearanceMaterial, reducedMotion, nativeRoundedFrame };
  const prefs = { appearance };
  const result = { settings: { prefs }, status, session: null, history: [], capture: null, translation: null };
  switch (kind) {
    case 'orb':
      prefs.orbAction = orbAction;
      status.orbState = orbState;
      break;
    case 'selection':
      result.selectionEntry = local.selectionEntry;
      result.contextSelectionPrompt = local.contextSelectionPrompt;
      break;
    case 'menu': {
      const active = state.session;
      const mode = active?.activeMode || (active?.kind === 'image' ? 'visual' : 'context');
      const thread = active?.threads?.[mode];
      result.threadStatus = thread?.status || thread?.messages?.findLast(message => message.role === 'assistant')?.status;
      Object.assign(result, { pinned: state.pinned, wide: state.wide });
      Object.assign(prefs, { showOrb, selectionEnabled, shortcuts });
      Object.assign(status, { menuOpen, menuGeneration, menuOrigin });
      break;
    }
    case 'capture':
      result.capture = local.capture;
      result.captureMode = state.captureMode;
      prefs.screenshotTranslation = screenshotTranslation;
      result.translationLanguages = state.translationLanguages;
      break;
    case 'translation':
      status.appearanceMaterial = local.material || 'solid';
      status.nativeRoundedFrame = false;
      prefs.screenshotTranslation = screenshotTranslation;
      result.translationLanguages = state.translationLanguages;
      if (state.translation) {
        const { imageData, placement, layout, ...controls } = state.translation;
        result.translation = { ...controls, layout: { controls: { ...layout?.controls } } };
      }
      break;
    case 'translation-overlay':
      if (state.translation) {
        const { id, status, options, method, width, height, blocks, layout, overlayAvailable, imageData } = state.translation;
        result.translation = { id, status, options, method, width, height, blocks, layout: { image: { ...layout?.image } }, overlayAvailable, imageData };
      }
      break;
  }
  return result;
}

function createSurfaceDelivery() {
  const delivered = new WeakMap();
  let imageSerial = 0, deliveryId = 0;

  function deliver(kind, contents, state, local, { bootstrap = false, subscribed = false } = {}) {
    const previous = delivered.get(contents);
    const next = project(kind, state, local);
    const field = kind === 'panel' ? 'session' : kind === 'capture' ? 'capture' : 'translation';
    let image;
    if (next[field]?.imageData) {
      const { imageData, ...item } = next[field];
      // 只引用当前图。即使编号不变，实际图像变化也必须重新交付。
      const prior = previous?.image;
      image = prior && prior.id === item.id && prior.data === imageData
        ? prior : { id: item.id, data: imageData, version: ++imageSerial };
      item.imageVersion = image.version;
      next[field] = item;
    }

    // 只比较辅助窗口的小快照。保留副本以识别原地更新的块、状态和布局，不复制图片或会话。
    const compare = kind !== 'panel';
    if (!bootstrap && compare && isDeepStrictEqual(previous?.metadata, next)) return;
    const metadata = compare ? structuredClone(next) : null;
    if (bootstrap && kind === 'panel' && next.pinFeedback) {
      next.pinFeedbackBaseline = next.pinFeedback.id;
      next.pinFeedback = null;
    }
    // 首次订阅与加载完成的推送可能交错。显式恢复则始终返回整图。
    if (image && (image !== previous?.image || (bootstrap && !subscribed))) next[field].imageData = image.data;
    // 同一份主进程状态还可能产生多次本地划词、框选更新，按实际交付次序防止旧回执覆盖它们。
    next.snapshotId = ++deliveryId;
    if (!bootstrap) contents.send('pickgloss:state', next);
    delivered.set(contents, { image, metadata });
    return next;
  }

  return { deliver, reset: contents => delivered.delete(contents) };
}

module.exports = { createSurfaceDelivery };
