'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
let createStateReceiver, sameContent;
test.before(async () => { ({ createStateReceiver, sameContent } = await import('../../src/renderer/state-receiver.mjs')); });

function setup() {
  const states = [], requests = [];
  const receiver = createStateReceiver({ apply: value => states.push(value), current: () => states.at(-1), bootstrap: () => {
    return new Promise(resolve => requests.push({ resolve }));
  } });
  return { ...receiver, states, requests };
}

for (const field of ['session', 'translation', 'capture']) {
  const snapshot = (snapshotId, id, imageVersion, imageData) => ({ snapshotId,
    [field]: { id, imageVersion, ...(imageData ? { imageData } : {}), progress: snapshotId } });
  test(`${field} 仅复用同一对象同一版本的图，无图和切换不会串图`, async () => {
    const { receive, refresh, requests, states } = setup();
    receive(snapshot(1, '甲', 1, '原图'));
    const metadata = snapshot(2, '甲', 1);
    receive(metadata);
    assert.equal(states.at(-1)[field].imageData, '原图');
    assert.equal(metadata[field].imageData, undefined, '不改写收到的元数据');
    assert.equal(requests.length, 0);
    receive(snapshot(3, '乙', 1));
    assert.equal(requests.length, 1);
    const restored = refresh();
    requests[0].resolve({ ok: true, value: snapshot(4, '乙', 1, '新图') });
    await restored;
    assert.equal(states.at(-1)[field].imageData, '新图');
    receive(snapshot(5, '乙', 2));
    assert.equal(requests.length, 2);
    receive({ snapshotId: 7, [field]: null });
    const stale = refresh();
    requests[1].resolve({ ok: true, value: snapshot(6, '乙', 2, '过期图') });
    await stale;
    assert.equal(states.at(-1)[field], null);
    assert.equal(states.length, 4);
  });

  test(`${field} 首份图片丢失时合并恢复，迟到的图片只补最新进度`, async () => {
    const { receive, refresh, requests, states } = setup();
    receive(snapshot(2, '甲', 10));
    receive(snapshot(4, '甲', 10));
    assert.equal(requests.length, 1);
    const restored = refresh();
    requests[0].resolve({ ok: true, value: snapshot(3, '甲', 10, '原图') });
    await restored;
    assert.deepEqual(states, [{ [field]: { id: '甲', imageVersion: 10, imageData: '原图', progress: 4 } }]);
    assert.equal(requests.length, 1);
    receive(snapshot(1, '乙', 9, '旧图'));
    assert.equal(states.length, 1);
  });

  test(`${field} 启动期间切换目标时忽略旧回执，对新图重新请求一次`, async () => {
    const { receive, refresh, requests, states } = setup();
    const initial = refresh();
    receive(snapshot(3, '乙', 20));
    requests[0].resolve({ ok: true, value: snapshot(1, '甲', 10, '旧图') });
    await initial;
    assert.equal(states.length, 0);
    assert.equal(requests.length, 2);
    const restored = refresh();
    requests[1].resolve({ ok: true, value: snapshot(4, '乙', 20, '当前图') });
    await restored;
    assert.equal(states.at(-1)[field].imageData, '当前图');
  });

  test(`${field} 缺图恢复失败不保留上一张图，主窗重试或辅助窗下一次有效变化能恢复`, async () => {
    const { receive, refresh, requests, states } = setup();
    receive(snapshot(1, '甲', 1, '旧图'));
    receive(snapshot(2, '乙', 2));
    const first = refresh();
    requests[0].resolve({ ok: false, error: '读取失败' });
    await first;
    assert.equal(states.at(-1)[field]?.imageData, undefined);
    if (field === 'session') assert.equal(states.at(-1).session.id, '乙');
    else assert.equal(states.at(-1)[field], null);
    assert.equal(requests.length, 1);
    receive(snapshot(3, '乙', 2));
    assert.equal(requests.length, field === 'session' ? 1 : 2);
    const second = refresh();
    requests[1].resolve({ ok: true, value: snapshot(4, '乙', 2, '补图') });
    await second;
    assert.equal(states.at(-1)[field].imageData, '补图');
  });
}

test('框选正在启动时先收到更新元数据，迟到的首张 JPEG 补给最新进度并且不多请求', async () => {
  const { receive, refresh, requests, states } = setup();
  const pending = refresh({ subscribed: true });
  const capture = { id: '框选', imageVersion: 5 };
  receive({ snapshotId: 2, capture, captureMode: 'translate' });
  requests[0].resolve({ ok: true, value: { snapshotId: 1, capture: { ...capture, imageData: 'JPEG' }, captureMode: 'explain' } });
  await pending;
  assert.equal(requests.length, 1);
  assert.deepEqual(states, [{ capture: { ...capture, imageData: 'JPEG' }, captureMode: 'translate' }]);
});

function explanation(snapshotId, id = '甲', content = '') {
  return { snapshotId, view: 'explain', session: { id, activeMode: 'visual', imageVersion: 7, imageData: '原图',
    threads: { visual: { status: 'streaming', draft: '本地草稿', messages: [
      { id: '问题', role: 'user', content: '分析材料' },
      { id: '回答', role: 'assistant', status: 'streaming', content, search: { status: 'complete', sources: ['引用'] } },
    ] } } } };
}

