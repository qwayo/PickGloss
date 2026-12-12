'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { app, ipcMain, globalShortcut, session: electronSession, safeStorage, shell, dialog, net, clipboard, nativeImage } = require('electron');
const { createStore, generalSettingsDefaults } = require('./core/store.cjs');
const { createActionRegistry } = require('./core/action-catalog.cjs');
const { defaultWindowGeometry } = require('./core/appearance.cjs');
const { historyEntry, queryHistory } = require('./core/history.cjs');
const { buildMessages, streamCompletion, testProvider, resolveProvider } = require('./core/provider.cjs');
const { streamSearchedAnswer } = require('./core/request-flow.cjs');
const { searchWeb } = require('./core/search.cjs');
const { createSourceIcons, decodeSourceIcon } = require('./core/source-icons.cjs');
const { createSourceIconProxy } = require('./core/source-icon-proxy.cjs');
const { MODEL_PROVIDERS, SEARCH_PROVIDERS, OCR_PROVIDERS } = require('./core/services.cjs');
const { listModels } = require('./core/models.cjs');
const { uuid } = require('./core/validation.cjs');
const { APP_ID, readDistribution } = require('./core/distribution.cjs');
const { createUpdateCheck } = require('./core/update-check.cjs');
const { applyLoginSetting, readLoginItem, sameLoginPath } = require('./windows/startup.cjs');
const { translationOptions, translationUsesSearch, translateScreenshot, ocrModelFingerprint, translationModelFingerprint, TRANSLATION_LANGUAGES } = require('./core/translation.cjs');
const { testOcrModel } = require('./core/translation-ocr.cjs');
const { recognizeWindows } = require('./windows/ocr.cjs');
const { createDesktop } = require('./windows/desktop.cjs');
const { COMMANDS, createShortcutController } = require('./core/shortcuts.cjs');

const smoke = process.argv.includes('--smoke-test');
const smokeBridge = smoke ? Promise.withResolvers() : null;
let smokeBootstrapRejected = false;
const verificationArgs = process.argv.filter(value => value.startsWith('--verification-data-dir='));
if (verificationArgs.length > 1) throw new Error('只能指定一个隔离验证目录。');
const verificationDirectory = verificationArgs.length ? path.resolve(verificationArgs[0].slice('--verification-data-dir='.length)) : '';
if (verificationDirectory) {
  const temporaryRoot = path.resolve(os.tmpdir()).toLowerCase();
  if (path.dirname(verificationDirectory).toLowerCase() !== temporaryRoot ||
      !path.basename(verificationDirectory).startsWith('pickgloss-verification-')) {
    throw new Error('隔离验证目录必须是系统临时目录下以 pickgloss-verification- 开头的独立目录。');
  }
  const marker = path.join(verificationDirectory, 'verification.marker');
  if (fsSync.existsSync(verificationDirectory)) {
    const info = fsSync.lstatSync(verificationDirectory);
    if (!info.isDirectory() || info.isSymbolicLink() ||
        !fsSync.existsSync(marker) || fsSync.lstatSync(marker).isSymbolicLink() ||
        fsSync.readFileSync(marker, 'utf8') !== 'PickGloss 隔离验证目录\n') {
      throw new Error('隔离验证目录缺少有效标记；现有文件不会被读取或覆盖。');
    }
  } else {
    fsSync.mkdirSync(verificationDirectory);
    fsSync.writeFileSync(marker, 'PickGloss 隔离验证目录\n', { flag: 'wx' });
  }
  app.setPath('userData', verificationDirectory);
} else if (smoke) app.setPath('userData', path.join(os.tmpdir(), 'pickgloss-smoke-' + process.pid));
else app.setPath('userData', path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'PickGloss'));
app.setName('PickGloss');
app.setAppUserModelId(APP_ID);
if (!app.requestSingleInstanceLock()) { app.quit(); } else {
  app.on('second-instance', (_event, commandLine = []) => { if (!commandLine.includes('--autostart')) desktop?.openPanel(); });
  app.whenReady().then(start).catch(() => {
    dialog.showErrorBox('PickGloss 启动失败', '无法读取本地数据或创建界面。原数据已保留，请检查数据目录的访问权限。'); app.exit(1);
  });
}

let store, desktop, settings, activeId = null, view = 'paste', settingsReturn = 'paste';
let distribution, updateCheck, startupSwitchAvailable = false;
let startupOperation = Promise.resolve();
let searchPreferenceWrite = Promise.resolve();
let sourceIcons, sourceIconFetch;
let settingsSection = 'service';
let shortcuts, pinFeedback = null;
let orbActivationWork = Promise.resolve();
let pinned = false, wide = false, quitting = false, readyToExit = false, emitTimer;
let pendingReply = null, needsFullState = false;
let historyCache = [], historyDirty = true;
let stateRevision = 0;
let historyRevision = 0, historyLoad = null, historyQuery = '', historySavedOnly = false, historyOpenId = 0;
const cache = new Map(), jobs = new Map();
let translation = null, translationJob = null, captureMode = 'explain';
const selectionSessions = new Map();
const status = { selection: '正在启动划词入口…', shortcutErrors: [], error: '' };
if (verificationDirectory) status.selection = '隔离验证模式：划词入口已暂停。';
const active = () => cache.get(activeId);
const modes = new Set(['context','independent','visual']);

function text(value, max, title, allowEmpty = true) {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) throw new Error(`${title}${!allowEmpty?'不能为空，且':''}最多 ${max} 个字符。`);
  return value;
}
function requireSession(id) { const value = cache.get(id); if (!value) throw new Error('此会话已关闭或删除，请重新打开。'); return value; }
function requireMode(value, mode) {
  if (!modes.has(mode) || (value.kind === 'image') !== (mode === 'visual')) throw new Error('解释模式无效。');
  return mode;
}
function savedModelConfig(configs, kind, input = {}) {
  const active = configs[kind];
  if (!input.profileId && (!input.providerId || (!active?.profileId && input.providerId === active?.providerId))) return active;
  const id = input.profileId || input.providerId;
  const profiles = configs.serviceProfiles?.[kind];
  const saved = profiles && Object.hasOwn(profiles, id) ? profiles[id] : undefined;
  return saved && (saved.providerId ?? id) === input.providerId ? saved : {};
}

function serviceSecretSelection(input = {}) {
  return input.apiKey || input.clearKey ? false : input.profileId || input.providerId || true;
}

