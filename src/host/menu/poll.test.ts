import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMenuPoller, type MenuPollDeps } from './poll';

type Step = Record<string, string | null> | null | Error;

function setup(steps: Step[]): { deps: MenuPollDeps; calls: string[]; stop: () => void } {
  const calls: string[] = [];
  let i = 0;
  const deps: MenuPollDeps = {
    owner: '本鱼陪伴',
    waitMaxMs: 1,
    poll: async () => {
      const step = steps[i];
      i += 1;
      if (step === undefined) return new Promise(() => {}) as never; // 队列空了：挂在等点击上
      if (step instanceof Error) throw step;
      return step;
    },
    clear: (owner) => calls.push(`clear:${owner}`),
    forget: () => calls.push('forget'),
    refresh: () => calls.push('refresh'),
    action: async (label) => {
      calls.push(`action:${label}`);
      if (label === 'boom') throw new Error('磁盘满了');
    },
    onFail: (label, message) => calls.push(`fail:${label}:${message}`),
    warn: (line) => calls.push(`warn:${line.slice(0, 12)}`),
  };
  const stop = createMenuPoller(deps).start();
  return { deps, calls, stop };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
};

test('起手先刷一次；点到一项就做，做完再刷（撤掉 ✓ 靠这一下）', async () => {
  const { calls } = setup([{ '陪伴 开': 'main' }]);
  await flush();
  assert.deepEqual(calls, ['refresh', 'action:陪伴 开', 'refresh']);
});

test('没点过的项是 null：跳过，不当成点了', async () => {
  const { calls } = setup([{ a: null, b: 'main', c: null }]);
  await flush();
  assert.deepEqual(calls, ['refresh', 'action:b', 'refresh']);
});

test('owner 被清掉（poll 回 null）：先 forget 再重注册，然后继续等', async () => {
  const { calls } = setup([null, { x: 'main' }]);
  await flush();
  assert.deepEqual(calls, ['refresh', 'forget', 'refresh', 'action:x', 'refresh']);
});

test('点击抛错：交给 onFail，轮询不中断（下一次点击照做）', async () => {
  const { calls } = setup([{ boom: 'main' }, { ok: 'main' }]);
  await flush();
  // 抛错是异步回来的：先刷新（这一醒结束），失败提示随后才冒
  assert.deepEqual(calls, [
    'refresh',
    'action:boom',
    'refresh',
    'fail:boom:磁盘满了',
    'action:ok',
    'refresh',
  ]);
});

test('轮询本身抛错：只告警，继续等', async () => {
  const { calls } = setup([new Error('bridge 断了'), { a: 'main' }]);
  await flush();
  assert.deepEqual(calls[0], 'refresh');
  assert.equal((calls[1] ?? '').startsWith('warn:[dsh-pet]'), true); // warn 截到 12 字
  // 抛错时 events 还是 null，会走一次「owner 不在了」的自救（原语义，无害）
  assert.deepEqual(calls.slice(2), ['forget', 'refresh', 'action:a', 'refresh']);
});

test('停掉：清注册，且不再处理后来到达的点击', async () => {
  let release: ((v: Record<string, string | null>) => void) | null = null;
  const calls: string[] = [];
  const deps: MenuPollDeps = {
    owner: '本鱼陪伴',
    waitMaxMs: 1,
    poll: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    clear: (owner) => calls.push(`clear:${owner}`),
    forget: () => calls.push('forget'),
    refresh: () => calls.push('refresh'),
    action: async (label) => {
      calls.push(`action:${label}`);
    },
    onFail: () => calls.push('fail'),
    warn: () => calls.push('warn'),
  };
  const stop = createMenuPoller(deps).start();
  await flush();
  stop();
  assert.deepEqual(calls, ['refresh', 'clear:本鱼陪伴']);
  (release as ((v: Record<string, string | null>) => void) | null)?.({ later: 'main' });
  await flush();
  assert.deepEqual(calls, ['refresh', 'clear:本鱼陪伴']); // 停掉之后到达的点击不处理
});
