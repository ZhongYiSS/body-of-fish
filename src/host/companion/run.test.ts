import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_INTERVAL_MS, type CompanionConfig, type CompanionHandle } from '../companion';
import { createCompanionRunner, type CompanionCreateContext, type CompanionRunnerDeps } from './run';

/** 假句柄：只记 start/stop、报自己的状态，不截屏、不说话 */
function fakeHandle(config: CompanionConfig) {
  const state = { started: 0, stopped: 0, running: false, ticks: 0 };
  const handle: CompanionHandle = {
    start: () => {
      state.started += 1;
      state.running = true;
    },
    stop: () => {
      state.stopped += 1;
      state.running = false;
    },
    tickOnce: async () => {
      state.ticks += 1;
      return 'skipped';
    },
    status: () => ({ running: state.running, ticks: state.ticks, idle: 0 }),
  };
  return { handle, state, config };
}

function harness(
  conf: Record<string, unknown> | undefined = {},
  overrides: Partial<CompanionRunnerDeps> = {},
) {
  const created: { ctx: CompanionCreateContext; fake: ReturnType<typeof fakeHandle> }[] = [];
  const remember: number[] = [];
  const deps: CompanionRunnerDeps = {
    petConf: () => conf,
    rememberInterval: (ms) => {
      remember.push(ms);
    },
    chatReady: () => true,
    voiceReady: () => true,
    create: (ctx) => {
      const fake = fakeHandle(ctx.config);
      created.push({ ctx, fake });
      return fake.handle;
    },
    ...overrides,
  };
  return { runner: createCompanionRunner(deps), deps, created, remember };
}

test('第一次开：按配置档位造句柄并 start，running 为真', () => {
  const h = harness({ companion: { intervalMs: 45_000, idleStopAfter: 3, voice: false, prompt: ' 看着点 ' } });
  assert.deepEqual(h.runner.start(), { ok: true });
  assert.equal(h.created.length, 1);
  assert.equal(h.created[0]!.ctx.config.intervalMs, 45_000);
  assert.equal(h.created[0]!.ctx.config.idleStopAfter, 3);
  assert.equal(h.created[0]!.ctx.config.prompt, ' 看着点 ');
  // voice:false → 这一轮不出声（speaks = 嗓子就绪 且 开关没关）
  assert.equal(h.created[0]!.ctx.speaks, false);
  assert.equal(h.created[0]!.ctx.config.voice, false);
  assert.equal(h.created[0]!.fake.state.started, 1);
  assert.equal(h.runner.running(), true);
  assert.equal(h.runner.intervalMs(), 45_000);
});

test('已经在跑且档位没变：不重造，直接回 ok', () => {
  const h = harness({ companion: { intervalMs: 20_000 } });
  h.runner.start();
  assert.deepEqual(h.runner.start(), { ok: true });
  assert.equal(h.created.length, 1);
  assert.equal(h.created[0]!.fake.state.stopped, 0);
});

test('换档：先停旧的，再按新档重开，并把档位写回配置', () => {
  const h = harness({ companion: { intervalMs: 20_000 } });
  h.runner.start();
  assert.deepEqual(h.runner.start(60_000), { ok: true });
  assert.equal(h.created[0]!.fake.state.stopped, 1);
  assert.equal(h.created.length, 2);
  assert.equal(h.created[1]!.ctx.config.intervalMs, 60_000);
  assert.deepEqual(h.remember, [60_000]);
  assert.equal(h.runner.intervalMs(), 60_000);
});

test('没有聊天模型：回一句话，但档位已经记下（菜单要显示配的这一档）', () => {
  const h = harness({ companion: { intervalMs: 30_000 } }, { chatReady: () => false });
  assert.deepEqual(h.runner.start(), { ok: false, message: '未接入聊天模型' });
  assert.equal(h.created.length, 0);
  assert.equal(h.runner.handle(), null);
  assert.equal(h.runner.intervalMs(), 30_000);
});

test('造句柄抛错：回错误信息，句柄清空', () => {
  const h = harness({ companion: { intervalMs: 15_000 } }, {
    create: () => {
      throw new Error('截屏器起不来');
    },
  });
  assert.deepEqual(h.runner.start(), { ok: false, message: '截屏器起不来' });
  assert.equal(h.runner.handle(), null);
  assert.equal(h.runner.running(), false);
});

test('stop：停句柄、清档位；再 start 重新造', () => {
  const h = harness({ companion: { intervalMs: 20_000 } });
  h.runner.start();
  h.runner.stop();
  assert.equal(h.created[0]!.fake.state.stopped, 1);
  assert.equal(h.runner.handle(), null);
  assert.equal(h.runner.intervalMs(), 0);
  h.runner.start();
  assert.equal(h.created.length, 2);
});

test('configuredMs：没配就回落默认，配了就照配的（关着也读得到）', () => {
  assert.equal(harness(undefined).runner.configuredMs(), DEFAULT_INTERVAL_MS);
  assert.equal(harness({}).runner.configuredMs(), DEFAULT_INTERVAL_MS);
  assert.equal(harness({ companion: { intervalMs: 'abc' } }).runner.configuredMs(), DEFAULT_INTERVAL_MS);
  assert.equal(harness({ companion: { intervalMs: 45_000 } }).runner.configuredMs(), 45_000);
});

test('speaks：嗓子没就绪时不出声；voice 缺省按出声算', () => {
  const h = harness({ companion: { intervalMs: 20_000 } });
  h.runner.start();
  assert.equal(h.created[0]!.ctx.speaks, true);
  assert.equal(h.created[0]!.ctx.voiceReady, true);

  const silent = harness({ companion: { intervalMs: 20_000 } }, { voiceReady: () => false });
  silent.runner.start();
  assert.equal(silent.created[0]!.ctx.speaks, false);
});

test('ticks 透传句柄自己的计数；没开时是 0', () => {
  const h = harness({ companion: { intervalMs: 20_000 } });
  assert.equal(h.runner.ticks(), 0);
  h.runner.start();
  h.created[0]!.fake.state.ticks = 7;
  assert.equal(h.runner.ticks(), 7);
});

test('档位传 0 / NaN 当没指定，不写配置', () => {
  const h = harness({ companion: { intervalMs: 25_000 } });
  h.runner.start(0);
  assert.equal(h.created[0]!.ctx.config.intervalMs, 25_000);
  assert.deepEqual(h.remember, []);
  h.runner.stop();
  h.runner.start(Number.NaN);
  assert.equal(h.created[1]!.ctx.config.intervalMs, 25_000);
  assert.deepEqual(h.remember, []);
});
