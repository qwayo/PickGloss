'use strict';

// 预加载脚本运行在沙箱中，不能 require 本地模块，因此白名单在构建前生成。
// 用法：node scripts/generate-preload-actions.cjs [--check]
const fs = require('node:fs');
const path = require('node:path');
const { RENDERER_ACTIONS } = require('../src/core/action-catalog.cjs');

const START = '// <pickgloss-actions>';
const END = '// </pickgloss-actions>';
const target = path.join(__dirname, '../src/preload.cjs');

function renderBlock(names = RENDERER_ACTIONS) {
  const lines = [];
  for (let index = 0; index < names.length; index += 6) {
    lines.push('  ' + names.slice(index, index + 6).map(name => `'${name}'`).join(', ') + ',');
  }
  return [
    START,
    '// 由 scripts/generate-preload-actions.cjs 根据 src/core/action-catalog.cjs 生成，请勿手工修改。',
    'const allowed = new Set([',
    ...lines,
    ']);',
    END,
  ].join('\n');
}

function extractBlock(source) {
  const start = source.indexOf(START), end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error('preload.cjs 缺少动作白名单生成标记。');
  return source.slice(start, end + END.length);
}

function main() {
  const check = process.argv.includes('--check');
  const source = fs.readFileSync(target, 'utf8');
  const expected = renderBlock();
  if (extractBlock(source) === expected) {
    console.log('preload 动作白名单已是最新。');
    return;
  }
  if (check) {
    console.error('preload 动作白名单与动作目录不一致，请运行 node scripts/generate-preload-actions.cjs。');
    process.exitCode = 1;
    return;
  }
  const start = source.indexOf(START), end = source.indexOf(END);
  fs.writeFileSync(target, source.slice(0, start) + expected + source.slice(end + END.length), 'utf8');
  console.log('已更新 preload 动作白名单。');
}

if (require.main === module) main();

module.exports = { START, END, renderBlock, extractBlock };