function requireVerificationLocalService(config) {
  if (!verificationDirectory || !config?.baseUrl) return;
  const host = new URL(config.baseUrl).hostname.toLowerCase();
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new Error('隔离验证模式只允许连接本机模型服务。');
}
async function persist(value) {
  // 标题通过独立字段更新，后台流式保存不能用旧快照覆盖已经改好的标题。
  const { imageData, id, title, createdAt, updatedAt, lastActivityAt, ...changes } = value;
  const saved = await store.updateSession(id, structuredClone(changes), { returnImage: false });
  if (saved) {
    value.updatedAt = saved.updatedAt; value.lastActivityAt = saved.lastActivityAt;
    rememberHistory(saved);
  }
}
async function createSession(input) {
  // 会话创建等候联网偏好写入及对应的会话更新完成，避免读到切换前的默认值。
  await searchPreferenceWrite;
  return store.createSession(input);
}
async function deleteSession(id) {
  uuid(id);
  for (const [key, job] of jobs) if (key.startsWith(id + ':')) { job.abort.abort(); await job.promise; }
  try { await store.deleteSession(id); }
  catch (error) {
    invalidateHistory();
    try { if (!(await store.getSession(id))) { forgetSession(id); error.absent = true; } }
    catch (lookupError) { if (['NOT_FOUND', 'ENOENT'].includes(lookupError.code)) { forgetSession(id); error.absent = true; } }
    throw error;
  }
  forgetSession(id);
  invalidateHistory();
}
function forgetSession(id) {
  cache.delete(id);
  for (const [ticket, sessionId] of selectionSessions) if (sessionId === id) selectionSessions.delete(ticket);
  if (activeId === id) activeId = null;
}
function rememberHistory(value) {
  historyRevision++;
  const entry = historyEntry(value), index = historyCache.findIndex(item => item.id === value.id);
  if (index < 0) historyCache.push(entry); else historyCache[index] = entry;
}
function invalidateHistory() { historyRevision++; historyDirty = true; }
async function loadHistory() {
  while (historyDirty) {
    if (!historyLoad) {
      const revision = historyRevision;
      historyLoad = store.listSessions().then(entries => {
        if (revision === historyRevision) { historyCache = entries; historyDirty = false; }
      }).finally(() => { historyLoad = null; });
    }
    await historyLoad;
  }
}
async function state() {
  await loadHistory();
  // 加载仍检查本地数据。只有历史页需要对全库筛选、排序和构造展示条目。
  const history = view === 'history' ? queryHistory(historyCache, { query: historyQuery, savedOnly: historySavedOnly }) : [];
  return { stateRevision: ++stateRevision, view, session: active() || null, history,
    historyQuery, historySavedOnly, historyOpenId, settings, settingsSection,
    updateCheck: updateCheck?.snapshot() ?? null, startupSwitchAvailable,
    serviceCatalog: { models: MODEL_PROVIDERS, search: SEARCH_PROVIDERS, ocr: OCR_PROVIDERS },
    translation, translationLanguages: TRANSLATION_LANGUAGES, captureMode,
    settingsFilePath: path.join(app.getPath('userData'), 'data', 'settings.json'),
    pinned, wide, pinFeedback, status, capture: desktop.captureState() };
}

function syncLoginItem({ enabled, switching = false } = {}) {
  const task = startupOperation.then(async () => {
    const isolated = Boolean(verificationDirectory || smoke);
    if (!distribution || isolated) {
      if (enabled !== undefined && !switching) applyLoginSetting({ app, isolated }, enabled);
      return;
    }
    const execPath = distribution.execPath;
    const previousItem = await readLoginItem({ app, execPath });
    startupSwitchAvailable = Boolean(execPath && previousItem && !sameLoginPath(previousItem.path, execPath));
    if (enabled === undefined || (switching && !startupSwitchAvailable)) return;
    if (enabled && (!execPath || !fsSync.existsSync(execPath))) throw new Error('当前发行版的启动文件已无法访问，请重新打开后再设置开机启动。');
    applyLoginSetting({ app, execPath: execPath ?? previousItem?.path ?? process.execPath, previousItem }, enabled);
    startupSwitchAvailable = false;
  });
  startupOperation = task.catch(() => {});
  return task;
}
async function emit(changedReply) {
  if (!desktop || !store || quitting) return;
  try {
    const snapshot = await state();
    desktop.broadcast(snapshot, needsFullState ? null : changedReply);
    needsFullState = false;
  } catch {
    // 某次完整更新没有送达时，下一批正文也必须带齐状态和错误提示。
    needsFullState = true;
    status.error = '本地数据读取失败，原文件已保留。';
  }
}
function currentTranslation(id) {
  if (!translation || translation.id !== id) throw new Error('此截图翻译已关闭或更新，请重新框选。');
  return translation;
}
function layoutTranslation(item, { resetPosition = false, activate = false } = {}) {
  const extraHeight = item.status === 'failed' ? 56 : item.status === 'partial' ? 52 : item.status === 'complete' && item.method === 'vision' ? 20 : 0;
  item.layout = desktop.showTranslation(item.placement, item.options.displayMode, { resetPosition, extraHeight,
    contentHeight: item.options.displayMode === 'compare' ? item.contentHeight : undefined, controlsPinned: item.controlsPinned === true, activate });
}
function startScreenshotTranslation(imageData, placement, input, recognitionMode = 'auto', previousResult = null) {
  if (!['auto', 'vision'].includes(recognitionMode)) throw new Error('截图识别模式无效。');
  // 查看原图是本次结果的临时状态；新的翻译必须先呈现译文。
  const options = translationOptions({ ...settings.prefs.screenshotTranslation, ...input, showOriginal: false });
  if (previousResult && ['sourceLanguage', 'targetLanguage', 'translationMode', 'searchEnabled', 'searchScope'].some(key => previousResult.options?.[key] !== options[key])) previousResult = null;
  const ocrFingerprint = recognitionMode === 'auto' ? ocrModelFingerprint(settings.ocr) : '';
  if (previousResult && (previousResult.ocrFingerprint || '') !== ocrFingerprint) previousResult = null;
  // 切换翻译模型后重新翻译必须重新请求，不能复用上一次的译文。
  const translationSelection = resolveProvider(settings, recognitionMode === 'vision' ? 'vision' : 'translation');
  const visionSelection = resolveProvider(settings, 'vision');
  const textReady = Boolean(translationSelection?.config?.baseUrl?.trim() && translationSelection?.config?.model?.trim());
  const translationFingerprint = translationModelFingerprint(recognitionMode === 'vision' || !textReady ? visionSelection.config : translationSelection.config);
  if (previousResult && (previousResult.translationFingerprint || '') !== translationFingerprint) previousResult = null;
  const resetPosition = translation?.placement !== placement;
  const controlsPinned = !resetPosition && translation?.controlsPinned === true;
  translationJob?.abort.abort();
  const cached = previousResult ? Object.fromEntries(['blocks', 'width', 'height', 'imageFingerprint', 'translationFingerprint', 'pendingIds', 'failedCount', 'overlayAvailable', 'thinking', 'search', 'recognizedLanguage'].map(key => [key, previousResult[key]])) : {};
  const item = translation = { ...cached, id: randomUUID(), imageData, placement, options, controlsPinned, status: previousResult ? 'translating' : 'recognizing', method: previousResult?.method || (recognitionMode === 'vision' ? 'vision' : ocrFingerprint ? 'model-ocr' : 'windows-ocr'), fallbackReason: recognitionMode === 'vision' ? 'manual' : '', blocks: cached.blocks || [], error: '', warning: '' };
  if (placement.sourceBinding && (!placement.source || placement.sourceInvalid)) {
    item.sourceInvalid = true;
    item.options = { ...options, displayMode: 'compare' };
    item.sourceWarning = placement.sourceInvalid ? '来源位置已变化，请重新框选以覆盖译文。' : '未能关联来源窗口，已改为对照显示。';
  }
  layoutTranslation(item, { resetPosition, activate: true });
  const job = { id: item.id, abort: new AbortController(), promise: null };
  translationJob = job;
  job.promise = (async () => {
    try {
      settings = await store.saveSettings({ prefs: { screenshotTranslation: options } });
      const configs = await store.getSettings({ serviceSecrets: saved => {
        const automatic = recognitionMode === 'auto';
        const customOcr = automatic && saved.ocr?.providerId === 'custom';
        const secrets = { ocr: customOcr, search: translationUsesSearch(options) };
        if (automatic) secrets[resolveProvider(saved, 'translation').source] = true;
        if (!customOcr) secrets[resolveProvider(saved, 'vision').source] = true;
        return secrets;
      } });
      requireVerificationLocalService(configs.text); requireVerificationLocalService(configs.vision); requireVerificationLocalService(configs.translation);
      if (recognitionMode === 'auto' && configs.ocr?.providerId === 'custom') requireVerificationLocalService(configs.ocr);
      if (translationUsesSearch(options)) requireVerificationLocalService(configs.search);
      const result = await translateScreenshot({ imageData, options, configs, recognize: recognizeWindows, recognitionMode, previousResult,
        fetchImpl: (...args) => net.fetch(...args), signal: job.abort.signal,
        onStage(stage, details) {
          if (translation !== item || job.abort.signal.aborted) return;
          item.status = stage;
          if (details) {
            for (const key of ['method', 'fallbackReason', 'thinking', 'search', 'blocks', 'width', 'height', 'overlayAvailable', 'pendingIds', 'failedCount']) if (details[key] !== undefined) item[key] = details[key];
            if (details.overlayAvailable === false && item.options.displayMode !== 'compare') {
              item.options = { ...item.options, displayMode: 'compare' };
            }
            layoutTranslation(item);
          }
          scheduleEmit();
        } });
      if (translation !== item || job.abort.signal.aborted) return;
      const allFailed = result.blocks.length > 0 && result.blocks.every(block => block.status === 'failed');
      const failureReasons = [...new Set(result.blocks.filter(block => block.status === 'failed').map(block => block.error).filter(Boolean))].slice(0, 2).join('；');
      Object.assign(item, result, { options: item.options, status: allFailed ? 'failed' : result.pendingIds?.length ? 'partial' : 'complete',
        error: result.failedCount ? `翻译失败：${failureReasons || '模型未返回有效译文，请检查服务配置。'}` : '' });
      if (!result.overlayAvailable) item.options = { ...item.options, displayMode: 'compare' };
      layoutTranslation(item);
    } catch (error) {
      if (translation !== item || job.abort.signal.aborted) return;
      item.status = 'failed'; item.error = error.message || '截图翻译未完成，请重试。';
      layoutTranslation(item);
    } finally {
      if (translationJob === job) translationJob = null;
      await emit();
    }
  })();
}
function scheduleEmit(reply = null) {
  // 只有整批事件都来自同一条回答的正文时，才允许窗口省略未变化的字段。
  if (emitTimer) {
    if (pendingReply !== reply) pendingReply = null;
    return;
  }
  pendingReply = reply;
  emitTimer = setTimeout(() => {
    const changed = pendingReply;
    emitTimer = pendingReply = null;
    void emit(changed);
  }, 45);
}

