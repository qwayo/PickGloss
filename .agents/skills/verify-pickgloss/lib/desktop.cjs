'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createUiDriver } = require('../../../../scripts/ui-driver.cjs');
const { quoteJavaScriptString: q } = require('../../../../scripts/javascript-string.cjs');
const pkg = require('../../../../package.json');

const root = path.resolve(__dirname, '../../../..');
const temp = 'E:\\Agent\\Temp\\PickGloss';
const recycle = 'E:\\Agent\\RecycleBin\\PickGloss';
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

async function until(test, label, timeout = 12000) {
  const end = Date.now() + timeout;
  do {
    try {
      const result = await test();
      if (result) return result;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(60);
  } while (Date.now() < end);
  throw new Error(`等待超时，未满足「${label}」`);
}

// 仅连接本轮新建目录里的随机端口。先核对 Electron 主进程，再附加到指定窗口。
async function connect(profile, child) {
  const [port, endpoint] = await until(async () => {
    assert.ok(child.exitCode === null && !child.signalCode, 'Electron 在面板就绪前退出');
    const lines = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    return /^\d+$/.test(lines[0]) && /^\/devtools\/browser\/[\da-f-]{36}$/i.test(lines[1]) && lines;
  }, '本轮 DevToolsActivePort');
  assert.equal(await fs.readFile(path.join(profile, 'verification.marker'), 'utf8'), 'PickGloss 隔离验证目录\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  const pending = new Map();
  let serial = 0;
  ws.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const task = pending.get(id);
    if (task) error ? task.reject(new Error(`CDP ${task.method} 失败（${error.code}）`)) : task.resolve(result);
  };
  ws.onclose = () => {
    for (const task of pending.values()) task.reject(new Error(`CDP ${task.method} 连接已关闭`));
  };
  function send(method, params = {}, sessionId) {
    const id = ++serial;
    let timer;
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve, reject });
      timer = setTimeout(() => reject(new Error(`CDP ${method} 超时`)), 10000);
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    }).finally(() => { clearTimeout(timer); pending.delete(id); });
  }
  try {
    await once(ws, 'open', { signal: AbortSignal.timeout(8000) });
    const { processInfo } = await send('SystemInfo.getProcessInfo');
    assert.equal(processInfo.find(p => p.type === 'browser')?.id, child.pid, '调试端口不属于本次启动的进程');
    return { port: Number(port), send, close: () => ws.close() };
  } catch (error) { ws.close(); throw error; }
}

async function attach(cdp, kind) {
  const file = await fs.realpath(path.join(root, 'src/renderer/index.html'));
  const url = pathToFileURL(file).href + '?window=' + kind;
  const page = await until(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const matches = targetInfos.filter(t => t.type === 'page' && t.url === url);
    assert.ok(matches.length <= 1 && !matches[0]?.attached, '存在重复窗口或已有其他驱动连接');
    return matches[0];
  }, `本仓库的 ${kind} 窗口`);
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  async function evaluate(expression) {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) {
      const type = reply.exceptionDetails.exception?.className || 'Error';
      throw new Error(`${kind} 界面检查异常（${type}），已隐藏页面原文`);
    }
    return reply.result.value;
  }
  // 目标 URL 会早于首个文档可用。仓库驱动读取 documentElement，先等真实文档完成加载。
  await until(() => evaluate(`location.href === ${q(url)} && document.readyState === 'complete'
    && Boolean(document.documentElement && document.querySelector('#app'))`), kind + ' 文档加载完成');
  return { url, send, evaluate, driver: createUiDriver(evaluate) };
}

async function doctor(cdp, panel, data, pid) {
  const { userAgent } = await cdp.send('Browser.getVersion');
  for (const version of [`PickGloss/${pkg.version}`, `Electron/${pkg.devDependencies.electron}`]) {
    assert.ok(userAgent.split(' ').includes(version), `实际窗口与 package.json 版本不符，预期 ${version}`);
  }
  await panel.driver.waitFor(`document.title === 'PickGloss' && document.visibilityState === 'visible'
    && document.querySelector('#app[aria-busy="false"] .panel-bar .name')?.textContent === 'PickGloss'
    && document.querySelector('[data-field="paste-text"]:enabled')?.checkVisibility()
    && document.querySelector('[data-field="paste-context"]:enabled')?.checkVisibility()
    && [...document.querySelectorAll('button:enabled')].some(b => b.textContent === '开始解释' && b.checkVisibility())`,
  'PickGloss 文字识别页可输入和提交');
  const state = await panel.driver.snapshot();
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.pages, ['文字识别']);
  const settings = await readJson(path.join(data, 'settings.json'));
  assert.ok(!settings.text.baseUrl && !settings.text.model && !settings.prefs.webSearchEnabled, '初始模型或联网状态异常');
  assert.deepEqual(await fs.readdir(path.join(data, 'sessions')), [], '需要全新的会话历史');
  return { pid, port: cdp.port, url: panel.url, version: pkg.version, electron: pkg.devDependencies.electron,
    data, page: state.pages[0], initialSessions: 0, configured: false };
}

