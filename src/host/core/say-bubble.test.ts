import test from 'node:test';
import assert from 'node:assert/strict';
import { createSayBubbleStore } from './say-bubble.ts';
import { createTraceStore } from './trace.ts';

test('say 叶子：write 和 clear 都走同一个 writePet，并各记一条 trace', () => {
  const writes: Array<{ petId: string; leaf: string; data: unknown }> = [];
  const trace = createTraceStore();
  const store = createSayBubbleStore({
    writePet: (petId, leaf, data) => {
      writes.push({ petId, leaf, data });
    },
    trace,
  });

  store.write('main', { text: '你好' }, 'host.chat');
  store.clear('main', 'host.clear');

  assert.deepEqual(writes, [
    { petId: 'main', leaf: 'say', data: { text: '你好' } },
    { petId: 'main', leaf: 'say', data: { clear: true } },
  ]);
  assert.equal(trace.count('say.write', 'host.chat'), 1);
  assert.equal(trace.count('say.clear', 'host.clear'), 1);
  assert.equal(trace.snapshot()[0]?.chars, 2);
});