async function selectSession(id) {
  const loaded = cache.get(id) || await store.getSession(id);
  if (!loaded) throw new Error('此会话已经移入回收站。');
  cache.set(id, loaded); activeId = id; view = 'explain';
  if (loaded.contextPending && ![...selectionSessions.values()].includes(id)) {
    loaded.contextPending = false;
    loaded.contextReason = '上次上下文读取已经结束，可手动补充或使用独立释义。';
    await persist(loaded);
  }
  // 上次进程中断保留部分回答，不在重新打开时偷偷重发请求。
  for (const [mode, thread] of Object.entries(loaded.threads)) {
    if ((thread.status === 'streaming' || thread.messages.some(m=>m.status==='streaming')) && !jobs.has(id + ':' + mode)) {
      thread.status='stopped'; for(const m of thread.messages)if(m.status==='streaming')m.status='stopped';
    }
  }
}

async function startRequest(target, question = '', options = {}) {
  await searchPreferenceWrite;
  if(quitting)throw new Error('正在保存并退出，请稍后再试。');
  const s=requireSession(target.id), mode=requireMode(s,target.mode), key=s.id+':'+mode;
  if(jobs.has(key))throw new Error('当前模式正在生成，请先停止或等待完成。');
  const useSearch = options.withoutSearch !== true && (options.forceSearch === true || s.webSearchEnabled === true);
  const modelKind = s.kind === 'image' ? 'vision' : 'text';
  const configs = await store.getSettings({ serviceSecrets: saved => ({
    [resolveProvider(saved, modelKind).source]: true, search: useSearch,
  }) });
  if(cache.get(s.id)!==s)throw new Error('此会话已删除。');
  if(jobs.has(key))throw new Error('当前模式正在生成，请先停止或等待完成。');
  if(quitting)throw new Error('正在保存并退出，请稍后再试。');
  const {config}=resolveProvider(configs,modelKind);
  if(!config?.baseUrl||!config?.model) { settingsReturn=view;settingsSection='service';view='settings';throw new Error('请先配置对应的 AI 服务地址和模型。'); }
  requireVerificationLocalService(config);
  const thread=s.threads[mode];
  const previous = options.retryReply;
  let history = thread.messages.slice();
  if (previous) {
    if (history.at(-1) !== previous) throw new Error('请重试最新的失败回答，或重新提出问题。');
    history = history.slice(0, -1);
    if (question && history.at(-1)?.role === 'user' && history.at(-1).content === question) history.pop();
  }
  const snapshot = { ...s, threads: { ...s.threads, [mode]: { ...thread, messages: history } } };
  const messages=buildMessages(snapshot,mode,question);
  if (useSearch) requireVerificationLocalService(configs.search);
  if(question && !previous)thread.messages.push({id:randomUUID(),role:'user',content:question,status:'complete'});
  const reply=previous || {id:randomUUID(),role:'assistant'};
  Object.assign(reply, { content:'', status:'streaming', requestQuestion:question });
  delete reply.error;
  if (useSearch) reply.search = { status:'preparing', providerId:configs.search?.providerId || '', query:'', sources:[] };
  else delete reply.search;
  if (!previous) thread.messages.push(reply);
  if(question)thread.draft='';thread.status='streaming';thread.error='';
  const abort=new AbortController();
  const job={abort,promise:null};jobs.set(key,job);
  scheduleEmit();
  let lastSave=Date.now();
  job.promise=(async()=>{
    try {
      try {await persist(s);} catch {throw new Error('本地保存失败，本次请求尚未发送。');}
      const request = {config,messages,signal:abort.signal,fetchImpl:(...args)=>net.fetch(...args),onDelta:delta=>{
        if(abort.signal.aborted||cache.get(s.id)!==s)return;
        reply.content+=delta;scheduleEmit(reply);
        if(Date.now()-lastSave>2000){lastSave=Date.now();void persist(s).catch(()=>{status.error='会话暂未写入磁盘，请检查本机剩余空间。';scheduleEmit();});}
      }};
      if (useSearch) await streamSearchedAnswer({ ...request, session:snapshot,mode,question,searchConfig:configs.search,
        onSearch: search => { if (!abort.signal.aborted && cache.get(s.id) === s) { reply.search = search; scheduleEmit(); } } });
      else await streamCompletion(request);
      reply.status=abort.signal.aborted?'stopped':'complete';thread.status=abort.signal.aborted?'stopped':'done';
    } catch(error) {
      if(abort.signal.aborted){reply.status='stopped';thread.status='stopped';if(question&&!reply.content&&!thread.draft)thread.draft=question;}
      else {
        reply.status='error';thread.status='error';thread.error=error.message||'请求失败，请检查服务配置后重试。';reply.error=thread.error;
        if (useSearch && reply.search?.status !== 'complete') {
          reply.search = { ...reply.search, status:'failed', error:thread.error };
          if (question && !thread.draft) thread.draft = question;
        }
      }
    } finally {
      jobs.delete(key);
      try {await persist(s);} catch {status.error='会话暂未写入磁盘，当前内容仍在内存中。';}
      // 只提前本回答尚未发出的最后一批，混合事件仍按原计划合并。
      if (emitTimer && pendingReply === reply) {
        clearTimeout(emitTimer);
        emitTimer = pendingReply = null;
        void emit();
      } else scheduleEmit();
    }
  })();
}