const answer = (snapshotId, content, overrides) => ({ snapshotId,
  answer: { base: 1, id: '甲', mode: 'visual', messageId: '回答', content, updatedAt: 10, lastActivityAt: 8, ...overrides } });

test('累计正文跨过中间片段并忽略迟到更新，只替换本次回答，不覆盖本地状态或修改前一帧', () => {
  const { receive, states, requests } = setup();
  receive(explanation(1));
  states[0].session.webSearchEnabled = true;
  receive(answer(2, '甲'));
  receive(answer(4, '甲乙丙'));
  receive(answer(3, '甲乙'));
  const last = states.at(-1).session;
  assert.equal(states.length, 3);
  assert.equal(states[1].session.threads.visual.messages.at(-1).content, '甲');
  assert.equal(last.threads.visual.messages.at(-1).content, '甲乙丙');
  assert.deepEqual(last.threads.visual.messages.at(-1).search.sources, ['引用']);
  assert.equal(last.webSearchEnabled, true);
  assert.equal(last.threads.visual.draft, '本地草稿');
  assert.equal(last.imageData, '原图');
  assert.equal(last.lastActivityAt, 8);
  assert.equal(requests.length, 0);
});

test('回答依赖的整份状态丢失时合并恢复，忽略较早的启动回执和跨会话内容', async () => {
  const { receive, states, refresh, requests } = setup();
  const initial = refresh({ subscribed: true });
  receive(answer(3, '乙', { base: 2, id: '乙' }));
  receive(answer(4, '乙的新回复', { base: 2, id: '乙' }));
  requests[0].resolve({ ok: true, value: explanation(1) });
  await initial;
  assert.equal(states.length, 0);
  assert.equal(requests.length, 2);
  const restored = refresh();
  requests[1].resolve({ ok: true, value: explanation(5, '乙', '乙的新回复') });
  await restored;
  assert.equal(states.at(-1).session.id, '乙');
  receive(answer(6, '不应写入乙', { base: 5 }));
  assert.equal(requests.length, 3);
  receive(explanation(8, '丙', '切换后'));
  const late = refresh();
  requests[2].resolve({ ok: true, value: explanation(7, '乙') });
  await late;
  assert.equal(states.length, 2);
  assert.equal(states.at(-1).session.id, '丙');
});

test('缺图过程中收到累计正文，补图失败后显示新会话及全文，保留手动重试且不会每片重试', async () => {
  const { receive, states, refresh, requests } = setup();
  receive(explanation(1));
  const changed = explanation(3, '乙');
  delete changed.session.imageData;
  changed.session.imageVersion = 8;
  receive(changed);
  const frame = (id, text) => answer(id, text, { id: '乙', base: 3 });
  receive(frame(4, '首段'));
  const pending = refresh();
  requests[0].resolve({ ok: false, error: '补图失败' });
  await pending;
  const last = () => states.at(-1).session;
  assert.equal(last().id, '乙');
  assert.equal(last().imageData, undefined);
  assert.equal(last().threads.visual.messages.at(-1).content, '首段');
  receive(frame(5, '第二段'));
  assert.equal(requests.length, 1);
  assert.equal(last().threads.visual.messages.at(-1).content, '第二段');
  const restored = refresh();
  receive(frame(7, '最后一段'));
  const image = explanation(6, '乙', '迟到的正文');
  Object.assign(image.session, { imageVersion: 8, imageData: '新图' });
  requests[1].resolve({ ok: true, value: image });
  await restored;
  assert.equal(last().imageData, '新图');
  assert.equal(last().threads.visual.messages.at(-1).content, '最后一段');
  receive(frame(8, '下一段'));
  assert.equal(last().threads.visual.messages.at(-1).content, '下一段');
  assert.equal(requests.length, 2);
});

test('错误的基线、模式、消息或已停止状态不会接收正文', async () => {
  for (const bad of [{ base: 0 }, { mode: 'context' }, { messageId: '另一条' }, { stopped: true }]) {
    const { receive, states, requests, refresh } = setup();
    const first = explanation(1);
    if (bad.stopped) first.session.threads.visual.messages.at(-1).status = 'stopped';
    receive(first);
    receive(answer(2, '不应出现', bad));
    assert.equal(states.length, 1);
    assert.equal(requests.length, 1);
    const pending = refresh();
    requests[0].resolve({ ok: false });
    await pending;
    receive(answer(3, '不重试同一份缺失快照', bad));
    assert.equal(requests.length, 1);
  }
});

test('普通状态逐字段比较，包括对象键变化、数组顺序、嵌套消息和图片内容', () => {
  const before = { text: '材料', nested: { messages: ['甲', '乙'], imageData: '原图' } };
  assert.ok(sameContent(before, { nested: { imageData: '原图', messages: ['甲', '乙'] }, text: '材料' }));
  assert.ok(!sameContent(before, { ...before, error: '保存失败' }));
  assert.ok(!sameContent(before, { ...before, nested: { ...before.nested, messages: ['乙', '甲'] } }));
  assert.ok(!sameContent(before, { ...before, nested: { ...before.nested, imageData: '新图' } }));
  assert.ok(!sameContent([], {}));
  assert.ok(!sameContent({ a: undefined }, { b: undefined }));
});