function controls(cdp, panel, data, output, report) {
  const ui = panel.evaluate;
  const step = (action, info = {}) => report.steps.push({ time: new Date().toISOString(), action, ...info });
  const see = (expression, label, allowErrors = false) =>
    panel.driver.waitFor(expression, label, { stage: label, allowErrors });
  let menuPage;
  async function click(label, scope, selector = 'button') {
    step('点击', { label, scope, selector });
    await panel.driver.click(label, { scope, selector, stage: '点击' + label });
  }
  async function fill(field, value) {
    step('输入', { field, value });
    const selector = q(`[data-field="${field}"]:enabled`);
    await see(`document.querySelector(${selector})?.checkVisibility()`, `字段 ${field} 可见`);
    assert.ok(await ui(`(() => {
      const inputs = document.querySelectorAll(${selector});
      if (inputs.length !== 1 || inputs[0].type === 'password') return false;
      const input = inputs[0];
      input.scrollIntoView({block: 'center'}); input.focus(); input.select();
      return document.activeElement === input;
    })()`), `无法唯一定位并聚焦 ${field}`);
    await panel.send('Input.insertText', { text: value });
    await see(`document.querySelector(${selector})?.value === ${q(value)}`, `${field} 输入生效`);
  }
  async function enter() {
    step('按键', { key: 'Enter' });
    for (const type of ['rawKeyDown', 'keyUp']) {
      await panel.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
  }
  async function snap(name, page = panel) {
    await page.driver.waitFor(`document.visibilityState === 'visible' &&
      !document.documentElement.matches('.layout-preparing,.layout-settling') &&
      !document.getAnimations().some(a => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))`,
    '窗口可见且过渡完成', { allowErrors: true });
    const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' });
    const { nodes } = await page.send('Accessibility.getFullAXTree');
    const aria = nodes.filter(n => !n.ignored && n.role.value !== 'InlineTextBox').map(n => ({
      role: n.role.value, name: n.name?.value, value: n.value?.value,
      ...Object.fromEntries((n.properties || []).filter(p => ['selected','pressed','disabled','checked'].includes(p.name))
        .map(p => [p.name, p.value.value])),
    }));
    assert.ok(aria.some(node => node.name === 'PickGloss'), '可访问性快照缺少应用标识');
    await fs.writeFile(path.join(output, name + '.png'), Buffer.from(png, 'base64'), { flag: 'wx' });
    await writeJson(path.join(output, name + '.aria.json'), aria);
    step('取证', { name, window: page === panel ? 'panel' : 'menu' });
  }
  async function menu(command) {
    await click('更多操作');
    menuPage ??= await attach(cdp, 'menu');
    const selector = `button[data-menu-command="${command}"]`;
    await menuPage.driver.waitFor(`document.visibilityState === 'visible' &&
      document.querySelector(${q(selector)})?.checkVisibility({checkOpacity: true})`, '快捷菜单已展开');
    await snap('menu-' + command, menuPage);
    const label = await menuPage.evaluate(`document.querySelector(${q(selector)}).textContent.trim()`);
    step('快捷菜单', { command, label });
    await menuPage.driver.click(label, { selector, stage: '选择快捷菜单项' });
    return menuPage;
  }
  async function sessions() {
    const dir = path.join(data, 'sessions');
    const ids = await fs.readdir(dir);
    return Promise.all(ids.map(id => readJson(path.join(dir, id, 'session.json'))));
  }
  async function stored(label, check) {
    const records = await until(async () => {
      const rows = await sessions();
      return check(rows) && rows;
    }, label);
    step('核对会话文件', { label, records: records.map(({ id, text, title, context, activeMode, saved, threads }) => ({
      id, text, title, context, activeMode, saved, modes: Object.fromEntries(['context', 'independent'].map(mode => {
        const { draft, messages } = threads[mode];
        return [mode, { draft, messages: messages.map(({ role, status, content }) => ({ role, status, content })) }];
      })),
    })) });
    return records;
  }
  return { ui, click, fill, enter, snap, see, step, menu, stored, data,
    settings: () => readJson(path.join(data, 'settings.json')),
    targets: async () => (await cdp.send('Target.getTargets')).targetInfos.map(t => t.url) };
}

async function recycleScratch(scratch) {
  const name = path.basename(scratch);
  assert.match(name, /^verify-pickgloss-[\d-]+-[a-f0-9]+-[a-z]+$/);
  assert.equal(path.dirname(await fs.realpath(scratch)), await fs.realpath(temp));
  assert.ok(!(await fs.lstat(scratch)).isSymbolicLink(), '拒绝移动链接目录');
  const batch = path.join(recycle, name);
  await fs.mkdir(recycle, { recursive: true });
  await fs.mkdir(batch);
  await fs.writeFile(path.join(batch, 'original-path.txt'), scratch + '\n', { flag: 'wx' });
  await until(async () => {
    try { await fs.rename(scratch, path.join(batch, 'scratch')); return true; }
    catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
    }
  }, '释放隔离目录并移入回收区', 5000);
  return batch;
}