// 高频、纯查询或由包装动作内部转发的动作不触发菜单关闭与状态广播，保持迁移前行为。
const QUIET_ACTIONS = new Set([
  'bootstrap', 'get-source-icon', 'menu-ready', 'menu-close', 'check-update', 'open-update-release',
  'copy-answer', 'copy-translation', 'open-link', 'delete-sessions', 'fetch-models', 'test-provider',
  'test-search-provider', 'capture-ready', 'translation-content-height', 'orb-drag', 'orb-hover',
  'panel-resize', 'orb-activate', 'shortcut-command',
]);

async function retryFailedSearch(payload, search) {
  const s = requireSession(payload.id), mode = requireMode(s, payload.mode);
  const reply = s.threads[mode].messages.find(item => item.id === payload.messageId && item.role === 'assistant');
  if (!reply || reply.search?.status !== 'failed') throw new Error('这条回答没有可重试的联网请求。');
  await startRequest(payload, reply.requestQuestion || '', { retryReply: reply, forceSearch: search, withoutSearch: !search });
}

const handlers = {
  'orb-activate': async () => {
    const work = orbActivationWork.then(async () => {
      if (settings.prefs.orbAction === 'capture') return handle('start-capture');
      if (desktop.isPanelVisible()) {
        if (!(await desktop.flushDrafts({ allowSettingsErrors: true }))) throw new Error('会话草稿尚未保存，请检查当前提示后重试。');
        desktop.hidePanel();desktop.closeMenu?.();await emit();return null;
      }
      return handle('open-latest-session');
    });
    // 连续点击依次执行开关，失败不阻塞后续点击；不并行唤回同一个原生窗口。
    orbActivationWork = work.catch(() => {});
    return work;
  },
  bootstrap: async () => ({ ...await state(), pinFeedback: null, pinFeedbackBaseline: pinFeedback?.id || null }),
  'get-source-icon': async payload => {
    if (verificationDirectory) return '';
    const s = requireSession(payload.id), mode = requireMode(s, payload.mode);
    const answer = s.threads[mode].messages.find(message => message.id === payload.messageId && message.role === 'assistant');
    const source = answer?.search?.sources?.find(item => item.id === payload.sourceId);
    sourceIcons ||= createSourceIcons({
      decodeImage: buffer => decodeSourceIcon(buffer, nativeImage),
      proxyFetch: (url, options) => {
        sourceIconFetch ||= createSourceIconProxy(electronSession.fromPartition('pickgloss-source-icons', { cache: false }));
        return sourceIconFetch(url, options);
      },
    });
    return source ? sourceIcons.get(source.url) : '';
  },
  'menu-ready': payload => desktop.menuReady(payload),
  'menu-close': payload => desktop.closeMenu(payload),
  'shortcut-recording': async payload => {
    if (Object.keys(payload).some(key => key !== 'active') || typeof payload.active !== 'boolean') throw new Error('快捷键录制参数无效。');
    if (payload.active && (view !== 'settings' || settingsSection !== 'shortcuts')) throw new Error('请先打开快捷键设置。');
    return shortcuts.setRecording(payload.active);
  },
  'shortcut-command': async payload => {
    if (Object.keys(payload).some(key => key !== 'command') || !COMMANDS.includes(payload.command)) throw new Error('快捷功能不存在。');
    const command = payload.command;
    const actions = { paste: ['navigate', { view: 'paste' }], capture: ['start-capture', {}],
      'toggle-pin': ['pin', { pinned: !pinned }], 'toggle-wide': ['wide', { wide: !wide }], history: ['open-history', {}],
      appearance: ['open-appearance', {}], 'toggle-orb': ['show-orb', { visible: settings.prefs.showOrb === false }],
      'toggle-selection': ['toggle-selection', {}], 'close-panel': ['close', {}] };
    if (command === 'stop') {
      const current = active();
      if (!current) { desktop.closeMenu?.(); return null; }
      return handle('stop', { id: current.id, mode: current.activeMode });
    }
    if (command === 'toggle-pin' || command === 'toggle-wide') desktop.openPanel(undefined, { preserveTransition: true });
    return handle(...actions[command]);
  },
  'new-text': async payload => {
    const selected=text(payload.text,12000,'选定文字',false).trim();
    const context=text(payload.context||'',6000,'上下文').trim();
    const s=await createSession({kind:'text',text:selected,context,contextOrigin:context?'手动补充的段落':'',source:{app:'手动粘贴',title:'',method:'用户输入'},activeMode:'context'});
    cache.set(s.id,s);activeId=s.id;view='explain';rememberHistory(s);return {id:s.id,mode:s.activeMode};
  },
  'set-context': async payload => {
    const s=requireSession(payload.id);if(s.kind!=='text')throw new Error('截图会话请使用截图说明。');
    if(s.threads.context.messages.length)throw new Error('这段上下文已用于解释；修改材料请新建会话。');
    s.context=text(payload.context,6000,'上下文',false).trim();s.contextOrigin='手动补充的段落';s.contextReason='';s.contextPending=false;s.activeMode='context';await persist(s);if(activeId===s.id)view='explain';
  },
  'select-context': async payload => {
    const s=requireSession(payload.id);if(s.kind!=='text')throw new Error('截图会话请使用截图说明。');
    if(s.threads.context.messages.length)throw new Error('这段上下文已用于解释；修改材料请新建会话。');
    desktop.startContextSelection(s.id);view='explain';
  },
  'set-note': async payload => {
    const s=requireSession(payload.id);if(s.kind!=='image')throw new Error('当前不是截图会话。');
    if(s.threads.visual.messages.length)throw new Error('截图说明已用于解释；更多要求可以继续追问。');
    s.note=text(payload.note||'',4000,'截图说明');await persist(s);
  },
  'set-mode': async payload => {
    const s=requireSession(payload.id);requireMode(s,payload.mode);
    s.activeMode=payload.mode;if(activeId===s.id)view='explain';await persist(s);
  },
  'set-draft': async payload => {const s=requireSession(payload.id),mode=requireMode(s,payload.mode);s.threads[mode].draft=text(payload.draft||'',4000,'追问');await persist(s);},
  'set-web-search': async payload => {
    if (typeof payload.enabled !== 'boolean') throw new Error('联网搜索状态无效。');
    const s = requireSession(payload.id);
    const update = searchPreferenceWrite.catch(() => {}).then(async () => {
      const previousSessionValue = s.webSearchEnabled;
      const previousDefaultValue = settings.prefs.webSearchEnabled;
      const savedSettings = await store.saveSettings({prefs:{webSearchEnabled:payload.enabled}});
      settings = savedSettings;
      s.webSearchEnabled = payload.enabled;
      try { await persist(s); }
      catch (error) {
        s.webSearchEnabled = previousSessionValue;
        try { settings = await store.saveSettings({prefs:{webSearchEnabled:previousDefaultValue}}); }
        catch { settings = savedSettings; throw new Error('会话状态保存失败，且无法恢复全局联网默认值。'); }
        throw error;
      }
    });
    searchPreferenceWrite = update.catch(() => {});
    await update;
  },
  'retry-search': payload => retryFailedSearch(payload, true),
  'retry-without-search': payload => retryFailedSearch(payload, false),
  'start-explanation': async payload => { if(activeId===payload.id)view='explain';await startRequest(payload); },
  'send-question': async payload => {const q=text(payload.question,4000,'追问',false).trim();if(activeId===payload.id)view='explain';await startRequest(payload,q);},
  stop: async payload => {const s=requireSession(payload.id);jobs.get(s.id+':'+requireMode(s,payload.mode))?.abort.abort();},
  'copy-answer': async payload => {
    if (verificationDirectory) throw new Error('隔离验证模式不会改动系统剪贴板。');
    const s = requireSession(payload.id), mode = requireMode(s, payload.mode);
    const message = s.threads[mode].messages.find(item => item.id === payload.messageId && item.role === 'assistant');
    if (!message?.content) throw new Error('这条回答还没有可复制的内容。');
    clipboard.writeText(message.content);
    return null;
  },
  'open-link': async payload => {
    if (verificationDirectory) throw new Error('隔离验证模式不会打开外部链接。');
    const url = new URL(text(payload.url, 8192, '链接地址', false));
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只支持打开网页链接。');
    await shell.openExternal(url.href);
    return null;
  },
  favorite: async payload => {
    const s=cache.get(payload.id)||await store.getSession(payload.id);if(!s)throw new Error('会话不存在。');
    s.saved=!!payload.saved;cache.set(s.id,s);await persist(s);
  },
  'rename-session': async payload => {
    const title = text(payload.title, 200, '会话标题', false).trim();
    const saved = await store.updateSession(payload.id, { title }, { returnImage: false });
    const cached = cache.get(saved.id);
    if (cached) { cached.title = saved.title; cached.updatedAt = saved.updatedAt; cached.lastActivityAt = saved.lastActivityAt; }
    rememberHistory(saved);
  },
  'open-session': async payload => { await selectSession(payload.id);desktop.openPanel(); },
  'open-latest-session': async () => {
    if (!(await desktop.flushDrafts({ allowSettingsErrors: true }))) throw new Error('会话草稿尚未保存，请检查当前提示后重试。');
    await loadHistory();
    // 不沿用管理页的搜索与收藏筛选，也不创建空白会话或重新请求模型。
    const latest = queryHistory(historyCache)[0];
    if (latest) await selectSession(latest.id); else view = 'paste';
    desktop.openPanel();
  },
  'open-history': async () => { historyOpenId++;invalidateHistory();view='history';await loadHistory();desktop.openPanel(); },
  'refresh-history': async () => { invalidateHistory();await loadHistory(); },
  'search-history': async payload => { historyQuery=text(payload.query ?? '',1000,'搜索关键词');historySavedOnly=payload.savedOnly===true; },
  'delete-session': async payload => { await deleteSession(payload.id);view='history'; },
  'delete-sessions': async payload => {
    if (!Array.isArray(payload.ids) || !payload.ids.length || payload.ids.length > 500) throw new Error('请选择 1 至 500 个会话移入回收站。');
    // 先校验全部标识，避免非法请求在处理中途才失败。
    const ids = [...new Set(payload.ids.map(id => uuid(id)))], deletedIds = [], failed = [];
    for (const id of ids) {
      try { await deleteSession(id); deletedIds.push(id); }
      catch (error) {
        const uncertain = error.code === 'TRASH_UNCERTAIN' || error.absent === true;
        failed.push({ id, uncertain, absent: error.absent === true,
          error: uncertain ? '无法确认回收结果，请刷新历史并检查系统回收站，避免重复操作。' : ['TRASH_FAILED', 'TRASH_UNAVAILABLE'].includes(error.code) ? error.message : '此会话未能移入回收站，请刷新历史核对后再操作。' });
      }
    }
    view='history';await emit();return { deletedIds, failed };
  },
  'open-settings': payload => { if(view!=='settings')settingsReturn=view;settingsSection=payload.section==='general'?'general':'service';view='settings';desktop.openPanel(); },
  'open-appearance': () => { if(view!=='settings')settingsReturn=view;settingsSection='appearance';view='settings';desktop.openPanel(); },
  'open-shortcuts': () => { if(view!=='settings')settingsReturn=view;settingsSection='shortcuts';view='settings';desktop.openPanel(); },
  'check-update': async () => {
    if (!updateCheck) throw new Error('当前运行模式不提供更新检查。');
    // 手动检查穿透退避，避免限流或代理拦截后按钮长期无响应。
    return updateCheck.check({ force: true });
  },
  'open-update-release': async () => {
    const release = updateCheck?.snapshot().available;
    if (!release) throw new Error('未发现当前发行版可下载的新版。');
    await shell.openExternal(release.url);
    return null;
  },
  'use-current-startup': async () => {
    if (!startupSwitchAvailable || settings.prefs.launchAtLogin !== true) throw new Error('当前没有需要切换的开机启动入口。');
    await syncLoginItem({ enabled: true, switching: true });
  },
  'save-settings': async payload => {
    if (payload.autosave !== undefined && typeof payload.autosave !== 'boolean') throw new Error('自动保存状态无效。');
    await searchPreferenceWrite;
    if (verificationDirectory) {
      for (const config of [payload.text, payload.vision, payload.translation, payload.ocr, payload.search]) requireVerificationLocalService(config);
      for (const profiles of Object.values(payload.serviceProfiles || {})) for (const config of Object.values(profiles || {})) requireVerificationLocalService(config);
    }
    let previous;
    const persistSettings = async () => { previous=settings; settings=await store.saveSettings(payload); return settings; };
    if (shortcuts && payload.prefs?.shortcuts !== undefined) await shortcuts.apply(payload.prefs.shortcuts, persistSettings);
    else if (shortcuts) await shortcuts.save(persistSettings);
    else await persistSettings();
    if (previous.prefs.launchAtLogin !== settings.prefs.launchAtLogin) {
      try { await syncLoginItem({ enabled: settings.prefs.launchAtLogin }); }
      catch (error) {
        const rollback = Object.fromEntries(Object.keys(payload.prefs || {}).map(key => [key, previous.prefs[key]]));
        settings = await store.saveSettings({ prefs: rollback });
        throw error;
      }
    }
    updateCheck?.setAutomatic(settings.prefs.updateCheckEnabled);
    if (previous.prefs.showOrb !== settings.prefs.showOrb) desktop.setOrb(!verificationDirectory && settings.prefs.showOrb!==false);
    desktop.setOrbPreferences(settings.prefs);
    if (previous.prefs.selectionEnabled !== settings.prefs.selectionEnabled) desktop.startSelection(!verificationDirectory && settings.prefs.selectionEnabled!==false);
    if (JSON.stringify(previous.prefs.appearance) !== JSON.stringify(settings.prefs.appearance)) desktop.setAppearance(settings.prefs.appearance);
    // 外观编辑会连续预览与保存，保存后留在当前页面以便继续调整。
    if (payload.autosave !== true && (payload.text !== undefined || payload.vision !== undefined || payload.translation !== undefined || payload.ocr !== undefined || payload.search !== undefined || (payload.prefs?.appearance === undefined && payload.prefs?.shortcuts === undefined && payload.prefs?.pinSound === undefined))) view=settingsReturn;
    return settings;
  },
  'reset-general-settings': async () => {
    // 先排空旧尺寸写入，防止迟到的窗口保存覆盖本次默认尺寸。
    if (await desktop.flushWindowState() === false) throw new Error('窗口设置尚未保存，请重试恢复常规设置。');
    const geometry = { ...settings.prefs.windowGeometry, sizes: defaultWindowGeometry().sizes };
    await handle('save-settings', { prefs: { ...generalSettingsDefaults(), windowGeometry: geometry }, autosave: true });
    wide = desktop.restoreWindowState(geometry);
    if (await desktop.flushWindowState() === false) throw new Error('常规选项已恢复，但窗口状态暂未写入磁盘，请重试。');
    return settings;
  },
  'fetch-models': async payload => {
    if (!['text', 'vision', 'translation', 'ocr'].includes(payload.kind)) throw new Error('模型类型无效。');
    const input = payload.config || {};
    const configs = await store.getSettings({ serviceSecrets: { [payload.kind]: serviceSecretSelection(input) } });
    const providerId = input.providerId || configs[payload.kind]?.providerId;
    if (payload.kind === 'ocr' ? providerId !== 'custom' : !MODEL_PROVIDERS.some(provider => provider.id === providerId)) throw new Error('模型服务无效。');
    const current = savedModelConfig(configs, payload.kind, input);
    const baseUrl = input.baseUrl ?? current.baseUrl;
    if (current.apiKey && !input.apiKey && !input.clearKey && new URL(baseUrl).origin !== new URL(current.baseUrl).origin) throw new Error('服务地址已变更，请重新输入密钥或明确清除已有密钥。');
    const config = { baseUrl, apiKey: input.clearKey ? '' : input.apiKey || current.apiKey || '' };
    requireVerificationLocalService(config);
    return listModels({ config, fetchImpl: (...args) => net.fetch(...args) });
  },
  'test-provider': async payload => {
    if(!['text','vision','translation','ocr'].includes(payload.kind))throw new Error('模型类型无效。');
    const requested=payload.config||{};
    const {source}=resolveProvider({[payload.kind]:requested},payload.kind);
    const inputDraft = source === payload.kind ? requested : payload.fallbackConfig || undefined;
    const configs = await store.getSettings({ serviceSecrets: { [source]: serviceSecretSelection(inputDraft) } });
    if (payload.kind === 'ocr' && (requested.providerId || configs.ocr?.providerId) !== 'custom') throw new Error('请先选择自定义 OCR 模型。');
    const current = savedModelConfig(configs, source, inputDraft);
    const input = inputDraft || current;
    if(current?.apiKey&&!input.apiKey&&!input.clearKey&&new URL(input.baseUrl).origin!==new URL(current.baseUrl).origin)throw new Error('服务地址已变更，请重新输入密钥或明确清除已有密钥。');
    const config={baseUrl:input.baseUrl,model:input.model,apiKey:input.clearKey?'':input.apiKey||current?.apiKey||''};
    requireVerificationLocalService(config);
    const fetchImpl = (...args) => net.fetch(...args);
    if (payload.kind === 'ocr') {
      await testOcrModel({ config, fetchImpl });
      return { message: 'OCR 模型已识别测试图片中的文字。' };
    }
    await testProvider({config,vision:payload.kind==='vision',translation:payload.kind==='translation',fetchImpl});
    return {message:source!==payload.kind?`已使用文字模型完成${payload.kind==='translation'?'翻译':'识图'}测试；实际效果仍需用具体内容体验。`:'测试请求成功；具体模型回答质量仍需用实际内容体验。'};
  },
  'test-search-provider': async payload => {
    const input=payload.config || {};
    const configs = await store.getSettings({ serviceSecrets: { search: serviceSecretSelection(input) } });
    const providerId=input.providerId || configs.search?.providerId;
    const current=providerId && providerId!==configs.search?.providerId ? configs.serviceProfiles?.search?.[providerId] || {} : configs.search || {};
    const config={providerId,protocol:providerId==='custom'?(input.protocol ?? current.protocol ?? 'exa'):providerId,
      baseUrl:input.baseUrl ?? current.baseUrl,apiKey:input.clearKey?'':input.apiKey||current.apiKey||''};
    if(current.apiKey&&!input.apiKey&&!input.clearKey&&new URL(config.baseUrl).origin!==new URL(current.baseUrl).origin)throw new Error('搜索服务地址已变更，请重新输入密钥或明确清除已有密钥。');
    requireVerificationLocalService(config);
    const sources=await searchWeb({config,query:'PickGloss 搜索连接测试',fetchImpl:(...args)=>net.fetch(...args)});
    return {message:`搜索服务已响应，返回 ${sources.length} 条可用来源。`};
  },
  'start-capture': async payload => {
    if(verificationDirectory)throw new Error('隔离验证模式不会读取实际屏幕。');
    if (payload.mode !== undefined && !['explain', 'translate'].includes(payload.mode)) throw new Error('截图模式无效。');
    // 等待此前语言选择落盘；重新框选也直接带入当前选框，避免沿用上次译文的语言。
    settings = payload.options === undefined ? await store.getSettings()
      : await store.saveSettings({ prefs: { screenshotTranslation: { ...payload.options, showOriginal: false } } });
    captureMode = payload.mode ?? settings.prefs.captureDefaultMode ?? 'explain';
    if (translationJob) { translationJob.abort.abort(); if (translation) translation.status='stopped'; }
    await desktop.beginCapture({ mode: captureMode });
  },
  'capture-ready': payload => desktop.captureReady(payload),
  'capture-done': async payload => {
    if (payload.mode !== undefined && !['explain', 'translate'].includes(payload.mode)) throw new Error('截图模式无效。');
    if (payload.mode === 'translate') {
      const options = translationOptions(payload.options ?? settings.prefs.screenshotTranslation);
      await desktop.restoreCaptureSource?.(payload.rect);
      const captured = desktop.finishCaptureWithPlacement(payload.rect, { bindSource: true });
      startScreenshotTranslation(captured.imageData, captured.placement, options);
      return;
    }
    const imageData=desktop.finishCapture(payload.rect);
    const s=await createSession({kind:'image',text:'截图讲解',imageData,note:'',source:{app:'屏幕框选',title:'',method:'用户框选'},activeMode:'visual'});
    cache.set(s.id,s);activeId=s.id;view='preview';rememberHistory(s);desktop.openPanel();
    if (settings.prefs.captureExplainMode === 'prompt') return;
    try { await startRequest({id:s.id,mode:'visual'});view='explain'; }
    catch (error) { view='preview';status.error=error.message || '截图已保留，请检查识图配置后重试。'; }
  },
  'capture-cancel': () => desktop.cancelCapture(),
  'retry-translation': async payload => {
    const item = currentTranslation(payload.id);
    if (payload.pendingOnly !== undefined && typeof payload.pendingOnly !== 'boolean') throw new Error('局部重试参数无效。');
    const previousResult = payload.pendingOnly === true && item.pendingIds?.length ? item : null;
    const recognitionMode = previousResult?.fallbackReason === 'manual' ? 'vision' : payload.recognitionMode ?? 'auto';
    const options = { ...(payload.options ?? item.options) };
    if (item.overlayAvailable === false || item.sourceInvalid) options.displayMode = settings.prefs.screenshotTranslation.displayMode;
    startScreenshotTranslation(item.imageData, item.placement, options, recognitionMode, previousResult);
  },
  'set-translation-preferences': async payload => {
    const options = payload.options;
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        Object.keys(options).some(key => !['sourceLanguage', 'targetLanguage', 'translationMode', 'searchEnabled', 'searchScope'].includes(key))) throw new Error('截图翻译设置无效。');
    settings = await store.saveSettings({ prefs: { screenshotTranslation: { ...options, showOriginal: false } } });
  },
  'pin-translation-controls': async payload => {
    const item = currentTranslation(payload.id);
    if (typeof payload.pinned !== 'boolean') throw new Error('翻译菜单置顶状态无效。');
    desktop.setTranslationControlsPinned(payload.pinned);
    item.controlsPinned = payload.pinned;
  },
  'set-translation-options': async payload => {
    const item = currentTranslation(payload.id), options = translationOptions({ ...item.options, ...payload.options });
    if (item.sourceInvalid && options.displayMode === 'overlay') throw new Error('来源窗口或位置已变化，请重新框选后覆盖译文。');
    if (item.overlayAvailable === false && options.displayMode === 'overlay') throw new Error('当前识别结果没有文字位置，请查看对照翻译。');
    if (options.displayMode === 'compare') options.showOriginal = false;
    if (['sourceLanguage', 'targetLanguage', 'translationMode', 'searchEnabled', 'searchScope'].some(key => options[key] !== item.options[key])) throw new Error('修改翻译设置后请重新翻译。');
    // 显示切换不覆盖下拉框刚保存的语言，也不保存临时的原图状态。
    settings = await store.saveSettings({ prefs: { screenshotTranslation: { displayMode: options.displayMode, showOriginal: false } } });
    currentTranslation(payload.id);
    item.options = options; layoutTranslation(item, { activate: true });
  },
  'translation-content-height': payload => {
    const item = translation && payload?.id === translation.id ? translation : null;
    if (!item) return null;
    const contentHeight = payload?.contentHeight;
    if (typeof contentHeight !== 'number' || !Number.isFinite(contentHeight) || contentHeight < 80 || contentHeight > 1_000_000) {
      throw new Error('截图翻译内容高度无效。');
    }
    if (item.options.displayMode !== 'compare') return null;
    item.contentHeight = contentHeight;
    const bounds = desktop.resizeTranslationHeight(item.placement, contentHeight);
    if (bounds) item.layout = { ...item.layout, controlBounds: bounds, controls: { ...item.layout.controls, width: bounds.width, height: bounds.height } };
    // 专用测量反馈只调整临时窗口，不重播状态，以免打断展开来源或滚动位置。
    return null;
  },
  'preview-translation-original': async payload => {
    const item = currentTranslation(payload.id);
    if (typeof payload.visible !== 'boolean') throw new Error('原图预览状态无效。');
    item.options = { ...item.options, showOriginal: item.options.displayMode === 'overlay' && payload.visible };
  },
  'copy-translation': async payload => {
    const item = currentTranslation(payload.id);
    if (!['complete', 'partial'].includes(item.status)) throw new Error('翻译尚未完成。');
    clipboard.writeText(item.blocks.map(block => {
      const translated = block.status === 'failed' ? `〔翻译失败〕${block.text}` : block.translation;
      return payload.includeOriginal ? `${block.text}\n${translated}` : translated;
    }).join('\n\n'));
    return null;
  },
  'translation-source-invalid': async payload => {
    if (translation && payload.placement === translation.placement) {
      translation.sourceInvalid = true;
      translation.placement.sourceInvalid = true;
      translation.sourceWarning = payload.reason === 'moved' ? '来源窗口已移动，请重新框选以覆盖译文。'
        : payload.reason === 'context-invalid' ? '原页面已变化或无法确认，已改为对照显示；请重新框选后覆盖。'
        : '来源窗口跟踪已中断，已改为对照显示；重启应用后可恢复覆盖。';
      translation.options = { ...translation.options, displayMode: 'compare', showOriginal: false };
      layoutTranslation(translation);
    }
  },
  'translation-source-closed': async payload => {
    if (translation && payload.placement === translation.placement) {
      translationJob?.abort.abort(); translation = null; desktop.hideTranslation();
    }
  },
  'close-translation': async payload => { currentTranslation(payload.id);translationJob?.abort.abort();translation=null;desktop.hideTranslation(); },
  'selection-open': () => desktop.acceptSelection(),
  navigate: async payload => {
    if(!['paste','explain','preview','context','settings','history'].includes(payload.view))throw new Error('页面不存在。');
    if(payload.view==='history'){historyOpenId++;invalidateHistory();}view=payload.view;desktop.openPanel();
  },
  pin: async payload => {
    const next=!!payload.pinned;
    if(next!==pinned){pinned=next;desktop.setPinned(pinned);pinFeedback={id:randomUUID(),enabled:pinned};}
  },
  wide: async payload => { wide=!!payload.wide;desktop.setWide(wide); },
  'orb-drag': payload => desktop.dragOrb(payload),
  'orb-hover': payload => desktop.hoverOrb(payload.active),
  'panel-resize': payload => desktop.resizePanel(payload),
  'reset-window-size': () => { wide=desktop.resetPanelSize(); },
  'show-orb': async payload => { if(verificationDirectory)throw new Error('隔离验证模式不会显示悬浮球。');await store.saveSettings({prefs:{showOrb:!!payload.visible}});settings=await store.getSettings();desktop.setOrb(settings.prefs.showOrb); },
  'toggle-selection': async () => { if(verificationDirectory)throw new Error('隔离验证模式不会开启划词入口。');await store.saveSettings({prefs:{selectionEnabled:settings.prefs.selectionEnabled===false}});settings=await store.getSettings();desktop.startSelection(settings.prefs.selectionEnabled!==false); },
  close: () => desktop.hidePanel(),
  menu: payload => { desktop.menu(payload); },
  quit: () => quit(),
};

