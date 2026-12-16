#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { run, until, q } = require('../lib/desktop.cjs');

const text = 'compound';
const context = 'Small gains compound over time.';
const word = value => `document.querySelector('.selected-word')?.textContent === ${q(value)}`;
const button = label => `[...document.querySelectorAll('button:enabled')].some(b => b.checkVisibility() &&
  (b.ariaLabel === ${q(label)} || b.textContent.trim() === ${q(label)}))`;
const count = (number, search = false) =>
  `document.querySelector('.history-count')?.textContent === '${search ? '找到 ' : ''}${number} 个会话'
    && document.querySelectorAll('.history-item').length === ${number}`;
const mode = name => `document.querySelector('.mode-tabs [aria-selected="true"]')?.textContent === ${q(name)}`;

async function paste(v, value = text, paragraph = context) {
  await v.fill('paste-text', value);
  if (paragraph) await v.fill('paste-context', paragraph);
  await v.snap(value === text ? 'material' : 'second-material');
  await v.click('开始解释');
  await v.see(word(value), '打开本次解释会话');
}

async function verifyText(v) {
  await v.click('开始解释');
  await v.see(`document.querySelector('.inline-error')?.textContent === '请填写选定内容。'`, '空内容反馈', true);
  await v.stored('空输入不建立会话', rows => !rows.length);
  await v.snap('empty');
  await v.click('会话历史');
  await v.see(count(0), '空历史');
  await v.click('粘贴文字');
  await paste(v, text, '');
  await v.see(button('粘贴上下文'), '缺少上下文时可手动补充');
  const [original] = await v.stored('先保留选定内容', rows => rows.length === 1 && rows[0].text === text && !rows[0].context);
  await v.snap('missing-context');
  await v.click('粘贴上下文');
  await v.fill('context-edit', context);
  await v.snap('context-entry');
  await v.click('使用这段上下文');
  await v.see(word(text) + ' && ' + mode('语境解释'), '回到原会话的语境解释');
  await v.click('已补充的上下文', '.context-disclosure', 'summary');
  await v.see(`document.querySelector('.context-disclosure[open] .context-text')?.textContent === ${q(context)}
    && document.body.innerText.includes('配置文字模型后继续')`, '未配置模型时仍可查看上下文');
  await v.snap('context-saved');
  await v.menu('paste');
  await paste(v, 'orbit', 'The moon is in orbit.');
  await v.click('会话历史');
  await v.see(count(2), '两条会话');
  await v.click('新建', '.history-heading-actions');
  await v.see(`['paste-text', 'paste-context'].every(k => document.querySelector('[data-field="' + k + '"]')?.value === '')`,
    '新建返回空白表单');
  await v.stored('补充上下文与新建各自保留材料，未生成问答', rows => rows.length === 2 &&
    rows.some(r => r.id === original.id && r.text === text && r.context === context) &&
    rows.some(r => r.text === 'orbit' && r.context === 'The moon is in orbit.') &&
    rows.every(r => Object.values(r.threads).every(t => !t.messages.length)));
  await v.snap('new-blank');
}

async function verifyHistory(v) {
  const title = '复利笔记';
  await paste(v);
  await v.click('收藏当前会话', '.panel-footer');
  await v.see(button('取消收藏'), '解释窗口已收藏');
  await v.click('会话历史');
  await v.see(count(1), '底栏打开会话历史');
  await v.click('新建');
  await paste(v, 'orbit', '');
  await v.menu('history');
  await v.see(count(2), '快捷菜单打开两条会话');
  await v.snap('all-sessions');
  await v.fill('history-search', 'no-such-session');
  await v.see(count(0, true) + ' && ' + button('清除搜索'), '搜索无匹配');
  await v.snap('no-match');
  await v.click('清除搜索');
  await v.see(count(2), '清除搜索后恢复两条会话');
  await v.fill('history-search', 'Small gains');
  await v.see(count(1, true) + ' && ' + button('打开会话：compound'), '按上下文唯一命中');
  await v.click('修改标题', '.history-item');
  const id = await v.ui(`document.querySelector('.history-item').dataset.historyId`);
  await v.fill('history-title-' + id, title);
  await v.snap('rename');
  await v.click('保存标题');
  await v.see(button('打开会话：' + title), '新标题生效');
  await v.click('取消收藏', '.history-item');
  await v.see(button('收藏会话'), '列表取消收藏');
  await v.click('手动收藏', '.filter-tabs');
  await v.see(count(0, true), '取消后收藏筛选为空');
  await v.click('全部会话', '.filter-tabs');
  await v.see(count(1, true), '取消收藏不删除历史');
  await v.click('收藏会话', '.history-item');
  await v.see(button('取消收藏'), '从列表重新收藏');
  await v.fill('history-search', title);
  await v.click('手动收藏', '.filter-tabs');
  await v.see(count(1, true) + ' && ' + button('打开会话：' + title), '按标题查询手动收藏');
  await v.snap('favorite');
  await v.click('打开会话：' + title, '.history-item');
  await v.see(word(text) + ' && ' + button('取消收藏'), '重开显示原文与收藏状态');
  await v.stored('标题独立于原文，只有目标会话收藏', rows => rows.length === 2 &&
    rows.some(r => r.id === id && r.title === title && r.text === text && r.context === context && r.saved) &&
    rows.some(r => r.text === 'orbit' && !r.saved));
  await v.snap('reopened');
}

