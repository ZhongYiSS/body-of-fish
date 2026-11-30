/**
 * 「按住这一眼等他说句话」（see/hold.ts）。
 *
 * 干什么：钉四条口径——开关关/没图/没描述不按、take() 取走即作废、到点静了就补做一次、
 *   一直说着就等到硬上限才补做；补做失败只留痕不抛。
 * 什么时候别用：别在这里测 decideLookHold 的边界（那在 look-hold.test.ts）。
 * 常见坑：一切靠计时器，用例里把 delay/max/tick 都压到几十毫秒，别用默认 8 秒。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLookHold, type LookHoldDeps } from './hold.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function make(over: Partial<LookHoldDeps> = {}) {
  const bubbles: string[] = [];
  const logs: string[] = [];
  const notes: string[] = [];
  const deps: LookHoldDeps = {
    enabled: () => true,
    earPhase: () => 'idle',
    note: (line) => { notes.push(line); },
    bubble: (text) => { bubbles.push(text); },
    log: (line) => { logs.push(line); },
    delayMs: 15,
    tickMs: 5,
    maxMs: 60,
    graceMs: 10,
    ...over,
  };
  return { hold: createLookHold(deps), bubbles, logs, notes };
}

test('开关关 / 没图 / 没描述都不按', async () => {
  const off = make({ enabled: () => false });
  assert.equal(await off.hold.hold('D:/x.png', '在改设置', async () => {}), false);
  const empty = make();
  assert.equal(await empty.hold.hold('', '在改设置', async () => {}), false);
  assert.equal(await empty.hold.hold('D:/x.png', '   ', async () => {}), false);
  // 合并模式：允许没有描述，只要有图
  assert.equal(await empty.hold.hold('D:/x.png', '', async () => {}, { described: false }), true);
});

test('take 取走即作废，再取回 null，且不会替他补做', async () => {
  const { hold, notes } = make({ delayMs: 40 });
  await hold.hold('D:/x.png', '在打游戏', async () => {
    throw new Error('不该补做');
  });
  const got = hold.take();
  assert.equal(got?.shot, 'D:/x.png');
  assert.equal(got?.description, '在打游戏');
  assert.equal(hold.take(), null);
  assert.ok(notes.some((n) => n.includes('先按住')));
  await sleep(60);
});

test('到点静下来：补做一次，然后槽是空的', async () => {
  const { hold } = make();
  let flushed = 0;
  await hold.hold('D:/x.png', '在打游戏', async () => {
    flushed += 1;
  });
  await sleep(60);
  assert.equal(flushed, 1);
  assert.equal(hold.take(), null);
});

test('补做失败只留痕不上抛', async () => {
  const { hold, bubbles, logs } = make();
  await hold.hold('D:/x.png', '在看网页', async () => {
    throw new Error('桥断了');
  });
  await sleep(60);
  assert.equal(bubbles.length, 1);
  assert.ok(bubbles[0].includes('桥断了'));
  assert.ok(logs[0].includes('桥断了'));
});

test('他一直在说：不提前放手，等到硬上限', async () => {
  // 一直说着 → 只能等硬上限。边距给足：全量测试时进程繁忙，sleep(20) 可能真的跨过 30ms 的
  // 上限（原来 maxMs=30 / sleep(20) 就是这么在全量里偶发红的）。
  const { hold } = make({ earPhase: () => 'listen', maxMs: 240, delayMs: 10, tickMs: 5 });
  let flushed = 0;
  await hold.hold('D:/x.png', '在看网页', async () => {
    flushed += 1;
  });
  await sleep(60);
  assert.equal(flushed, 0);
  await sleep(320);
  assert.equal(flushed, 1);
});