const actionRegistry = createActionRegistry(handlers);

async function dispatch(action, payload = {}) {
  if(!payload || typeof payload!=='object' || Array.isArray(payload))throw new Error('操作参数无效。');
  if (shortcuts?.snapshot().recording && (action === 'close' || ['open-settings','open-appearance','open-history','open-session','open-latest-session','navigate','new-text','start-capture','selection-open'].includes(action))) {
    try { await shortcuts.setRecording(false); } catch (error) { status.error=error.message; }
  }
  return actionRegistry.invoke(action, payload);
}

async function handle(action, payload = {}) {
  const result = await dispatch(action, payload);
  if (!QUIET_ACTIONS.has(action)) {
    if(action!=='menu')desktop.closeMenu?.();
    await emit();
  }
  return result === undefined ? null : result;
}

async function acceptCapturedSelection(data) {
  const s=await createSession({kind:'text',text:data.text,context:data.context || '',contextOrigin:data.contextOrigin || '',
    contextReason:data.reason || '',contextPending:data.contextPending === true,
    source:{app:data.app,title:data.title,method:data.method},activeMode:'context'});
  cache.set(s.id,s);activeId=s.id;view='explain';rememberHistory(s);
  if (s.contextPending && data.requestId) selectionSessions.set(data.requestId,s.id);
  if(s.context&&settings.text?.model&&settings.text?.baseUrl)await startRequest({id:s.id,mode:s.activeMode});
  scheduleEmit();
}

