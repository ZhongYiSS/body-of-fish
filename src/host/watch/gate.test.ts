import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WATCH_SAY_MAX, createWatchGate, type WatchGateDeps } from './gate';

function harness(overrides: Partial<WatchGateDeps> = {}) {
  let clock = 1_000_000;
  const said: string[] = [];
  const traces: string[] = [];
  const handoffs: string[] = [];
  let handoffOn = false;
  const deps: WatchGateDeps = {
    gapMs: () => 45_000,
    fallbackMs: () => 180_000,
    handoff: async (note) => {
      handoffs.push(note);
      return handoffOn;
    },
    say: (text) => {
      said.push(text);
    },
    trace: (line) => {
      traces.push(line);
    },
    now: () => clock,
    ...overrides,
  };
  const gate = createWatchGate(deps);
  return {
    gate,
    said,
    traces,
    handoffs,
    advance: (ms: number) => {
      clock += ms;
    },
    setHandoff: (on: boolean) => {
      handoffOn = on;
    },
    clock: () => clock,
  };
}

test('第一次开口：没说过就免闸，说了就记账', async () => {
  const h = harness();
  assert.equal(h.gate.lastAt(), 0);
  assert.equal(await h.gate.open('他在改代码', '看到改代码'), 'said');
  assert.deepEqual(h.said, ['他在改代码']);
  assert.equal(h.gate.lastSaid(), '他在改代码');
  assert.equal(h.gate.lastAt(), h.clock());
  assert.equal(h.gate.sinceLast(), 0);
});

test('离上一句太近：回 gap，不开口也不记账', async () => {
  const h = harness();
  await h.gate.open('第一句', 'n1');
  h.advance(10_000);
  assert.equal(await h.gate.open('第二句', 'n2'), 'gap');
  assert.deepEqual(h.said, ['第一句']);
  assert.equal(h.gate.lastSaid(), '第一句');
  assert.equal(h.gate.sinceLast(), 10_000);
});

test('隔够了就能说：间隔闸按 gapMs 走', async () => {
  const h = harness();
  await h.gate.open('第一句', 'n1');
  h.advance(44_999);
  assert.equal(await h.gate.open('第二句', 'n2'), 'gap');
  h.advance(1);
  assert.equal(await h.gate.open('第二句', 'n2'), 'said');
  assert.deepEqual(h.said, ['第一句', '第二句']);
});

test('太久没开口：3 分钟兜底免掉间隔闸', async () => {
  const h = harness();
  await h.gate.open('很久以前', 'n1');
  h.advance(180_000);
  assert.equal(await h.gate.open('现在这句', 'n2'), 'said');
});

test('接入 DSH：回 bridge、身体不出声、但时间照记', async () => {
  const h = harness();
  h.setHandoff(true);
  assert.equal(await h.gate.open('他在看视频', '看到视频'), 'bridge');
  assert.deepEqual(h.said, []);
  assert.deepEqual(h.handoffs, ['看到视频']);
  assert.deepEqual(h.traces, ['[watch] 交给 DSH 会话']);
  assert.equal(h.gate.lastAt(), h.clock());
  // 交出去也算「刚开过口」，紧接着的一句仍被间隔闸挡住
  h.advance(1_000);
  assert.equal(await h.gate.open('第二句', 'n2'), 'gap');
});

test('空话：回 empty，不碰状态', async () => {
  const h = harness();
  assert.equal(await h.gate.open('', 'n'), 'empty');
  assert.equal(h.gate.lastAt(), 0);
  assert.deepEqual(h.said, []);
});

test('超过 60 字截断：气泡念得完', async () => {
  const h = harness();
  const long = '一'.repeat(100);
  await h.gate.open(long, 'n');
  assert.equal(h.said[0]!.length, WATCH_SAY_MAX + 1);
  assert.equal(h.said[0], '一'.repeat(WATCH_SAY_MAX) + '…');
  assert.equal(h.gate.lastSaid(), h.said[0]);
});

test('reset：新一轮看护清零，第一次又免闸', async () => {
  const h = harness();
  await h.gate.open('第一轮说的', 'n');
  h.gate.reset();
  assert.equal(h.gate.lastAt(), 0);
  assert.equal(h.gate.lastSaid(), '');
  assert.equal(h.gate.sinceLast(), 0);
  assert.equal(await h.gate.open('第二轮第一句', 'n2'), 'said');
});

test('间隔与兜底都从 deps 现读（改配置立刻生效）', async () => {
  let gap = 10_000;
  const h = harness({ gapMs: () => gap });
  await h.gate.open('第一句', 'n');
  h.advance(11_000);
  gap = 60_000;
  assert.equal(await h.gate.open('第二句', 'n2'), 'gap');
});