async function verifyReading(v) {
  const first = '这里为什么用这个词？', second = '还有哪些常见词义？';
  const draft = value => `document.querySelector('[data-field="question"]')?.value === ${q(value)}`;
  await paste(v);
  await v.fill('question', first);
  const compact = await v.ui('[innerWidth,innerHeight]');
  await v.snap('compact');
  await v.click('阅读视图');
  await v.see(`document.querySelector('.reading-layout .reading-context .context-text')?.textContent === ${q(context)}
    && document.querySelector('.reading-context').checkVisibility() && ${draft(first)} && ${button('返回小窗')}`, '阅读视图保留草稿');
  await v.snap('reading');
  const layout = await v.ui(`(() => {
    const a = document.querySelector('.source-pane').getBoundingClientRect();
    const b = document.querySelector('.answer-pane').getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, sourceRight: a.right, answerLeft: b.left,
      sideBySide: a.width > 0 && b.width > 0 && a.right <= b.left + 1 && a.bottom > b.top && b.bottom > a.top };
  })()`);
  v.step('核对材料与回答的实际位置', { compact, layout });
  assert.ok(layout.sideBySide && layout.width > compact[0], '材料与回答没有左右并列');
  await v.click('独立释义', '.mode-tabs');
  await v.see(mode('独立释义') + ' && ' + draft(''), '独立释义初始草稿为空');
  await v.fill('question', second);
  await v.snap('independent');
  await v.click('语境解释', '.mode-tabs');
  await v.see(mode('语境解释') + ' && ' + draft(first), '切回语境解释恢复原草稿');
  await v.click('返回小窗');
  await v.see(`!document.querySelector('.reading-layout') && ${button('阅读视图')} && ${draft(first)}`, '返回小窗仍有草稿');
  await v.snap('restored');
  const size = await v.ui('[innerWidth,innerHeight]');
  v.step('核对返回后的小窗尺寸', { compact, restored: size });
  assert.ok(size.every((value, i) => Math.abs(value - compact[i]) <= 2), '小窗尺寸未恢复');
  await v.stored('两种模式的草稿分别保存，均未发送', rows => rows.length === 1 &&
    rows[0].threads.context.draft === first && rows[0].threads.independent.draft === second &&
    Object.values(rows[0].threads).every(t => !t.messages.length));
}

async function verifyCapture(v) {
  const message = q('隔离验证模式不会读取实际屏幕。');
  async function check(label) {
    const windows = (await v.targets()).map(url => new URL(url).searchParams.get('window'));
    v.step('检查窗口', { label, windows });
    assert.ok(!windows.some(kind => ['capture', 'translation', 'translation-overlay'].includes(kind)), '出现采集或翻译窗口');
    await v.stored(label + '没有保存截图会话', rows => !rows.length);
  }
  for (const [label, name] of [['AI 识图', 'ai'], ['OCR 翻译', 'ocr']]) {
    await v.click(label);
    await v.see(`document.querySelector('.global-error span')?.textContent === ${message}`, label + '隔离反馈', true);
    await check(label);
    await v.snap('blocked-' + name);
    await v.click('关闭提示');
    await v.see(`!document.querySelector('.global-error')`, '关闭提示', true);
  }
  const menu = await v.menu('capture');
  await menu.driver.waitFor(`document.querySelector('.quick-menu-note')?.textContent === ${message}`,
    '快捷菜单截图框选隔离反馈', { allowErrors: true });
  await check('快捷菜单截图框选');
  await v.snap('blocked-menu', menu);
}