async function applySelectionContext(data) {
  const id=selectionSessions.get(data.requestId);
  if (!id) return;
  selectionSessions.delete(data.requestId);
  const s=cache.get(id);
  if (!s || !s.contextPending) return;
  s.contextPending=false;
  // 手动材料和已经用于语境解释的快照优先，迟到段落只属于它原先的会话。
  if (!s.context && !s.contextOrigin?.includes('手动') && !s.threads.context.messages.length) {
    s.context=text(data.context || '',6000,'上下文');
    s.contextOrigin=s.context ? text(data.contextOrigin || 'UIA 所在段落',1000,'上下文来源') : '';
    s.contextReason=s.context ? '' : text(data.reason || '当前应用未提供可靠的所在段落，可手动补充或使用独立释义。',1000,'上下文说明');
  }
  await persist(s);scheduleEmit();
}

async function applyContextSelection(data) {
  const s=requireSession(data.sessionId);
  if(s.kind!=='text')throw new Error('截图会话请使用截图说明。');
  if(s.threads.context.messages.length)throw new Error('这段上下文已用于解释；修改材料请新建会话。');
  s.context=text(data.text,6000,'上下文',false).trim();
  s.contextOrigin='手动划词补充的上下文';s.contextReason='';s.contextPending=false;s.activeMode='context';
  await persist(s);
  activeId=s.id;view='explain';
  if(settings.text?.model&&settings.text?.baseUrl)await startRequest({id:s.id,mode:'context'});
  scheduleEmit();
}

