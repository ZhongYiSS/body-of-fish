import assert from 'node:assert/strict';
import test from 'node:test';
import { createHintBoard } from './hint-board.ts';

test('同 id 后写覆盖前写，旧租约收不掉新灯', () => {
  const board = createHintBoard();
  const old = board.set('watch', '【在看】', 'task', 0, 1_000);
  const fresh = board.set('watch', '【在看】', 'task', 0, 1_100);

  assert.equal(board.clear('watch', old), false, '旧租约不能收新灯');
  assert.equal(board.list().length, 1);
  assert.equal(board.list()[0]?.at, 1_100);
  assert.equal(board.clear('watch', fresh), true);
  assert.equal(board.list().length, 0);
});

test('旧定时器到点只清自己那一版，不清后来覆盖的那版', () => {
  const board = createHintBoard();
  const old = board.set('watch', '【在看】', 'task', 100, 1_000);
  board.set('watch', '【在看】', 'task', 0, 1_050);

  assert.equal(board.prune(1_200), false, '新条目没有 TTL，不该被旧条目连坐');
  assert.equal(board.list().length, 1);
  assert.equal(board.clear('watch', old), false);
  assert.equal(board.list().length, 1);
});

test('prune 只收当前已经到期的条目', () => {
  const board = createHintBoard();
  board.set('status', '稍等', 'event', 100, 1_000);
  assert.equal(board.prune(1_099), false);
  assert.equal(board.list().length, 1);
  assert.equal(board.prune(1_100), true);
  assert.equal(board.list().length, 0);
});

test('不带 token 的 clear 强制收当前条目', () => {
  const board = createHintBoard();
  board.set('ear', '【在听】', 'task', 0, 1_000);
  assert.equal(board.clear('ear'), true);
  assert.equal(board.list().length, 0);
});
