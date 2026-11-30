/**
 * 自检（routes/self-check.ts）的行为测试：六项怎么拼、判不了的不算失败、
 * 合并模式与老识图两条分支、POST 才冒气泡、探测抛错折 200+self-check-error。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleSelfCheckRoute, type SelfCheckRouteDeps } from './self-check';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
type Report = { ok: boolean; pass: number; total: number; info: number; message: string; items: { key: string; ok: boolean | null; detail: string }[] };
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<SelfCheckRouteDeps> = {}) {
  const bubbles: string[] = [];
  const deps: SelfCheckRouteDeps = {
    chatModelReady: () => true,
    standaloneAiReady: () => false,
    lookVisionWithChat: () => false,
    lookModelSeesImages: async () => true,
    eyesAvailable: () => ({ ready: true }),
    voiceAvailable: () => ({ ready: true }),
    earPhase: () => ({ phase: 'idle', at: Date.now() }),
    refreshBridge: async () => ({ available: true, enabled: true }),
    bridgeUrl: () => 'http://127.0.0.1:3080/dsh-pet-7340',
    todayRounds: async () => 12,
    bubble: async (text) => { bubbles.push(text); },
    ...over,
  };
  return { deps, bubbles };
}

const run = (method: string, deps: SelfCheckRouteDeps, rest = 'self-check') =>
  handleSelfCheckRoute(rest, method, deps);

describe('自检：形状与收尾', () => {
  it('六项齐、全通 → ok:true 且 message 是「自检 6/6 通了」', async () => {
    const { deps } = makeDeps();
    const report = asJson(await run('GET', deps)).obj as Report;
    assert.equal(report.ok, true);
    assert.deepEqual(report.items.map((i) => i.key), ['model', 'see', 'hear', 'speak', 'bridge', 'memory']);
    assert.equal(report.pass, 6);
    assert.equal(report.total, 6);
    assert.equal(report.info, 0);
    assert.equal(report.message, '自检 6/6 通了');
  });

  it('没收到过耳朵心跳 → 那一项 ok:null（判不了，不算失败）', async () => {
    const { deps } = makeDeps({ earPhase: () => ({ phase: 'idle', at: 0 }) });
    const report = asJson(await run('GET', deps)).obj as Report;
    assert.equal(report.ok, true);
    assert.equal(report.info, 1);
    assert.equal(report.total, 5);
    const hear = report.items.find((i) => i.key === 'hear');
    assert.equal(hear?.ok, null);
    assert.match(String(hear?.detail), /还没收到过耳朵心跳/);
  });

  it('桥没发现 → ok:null 也不算失败；桥在但关着 → ok:false', async () => {
    const none = makeDeps({ refreshBridge: async () => ({ available: false, enabled: false }) });
    const a = asJson(await run('GET', none.deps)).obj as Report;
    assert.equal(a.ok, true);
    assert.equal(a.items.find((i) => i.key === 'bridge')?.ok, null);

    const off = makeDeps({ refreshBridge: async () => ({ available: true, enabled: false }) });
    const b = asJson(await run('GET', off.deps)).obj as Report;
    assert.equal(b.ok, false);
    assert.match(b.message, /桥没通/);
  });

  it('有真失败 → ok:false 且 message 点名哪几项', async () => {
    const { deps } = makeDeps({ voiceAvailable: () => ({ ready: false, reason: { message: '没配嗓子' } }) });
    const report = asJson(await run('GET', deps)).obj as Report;
    assert.equal(report.ok, false);
    assert.match(report.message, /嗓子没通/);
    assert.equal(report.items.find((i) => i.key === 'speak')?.detail, '没配嗓子');
  });
});

describe('自检：看的两条分支', () => {
  it('老路（识图后端）：报「识图后端就绪」', async () => {
    const { deps } = makeDeps();
    const report = asJson(await run('GET', deps)).obj as Report;
    assert.equal(report.items.find((i) => i.key === 'see')?.detail, '识图后端就绪');
  });

  it('合并模式：看对话模型收不收图，不收就点名', async () => {
    const yes = makeDeps({ lookVisionWithChat: () => true, lookModelSeesImages: async () => true });
    const a = asJson(await run('GET', yes.deps)).obj as Report;
    assert.match(String(a.items.find((i) => i.key === 'see')?.detail), /截图直接交给对话模型/);

    const no = makeDeps({ lookVisionWithChat: () => true, lookModelSeesImages: async () => false });
    const b = asJson(await run('GET', no.deps)).obj as Report;
    assert.equal(b.ok, false);
    assert.match(String(b.items.find((i) => i.key === 'see')?.detail), /不收图/);
  });
});

describe('自检：方法与气泡', () => {
  it('GET 不冒气泡，POST 冒一句（6 秒）', async () => {
    const a = makeDeps();
    await run('GET', a.deps);
    assert.deepEqual(a.bubbles, []);
    const b = makeDeps();
    await run('POST', b.deps);
    assert.deepEqual(b.bubbles, ['自检 6/6 通了']);
  });

  it('PUT → 405；不是 self-check → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await run('PUT', deps)).status, 405);
    assert.equal(await run('GET', deps, 'chat'), undefined);
  });

  it('带 trace 时把计数附在响应里，不改变六项自检', async () => {
    const { deps } = makeDeps({ trace: { format: (limit) => `trace total=2 limit=${limit ?? 0}` } });
    const report = asJson(await run('GET', deps)).obj as Record<string, unknown>;
    assert.equal(report.trace, 'trace total=2 limit=8');
    assert.equal(report.total, 6);
  });

  it('探测抛错 → 200+self-check-error（别让自检自己 500）', async () => {
    const { deps } = makeDeps({ todayRounds: async () => { throw new Error('记忆文件读不了'); } });
    const res = asJson(await run('GET', deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'self-check-error', message: '记忆文件读不了' });
  });
});