async function start() {
  if(process.platform!=='win32')throw new Error('此版本仅面向 Windows。');
  distribution = readDistribution({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath,
    execPath: process.execPath, portablePath: process.env.PORTABLE_EXECUTABLE_FILE });
  electronSession.defaultSession.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
  electronSession.defaultSession.setPermissionCheckHandler(()=>false);
  store=createStore({directory:path.join(app.getPath('userData'),'data'),
    encrypt:value=>{if(!safeStorage.isEncryptionAvailable())throw new Error('Windows 密钥加密暂不可用。');return safeStorage.encryptString(value);},
    decrypt:value=>safeStorage.decryptString(value),trash:target=>shell.trashItem(target)});
  await store.init();settings=await store.getSettings();
  const safeAction=(action,payload)=>void handle(action,payload).catch(error=>{status.error=error.message;scheduleEmit();});
  desktop=createDesktop({onAction:safeAction,
    onStatus:patch=>{if(typeof patch.wide==='boolean')wide=patch.wide;Object.assign(status,patch);scheduleEmit();},onWindowState:async geometry=>{
    // 存储队列按最新磁盘设置合并，窗口移动不能覆盖随后保存的服务或外观设置。
    settings=await store.saveSettings({prefs:{windowGeometry:geometry}});
  },onSelection:acceptCapturedSelection,onSelectionContext:applySelectionContext,onContextSelection:applyContextSelection});
  // 开发模式没有发行版标记，仍提供手动检查；只比较版本号，不要求发行资产。
  const updateKind = distribution?.kind ?? (app.isPackaged === false ? 'dev' : null);
  if (updateKind && !verificationDirectory && !smoke) {
    updateCheck = createUpdateCheck({ kind: updateKind, version: app.getVersion(),
      fetchImpl: (...args) => net.fetch(...args), onChange: scheduleEmit });
    updateCheck.setAutomatic(settings.prefs.updateCheckEnabled);
  }
  if (distribution && !verificationDirectory && !smoke && settings.prefs.launchAtLogin) {
    void syncLoginItem().then(scheduleEmit, () => {});
  }
  ipcMain.handle('pickgloss:action',async(event,action,payload)=>{
    if(!desktop.authorize(event,action)){
      if(smoke && action==='bootstrap')smokeBootstrapRejected=true;
      return{ok:false,error:'此窗口不能执行该操作。'};
    }
    try{
      let value=await handle(action,payload);
      if(action==='bootstrap') {
        if(desktop.stateFor)value=await desktop.stateFor(event,value,{ subscribed: payload?.subscribed === true });
        smokeBridge?.resolve(true);
      }
      return{ok:true,value};
    }catch(error){if(!['orb-drag','orb-hover','panel-resize'].includes(action))await emit();return{ok:false,error:error.message||'操作未完成，请重试。'};}
  });
  wide=desktop.restoreWindowState(settings.prefs.windowGeometry);
  desktop.setAppearance(settings.prefs.appearance);
  desktop.setOrbPreferences(settings.prefs);
  if(!verificationDirectory)desktop.initTray();
  if (!process.argv.includes('--autostart') || smoke || verificationDirectory) desktop.openPanel();
  desktop.setOrb(!verificationDirectory && settings.prefs.showOrb!==false);desktop.startSelection(!verificationDirectory && settings.prefs.selectionEnabled!==false);
  shortcuts=createShortcutController({globalShortcut,isolated:!!verificationDirectory,initial:settings.prefs.shortcuts,onCommand:command=>safeAction('shortcut-command',{command}),onStatus:value=>{
    status.shortcuts=value;status.shortcutErrors=value.error?[value.error]:[];scheduleEmit();
  }});
  try { await shortcuts.apply(settings.prefs.shortcuts); } catch {}
  if (!verificationDirectory && !smoke) desktop.prepareCapture();
  app.on('window-all-closed',()=>{});
  app.on('before-quit',event=>{if(!readyToExit){event.preventDefault();void quit();}});
  if(smoke){
    await delay(1200);
    const desktopState=await desktop.smoke();
    // HTML 加载完成后预加载桥接仍可能在处理首次请求，等待实际读回而非固定延时。
    const rendererBridge=await Promise.race([smokeBridge.promise,delay(12_000,false,{ref:false})]);
    const info={...desktopState,rendererBridge,bootstrapRejected:smokeBootstrapRejected,encryptionAvailable:safeStorage.isEncryptionAvailable(),shortcutErrors:status.shortcutErrors,selection:status.selection,
      distribution:distribution?.kind??null,startupExecutable:distribution?.execPath??null};
    // 宿主检查结果写在隔离用户目录，运行候选包不会改变包内容指纹。
    const target=path.join(app.getPath('userData'),'smoke.json');await fs.writeFile(target,JSON.stringify(info,null,2),'utf8');
    if (!rendererBridge) {
      await shortcuts?.dispose();desktop.dispose();app.exit(1);return;
    }
    await quit();
  }
}