async function run(runId, feature, journey) {
  assert.match(runId, /^verify-pickgloss-\d{14}-[a-f0-9]{8}$/);
  assert.match(feature, /^[a-z]+$/);
  const scratch = path.join(temp, runId + '-' + feature);
  const profile = path.join(scratch, 'pickgloss-verification-' + randomUUID());
  const output = path.join(root, 'output', 'verification', runId, feature);
  const report = { feature, command: 'node .agents/skills/verify-pickgloss/scripts/verify.cjs ' + feature,
    started: new Date().toISOString(), steps: [], cleanup: {}, passed: false };
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(temp, { recursive: true });
  await fs.mkdir(scratch);
  const env = { ...process.env, TEMP: scratch, TMP: scratch };
  delete env.ELECTRON_RUN_AS_NODE;
  let child, cdp, panel, control, exited;
  const running = () => child?.pid && child.exitCode === null && !child.signalCode;
  const interrupt = () => { report.interrupted = true; if (running()) child.kill(); };
  process.on('SIGINT', interrupt);
  try {
    report.revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, env, encoding: 'utf8', windowsHide: true }).trim();
    for (const file of ['ContextProbe','WindowAppearance','ScreenCapture','TranslationSource','BrowserContext']) {
      await fs.access(path.join(root, 'build/native', file + '.exe'));
    }
    const args = ['.', '--verification-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'];
    child = spawn(require('electron'), args, { cwd: root, env, windowsHide: true, stdio: 'ignore' });
    await once(child, 'spawn');
    exited = once(child, 'exit');
    report.pid = child.pid;
    cdp = await connect(profile, child);
    panel = await attach(cdp, 'panel');
    control = controls(cdp, panel, path.join(profile, 'data'), output, report);
    report.doctor = await doctor(cdp, panel, control.data, child.pid);
    console.log(`[${feature}] 就绪  PickGloss ${pkg.version}  PID ${child.pid}  127.0.0.1:${cdp.port}`);
    await control.snap('ready');
    await journey(control);
    const final = await panel.driver.snapshot();
    assert.deepEqual(final.errors, [], '完成时面板仍有未处理错误');
    assert.ok(running(), '验证期间应用提前退出');
  } catch (error) {
    report.error = error.message;
    if (panel && running()) report.diagnostic = await panel.driver.snapshot().catch(() => null);
    if (report.doctor && running()) await control.snap('failure').catch(() => {});
  } finally {
    if (running() && cdp) {
      // Electron 可能在回复 Browser.close 之前断开，退出码才是关闭结果。
      void cdp.send('Browser.close').catch(() => {});
      await Promise.race([exited, delay(5000, null, { ref: false })]);
    }
    cdp?.close();
    if (running()) {
      report.cleanup.forced = true;
      child.kill();
      await Promise.race([exited, delay(5000, null, { ref: false })]);
    }
    process.removeListener('SIGINT', interrupt);
    report.cleanup.exitCode = child?.exitCode;
    try {
      assert.ok(!running(), '进程仍未退出，已保留隔离目录');
      report.cleanup.batch = await recycleScratch(scratch);
      for (const { name } of report.steps.filter(s => s.action === '取证')) {
        for (const ext of ['.png', '.aria.json']) assert.ok((await fs.stat(path.join(output, name + ext))).size > 0);
      }
      report.cleanup.evidenceRetained = report.steps.some(s => s.action === '取证');
    } catch (error) { report.cleanup.error = error.message; }
    report.passed = !report.error && !report.interrupted && !report.cleanup.error &&
      report.cleanup.evidenceRetained && child?.exitCode === 0 && !report.cleanup.forced;
    report.finished = new Date().toISOString();
    await writeJson(path.join(output, 'report.json'), report);
    console.log(`[${feature}] ${report.passed ? '通过' : '失败'}  ${output}`);
    if (!report.passed) console.error(report.error || report.cleanup.error || '应用未正常退出');
  }
  return report;
}

module.exports = { run, until, q };
