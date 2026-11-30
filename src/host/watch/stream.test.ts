import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createEarlySpeak } from './stream';

function harness(startedAt = 1_000) {
  const fired: { say: string; imp: number; note: string; wait: number }[] = [];
  let clock = startedAt;
  const early = createEarlySpeak({
    startedAt,
    now: () => clock,
    fire: (say, imp, note, wait) => {
      fired.push({ say, imp, note, wait });
    },
  });
  return {
    early,
    fired,
    at: (ms: number) => {
      clock = ms;
    },
  };
}

test('第一行话 + 重要性就够开口，不等现况', () => {
  const h = harness();
  h.at(1_120);
  h.early.push('3 | 要说的话：这代码写得挺顺\n');
  assert.deepEqual(h.fired, []);
  h.early.push('2 | 2\n');
  assert.deepEqual(h.fired, [{ say: '这代码写得挺顺', imp: 2, note: '', wait: 120 }]);
  assert.equal(h.early.fired(), true);
});

test('重要性先到也能开，关键点带着走', () => {
  const h = harness();
  h.early.push('2 | 3\n');
  assert.deepEqual(h.fired, []);
  h.early.push('1 | 他在改测试\n3 | 又绿了\n');
  assert.deepEqual(h.fired, [{ say: '又绿了', imp: 3, note: '他在改测试', wait: 0 }]);
});

test('只说一遍：后面再来话也不重复开口', () => {
  const h = harness();
  h.early.push('3 | 第一句\n2 | 2\n3 | 第二句\n');
  assert.equal(h.fired.length, 1);
  assert.equal(h.fired[0]!.say, '第一句');
  assert.equal(h.early.say(), '第二句', '内部仍记最新一句，供宿主记日志');
});

test('半行不会提前解析（增量切在中间）', () => {
  const h = harness();
  h.early.push('3 | 这句');
  h.early.push('话还没完');
  assert.deepEqual(h.fired, []);
  h.early.push('\n2 | 1\n');
  assert.deepEqual(h.fired, [{ say: '这句话还没完', imp: 1, note: '', wait: 0 }]);
});

test('占位符和空行不算话', () => {
  const h = harness();
  h.early.push('3 | -\n2 | 2\n');
  assert.deepEqual(h.fired, []);
  assert.equal(h.early.say(), '');
  h.early.push('3 | ——\n');
  assert.equal(h.early.say(), '');
});

test('重要性只认 1–3，其余按 2', () => {
  const h = harness();
  h.early.push('3 | 说一句\n2 | 9\n');
  assert.equal(h.fired[0]!.imp, 2);
  assert.equal(h.early.imp(), 2);
});

test('只说重要性不给话：一直不开口', () => {
  const h = harness();
  h.early.push('2 | 3\n1 | 关键点\n');
  assert.deepEqual(h.fired, []);
  assert.equal(h.early.note(), '关键点');
});

test('认不出的行直接跳过，不打断后续解析', () => {
  const h = harness();
  h.early.push('随便写点什么\n====\n3 | 还是能说\n2 | 1\n');
  assert.equal(h.fired.length, 1);
  assert.equal(h.fired[0]!.say, '还是能说');
});

test('要说的话前面的前缀都被剥掉（要说的话 / 说话 / say）', () => {
  for (const prefix of ['要说的话：', '说话:', 'say ']) {
    const h = harness();
    h.early.push('3 | ' + prefix + '你好\n2 | 2\n');
    assert.equal(h.fired[0]!.say, '你好', prefix);
  }
});