async function quit() {
  if(quitting)return;quitting=true;clearTimeout(emitTimer);emitTimer=pendingReply=null;
  let draftsSaved = true;
  try { if(desktop)draftsSaved = await desktop.flushDrafts(); }
  catch { draftsSaved = false; }
  if(!draftsSaved) {
    let discardChanges = false;
    try {
      const result = await dialog.showMessageBox({
        type: 'warning', title: '存在尚未保存的更改',
        message: '部分更改无法保存。',
        detail: '选择“放弃更改并退出”会丢弃尚未保存的内容。选择“继续编辑”会返回应用处理。',
        buttons: ['继续编辑', '放弃更改并退出'], defaultId: 0, cancelId: 0, noLink: true,
      });
      discardChanges = result.response === 1;
    } catch {}
    if (!discardChanges) {
      quitting=false;status.error='有更改尚未保存。继续编辑可返回处理，或再次退出并选择放弃更改。';desktop.openPanel();await emit();return;
    }
  }
  let windowSaved = true;
  try { if(desktop)windowSaved = await desktop.flushWindowState(); }
  catch { windowSaved = false; }
  if(!windowSaved) {
    quitting=false;status.error='窗口位置或尺寸尚未保存，已取消退出。请检查磁盘空间或权限后重试。';desktop.openPanel();await emit();return;
  }
  for(const job of jobs.values())job.abort.abort();
  translationJob?.abort.abort();
  if (translationJob) await translationJob.promise;
  await Promise.allSettled([...jobs.values()].map(job=>job.promise));
  const saved=await Promise.allSettled([...cache.values()].map(persist));
  if(saved.some(result=>result.status==='rejected')) {
    quitting=false;status.error='部分会话未能写入磁盘，已取消退出。请检查磁盘空间或权限后重试。';desktop.openPanel();await emit();return;
  }
  await shortcuts?.dispose();updateCheck?.dispose();desktop?.dispose();readyToExit=true;app.quit();
}
