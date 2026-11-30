/**
 * /say-loud 先后票（say/loud-order.ts）的行为测试：
 * 按领票顺序放行、release 幂等、前一张不放行时等到上限自己放行。
 * 不碰真时钟以外的任何依赖。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLoudOrder } from './loud-order';

const tick = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('按领票顺序放行：后一张要等前一张 release', async () => {
  const order = createLoudOrder();
  const first = order.reserve();
  const second = order.reserve();
  const seen: string[] = [];
  void first.turn.then(() => seen.push('first'));
  void second.turn.then(() => seen.push('second'));
  await tick(5);
  assert.deepEqual(seen, ['first'], '第一张立刻放行，第二张还等着');
  first.release();
  await tick(5);
  assert.deepEqual(seen, ['first', 'second']);
  second.release();
});

test('release 幂等：多叫几次也只放行一次', async () => {
  const order = createLoudOrder();
  const first = order.reserve();
  const second = order.reserve();
  first.release();
  first.release();
  first.release();
  await second.turn;
  assert.equal(second.timedOut(), false);
  second.release();
});

test('前一张一直不放行：等到上限自己放行，并标 timedOut', async () => {
  const order = createLoudOrder(20);
  const first = order.reserve();
  const second = order.reserve();
  const t0 = Date.now();
  await second.turn;
  assert.equal(second.timedOut(), true);
  assert.ok(Date.now() - t0 >= 15, '确实等到了上限');
  first.release();
  second.release();
});