// 只替代生产接口的响应。模型地址和名称仍由用户界面写入，主进程负责发出请求。
async function verifyAnswers(v) {
  const model = '本机验证模型';
  const answers = ['这里表示逐步积累。', '例句为 Small gains compound.', '它在这里是动词。', '常见含义有复合物、院落。'];
  const automatic = '这里表示轨道。';
  const questions = ['请再举个例子。', '这里是什么词性？'];
  const requests = [];
  const server = http.createServer(async (req, res) => {
    try {
      const index = requests.push(null) - 1;
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const answer = [...answers, automatic][index];
      assert.ok(req.method === 'POST' && req.url === '/v1/chat/completions' &&
        body.model === model && body.stream === true && !req.headers.authorization && answer);
      requests[index] = body.messages;
      const delta = { choices: [{ delta: { content: answer } }] };
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.end(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
    } catch { res.writeHead(400); res.end(); }
  });
  // 与仓库截图翻译检查相同，避免系统分配到 Chromium 禁止请求的低端口。
  for (let attempt = 1; ; attempt++) {
    try {
      server.listen(randomInt(49152, 65536), '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (error) {
      if (attempt >= 8 || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
  const address = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    await paste(v);
    const service = `document.querySelector('[data-field="text-baseUrl"]')?.checkVisibility()
      && document.querySelector('[data-provider="text"] .api-key-note')?.textContent.includes(${q(path.join(v.data, 'settings.json'))})`;
    await v.click('配置 AI 服务', '.answer-pane .notice');
    await v.see(service, '提示卡进入本轮服务设置');
    await v.snap('from-notice');
    await v.click('返回');
    await v.see(word(text), '返回原会话');
    await v.click('配置 AI 服务', '.panel-footer');
    await v.see(service, '底栏进入本轮服务设置');
    await v.fill('text-baseUrl', address);
    await v.fill('text-model', model);
    await until(async () => {
      const config = (await v.settings()).text;
      return config.model === model && config.baseUrl === address && !config.keyCiphertext;
    }, '本机文字模型自动保存');
    v.step('核对 settings.json', { address, model, requests: requests.length });
    await v.snap('service');
    await v.click('返回');
    await v.see(button('开始释义'), '配置完成后可主动开始');
    await v.menu('settings');
    await v.see(`${service} && document.querySelector('[data-field="text-baseUrl"]').value === ${q(address)}
      && document.querySelector('[data-field="text-model"]')?.value === ${q(model)}`, '快捷菜单重开后读回本机配置');
    await v.snap('service-reopened');
    await v.click('返回');
    await v.see(word(text) + ' && ' + button('开始释义'), '返回未解释的材料');
    assert.equal(requests.length, 0, '手动释义前收到意外请求');
    await v.click('开始释义');
    for (const [index, answer] of answers.entries()) {
      if (index === 1 || index === 2) {
        await v.fill('question', questions[index - 1]);
        await v.snap(index === 1 ? 'before-button' : 'before-enter');
        if (index === 1) await v.click('发送追问'); else await v.enter();
      } else if (index === 3) {
        await v.click('独立释义', '.mode-tabs');
        await v.see(mode('独立释义') + ' && ' + button('开始释义'), '进入独立释义');
        await v.click('开始释义');
      }
      await v.see(`document.querySelector('.conversation .message:last-child .message-content')?.innerText.trim() === ${q(answer)}
        && ${button('发送追问')}`, '回答完成 ' + (index + 1));
      assert.equal(requests.length, index + 1, '请求次数不符');
      const payload = JSON.stringify(requests[index]);
      assert.ok(requests[index][1].content.includes('"text":"compound"') && payload.includes(context) === (index < 3),
        '材料或上下文与模式不符');
      if (index === 1 || index === 2) {
        assert.ok(payload.includes(answers[index - 1]) && requests[index].at(-1).content === questions[index - 1], '追问未带上轮回答或当前问题');
      }
      if (index === 3) assert.ok(![...questions, ...answers.slice(0, 3)].some(s => payload.includes(s)), '独立释义混入语境问答');
      v.step('核对本机 POST /v1/chat/completions', { index: index + 1, withContext: payload.includes(context), roles: requests[index].map(m => m.role) });
      await v.snap('answer-' + (index + 1));
    }
    const expected = [answers[0], questions[0], answers[1], questions[1], answers[2]];
    await v.stored('语境问答完整，独立释义单独保存', rows => rows.length === 1 &&
      rows[0].threads.context.messages.length === expected.length &&
      rows[0].threads.context.messages.every((m, i) => m.status === 'complete' && m.content === expected[i]) &&
      rows[0].threads.independent.messages.length === 1 && rows[0].threads.independent.messages[0].status === 'complete' &&
      rows[0].threads.independent.messages[0].content === answers[3]);
    await v.click('会话历史');
    await v.see(count(1), '解释会话进入历史');
    await v.click('打开会话：compound');
    await v.see(mode('独立释义') + ` && document.querySelector('.conversation')?.innerText.includes(${q(answers[3])})`, '重开保留独立释义');
    await v.click('语境解释', '.mode-tabs');
    await v.see(`${JSON.stringify(expected)}.every(t => document.querySelector('.conversation')?.innerText.includes(t))`, '重开保留语境问答');
    await v.click('阅读视图');
    await v.see(button('返回小窗'), '展开查看全部问答');
    await v.snap('reopened');
    assert.equal(requests.length, 4, '重开会话重复请求');
    await v.click('会话历史');
    await v.see(count(1), '新建前只有原会话');
    await v.click('新建');
    await paste(v, 'orbit', 'The moon is in orbit.');
    await v.see(`document.querySelector('.conversation')?.innerText.includes(${q(automatic)}) && ${button('发送追问')}`,
      '已配置模型且有上下文时自动开始语境解释');
    assert.equal(requests.length, 5, '自动解释应只新增一个请求');
    assert.ok(requests[4].length === 2 && requests[4][1].content.includes('The moon is in orbit.') &&
      !JSON.stringify(requests[4]).includes(context), '新会话材料不符');
    v.step('自动解释请求', { index: 5, withContext: true, roles: requests[4].map(m => m.role) });
    await v.stored('第二条会话单独保留自动解释', rows => rows.length === 2 &&
      rows.some(r => r.text === 'orbit' && r.threads.context.messages.length === 1 &&
        r.threads.context.messages[0].status === 'complete' && r.threads.context.messages[0].content === automatic));
    await v.snap('automatic');
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
    v.step('关闭本机模型服务', { requests: requests.length });
  }
}

const features = { text: verifyText, answers: verifyAnswers, history: verifyHistory, reading: verifyReading, capture: verifyCapture };
async function main() {
  const args = process.argv.slice(2);
  const name = args[0];
  const help = 'node .agents/skills/verify-pickgloss/scripts/verify.cjs doctor|text|answers|history|reading|capture|all';
  if (name === '--help') return console.log(help);
  if (args.length !== 1 || !(Object.hasOwn(features, name) || ['doctor', 'all'].includes(name))) throw new Error(help);
  assert.ok(process.platform === 'win32' && process.arch === 'x64' && typeof WebSocket === 'function', '需要 Windows x64 和带内置 WebSocket 的 Node.js 22 或更新版本');
  // 不让两个可见面板相互夺取焦点。命名管道随进程退出自动释放。
  const lock = net.createServer(socket => socket.destroy());
  lock.listen('\\\\.\\pipe\\verify-pickgloss-desktop');
  await once(lock, 'listening').catch(error => {
    if (error.code === 'EADDRINUSE') throw new Error('已有验证在使用桌面，请等它结束');
    throw error;
  });
  try {
    const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
    const id = `verify-pickgloss-${stamp}-${randomBytes(4).toString('hex')}`;
    for (const key of name === 'all' ? Object.keys(features) : [name]) {
      const result = await run(id, key, features[key] || (async () => {}));
      if (!result.passed) process.exitCode = 1;
      if (result.interrupted || result.cleanup.error || result.cleanup.forced) break;
    }
  } finally { lock.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
