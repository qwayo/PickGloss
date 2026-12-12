'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
let createStateReceiver, sameContent;
test.before(async () => { ({ createStateReceiver, sameContent } = await import('../../src/renderer/state-receiver.mjs')); });

function setup() {
  const states = [], requests = [];
  const receiver = createStateReceiver({ apply: value => states.push(value), bootstrap: () => {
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

test('普通状态逐字段比较，包括对象键变化、数组顺序、嵌套消息和图片内容', () => {
  const before = { text: '材料', nested: { messages: ['甲', '乙'], imageData: '原图' } };
  assert.ok(sameContent(before, { nested: { imageData: '原图', messages: ['甲', '乙'] }, text: '材料' }));
  assert.ok(!sameContent(before, { ...before, error: '保存失败' }));
  assert.ok(!sameContent(before, { ...before, nested: { ...before.nested, messages: ['乙', '甲'] } }));
  assert.ok(!sameContent(before, { ...before, nested: { ...before.nested, imageData: '新图' } }));
  assert.ok(!sameContent([], {}));
  assert.ok(!sameContent({ a: undefined }, { b: undefined }));
});
