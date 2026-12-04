/**
 * 前端 SSE 收口契约（2026-12-04 副气泡租约）：
 * 宿主已单独发 event: hint（带 offset/size），前端必须接这条，不能只靠 state diff 补。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const code = readFileSync(join(import.meta.dirname, '..', '..', 'runtime', 'electron-helper', 'events.js'), 'utf8');

test('前端订阅 hint 快照，并复用 applyHintData', () => {
  assert.match(code, /source\.addEventListener\('hint',/u, '没监听 hint 事件');
  assert.ok(code.includes("applyHintData(String(data.pet ?? ''), data)"), 'hint 事件没交给渲染函数');
  assert.ok(code.includes('function applyHintData(petId, data)'), '缺少可复用的 hint 渲染函数');
  assert.ok(code.includes('function applyHintLeaf(petId, leaf)'), 'state diff 的旧入口要保留');
});
