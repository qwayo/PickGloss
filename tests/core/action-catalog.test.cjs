'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('../../src/core/action-catalog.cjs');
const { renderBlock, extractBlock } = require('../../scripts/generate-preload-actions.cjs');

test('动作目录登记唯一名称并只引用已知窗口', () => {
  assert.deepEqual(catalog.SURFACES, ['panel', 'orb', 'selection', 'menu', 'capture', 'translation', 'translation-overlay']);
  assert.equal(new Set(catalog.ACTION_NAMES).size, catalog.ACTION_NAMES.length, '动作名称不能重复');
  for (const entry of catalog.ACTIONS) {
    for (const surface of entry.surfaces) assert.ok(catalog.SURFACES.includes(surface), `${entry.name} 引用了未知窗口 ${surface}`);
    if (entry.internal) assert.deepEqual(entry.surfaces, [], `${entry.name} 是内部动作，不能暴露给窗口`);
    else assert.ok(entry.surfaces.length > 0, `${entry.name} 必须至少允许一个窗口`);
  }
});

test('授权判断覆盖全部窗口，未知动作一律拒绝', () => {
  for (const surface of catalog.SURFACES) assert.equal(catalog.can(surface, 'bootstrap'), true, `${surface} 应能启动`);
  assert.equal(catalog.can('panel', 'orb-drag'), false);
  assert.equal(catalog.can('orb', 'orb-drag'), true);
  assert.equal(catalog.can('menu', 'save-settings'), false);
  assert.equal(catalog.can('capture', 'capture-done'), true);
  assert.equal(catalog.can('translation-overlay', 'bootstrap'), true);
  assert.equal(catalog.can('translation-overlay', 'open-link'), false);
  for (const surface of catalog.SURFACES) assert.equal(catalog.can(surface, 'translation-source-invalid'), false, '内部动作不接受窗口调用');
  assert.equal(catalog.can(null, 'bootstrap'), false);
  assert.equal(catalog.can('panel', '不存在的动作'), false);
});

test('内部动作保留在目录中，但不进入渲染进程白名单', () => {
  for (const name of ['translation-source-invalid', 'translation-source-closed']) {
    assert.ok(catalog.ACTION_NAMES.includes(name));
    assert.equal(catalog.RENDERER_ACTIONS.includes(name), false);
  }
  assert.equal(catalog.RENDERER_ACTIONS.length, catalog.ACTION_NAMES.length - 2);
});

test('preload 白名单由动作目录生成且可复现', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/preload.cjs'), 'utf8');
  const block = extractBlock(source);
  assert.equal(block, renderBlock(), '白名单已过期，请运行 node scripts/generate-preload-actions.cjs');
  const names = [...block.matchAll(/'([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(names, catalog.RENDERER_ACTIONS);
});

test('处理器映射必须完整覆盖目录，多余或缺失都会失败', async () => {
  const complete = Object.fromEntries(catalog.ACTION_NAMES.map(name => [name, () => name]));
  const registry = catalog.createActionRegistry(complete);
  assert.equal(await registry.invoke('bootstrap'), 'bootstrap');
  assert.equal(await registry.invoke('translation-source-invalid'), 'translation-source-invalid');
  await assert.rejects(registry.invoke('不存在的动作'), /不支持此操作/);
  assert.throws(() => catalog.createActionRegistry({ ...complete, bootstrap: undefined }), /缺少处理器：bootstrap/);
  assert.throws(() => catalog.createActionRegistry({ ...complete, 额外动作: () => {} }), /未登记的动作：额外动作/);
  assert.deepEqual(registry.rendererActions, catalog.RENDERER_ACTIONS);
});
