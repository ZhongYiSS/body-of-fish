import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARRY_MAX_CHARS, createSpeakCarry } from './carry.ts';

test('空白不攒；两句并成一句', () => {
  const box = createSpeakCarry();
  box.add('   ');
  assert.equal(box.peek(), '');
  box.add('第一句');
  box.add('第二句');
  assert.equal(box.peek(), '第一句 第二句');
});

test('take 取走并清空', () => {
  const box = createSpeakCarry();
  box.add('要说的话');
  assert.equal(box.take(), '要说的话');
  assert.equal(box.peek(), '');
  assert.equal(box.take(), '');
});

test('只留最后 120 个字（老的先丢）', () => {
  const box = createSpeakCarry();
  box.add('老'.repeat(100));
  box.add('新'.repeat(100));
  const kept = box.peek();
  assert.equal(Array.from(kept).length, CARRY_MAX_CHARS);
  assert.ok(kept.endsWith('新'));
  // 老的先丢：开头只剩 19 个「老」（100+1+100=201，留后 120）
  assert.equal(kept.split('老').length - 1, 19);
});

test('变化回调报的是当前字数', () => {
  const seen: number[] = [];
  const box = createSpeakCarry(CARRY_MAX_CHARS, (chars) => seen.push(chars));
  box.add('一二三');
  assert.deepEqual(seen, [3]);
});
