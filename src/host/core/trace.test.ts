import test from 'node:test';
import assert from 'node:assert/strict';
import { createTraceStore } from './trace.ts';

test('trace：按 kind/path 计数，环形缓冲淘汰时同步减计数', () => {
  let tick = 0;
  const trace = createTraceStore({ capacity: 3, now: () => ++tick });

  trace.record({ kind: 'say.write', path: 'host.chat', petId: 'main' });
  trace.record({ kind: 'say.skip', path: 'host.ear', petId: 'main' });
  trace.record({ kind: 'say.write', path: 'host.now', petId: 'main' });

  assert.equal(trace.count('say.write'), 2);
  assert.equal(trace.count('say.write', 'host.chat'), 1);
  assert.equal(trace.summary().total, 3);
  assert.equal(trace.snapshot().length, 3);

  trace.record({ kind: 'say.clear', path: 'host.clear', petId: 'main' });

  assert.equal(trace.count('say.write', 'host.chat'), 0, '最旧的事件被淘汰后计数也要减');
  assert.equal(trace.count('say.skip', 'host.ear'), 1);
  assert.equal(trace.snapshot().length, 3);
});

test('trace：model.usage 记真实三数，prompt 只记长度', () => {
  const trace = createTraceStore();
  trace.record({ kind: 'model.usage', path: 'chat', inputTokens: 21, outputTokens: 4, totalTokens: 25 });
  trace.record({ kind: 'prompt', path: 'chat', chars: 128 });
  const [usage, prompt] = trace.snapshot();
  assert.deepEqual(
    { input: usage!.inputTokens, output: usage!.outputTokens, total: usage!.totalTokens },
    { input: 21, output: 4, total: 25 },
  );
  assert.equal(prompt!.chars, 128);
  assert.equal('text' in usage!, false, 'trace 不落提示词正文');
});

test('trace：快照是副本，reset 清空，format 带总数', () => {
  const trace = createTraceStore();
  trace.record({ kind: 'say.write', path: 'host.chat' });
  const snapshot = trace.snapshot();
  snapshot[0]!.kind = 'tampered';
  assert.equal(trace.snapshot()[0]!.kind, 'say.write');

  assert.match(trace.format(1), /^trace total=1 /u);
  trace.reset();
  assert.equal(trace.summary().total, 0);
  assert.deepEqual(trace.snapshot(), []);
});
