import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBootTimers, type BootAutoVerdict } from './boot';

function fake() {
  const timers: Array<{ id: number; fn: () => void; ms: number; live: boolean }> = [];
  let next = 0;
  const calls: string[] = [];
  const auto: BootAutoVerdict[] = [];
  return {
    timers,
    calls,
    auto,
    deps(extra: Record<string, unknown> = {}) {
      return {
        bridgeTick: () => calls.push('bridge'),
        tuneTick: () => calls.push('tune'),
        autoTick: () => auto.shift() ?? 'retry',
        cleanups: () => [
          () => {
            calls.push('cleanup');
            return Promise.resolve();
          },
        ],
        setTimer: (fn: () => void, ms: number) => {
          const id = next;
          next += 1;
          timers.push({ id, fn, ms, live: true });
          return id;
        },
        clearTimer: (handle: unknown) => {
          const hit = timers.find((t) => t.id === handle);
          if (hit) hit.live = false;
          calls.push(`clear:${String(handle)}`);
        },
        ...extra,
      };
    },
  };
}

test('起手先问一次桥；三只 timer 按 20 秒 / 5 秒 / 5 秒挂上', () => {
  const f = fake();
  createBootTimers(f.deps()).start();
  assert.deepEqual(f.calls, ['bridge', 'cleanup']);
  assert.deepEqual(f.timers.map((t) => t.ms), [20_000, 5_000, 5_000]);
});

test('到点就跑：桥 tick 与调参 tick 各跑各的', () => {
  const f = fake();
  createBootTimers(f.deps()).start();
  f.timers[0].fn();
  f.timers[1].fn();
  assert.deepEqual(f.calls, ['bridge', 'cleanup', 'bridge', 'tune']);
});

test('自恢复一直 retry：试满 12 次自己停（不无限刷）', () => {
  const f = fake();
  createBootTimers(f.deps()).start();
  const autoTimer = f.timers[2];
  for (let i = 0; i < 12; i += 1) autoTimer.fn();
  assert.equal(autoTimer.live, false);
  assert.equal(f.calls.filter((c) => c === 'clear:2').length, 1);
});

test('自恢复起来了立刻停（不再试第二次）', () => {
  const f = fake();
  f.auto.push('started');
  createBootTimers(f.deps()).start();
  const autoTimer = f.timers[2];
  autoTimer.fn();
  assert.equal(autoTimer.live, false);
});

test('配置里没开自恢复（stop）：第一拍就停', () => {
  const f = fake();
  f.auto.push('stop');
  createBootTimers(f.deps()).start();
  f.timers[2].fn();
  assert.equal(f.timers[2].live, false);
});

test('自动重试次数可调（3 拍就停）', () => {
  const f = fake();
  createBootTimers(f.deps({ autoTries: 3 })).start();
  const autoTimer = f.timers[2];
  for (let i = 0; i < 3; i += 1) autoTimer.fn();
  assert.equal(autoTimer.live, false);
});

test('清理失败不冒泡（落盘删不掉不能影响开机）', async () => {
  const f = fake();
  const deps = f.deps({
    cleanups: () => [
      () => Promise.reject(new Error('EBUSY')),
      () => {
        f.calls.push('second');
        return Promise.resolve();
      },
    ],
  });
  createBootTimers(deps).start();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(f.calls, ['bridge', 'second']);
});

test('停掉：三只 timer 全清', () => {
  const f = fake();
  const stop = createBootTimers(f.deps()).start();
  stop();
  assert.deepEqual(f.timers.map((t) => t.live), [false, false, false]);
  f.timers[0].fn(); // 清掉之后回调再被调到也不该炸（真实 setInterval 不会再调，这里验的是幂等）
  assert.deepEqual(f.calls.slice(0, 2), ['bridge', 'cleanup']);
});
