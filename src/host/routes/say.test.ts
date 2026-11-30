/**
 * 投喂 / 气泡 / 占用锁三条路由（routes/say.ts）的行为测试。
 * 只钉「请求 → 参数 → 状态码」这一层：门禁顺序、失败口径（200 + ok:false）、surface 只卡取锁。
 * 判定与写叶子由 ../broadcast、../lock、core.say 自己的测试管，这里一律用假 deps。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleSayRoutes, type SayRouteDeps } from './say';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
interface Rec { said: { input: Record<string, unknown>; query: string }[]; cleared: string[]; surfaces: unknown[] }

function asJson(res: RouteResult | undefined): Json {
  assert.ok(res !== undefined && res.kind === 'json', '应该回 json');
  return res as Json;
}

function makeDeps(over: Partial<SayRouteDeps> = {}): { deps: SayRouteDeps; rec: Rec } {
  const rec: Rec = { said: [], cleared: [], surfaces: [] };
  const deps: SayRouteDeps = {
    cfg: () => ({ main: {} }),
    surfaceBlocked: () => null,
    requirePet: (_params, _cfg, opts) => {
      rec.surfaces.push(opts);
      return { ok: true, petId: 'main', entry: 'main', conf: {}, pet: {} };
    },
    decideBubbleClear: () => ({ ok: true, petId: 'main' }),
    clearSayBubble: (petId, source) => {
      rec.cleared.push(petId + ':' + source);
    },
    say: (input, params) => {
      rec.said.push({ input, query: params.toString() });
      return { ok: true };
    },
    earPhase: () => 'idle',
    speakBusy: () => false,
    lockBlocked: () => null,
    lock: {
      acquire: () => ({ ok: true, petId: 'main', lockId: 'lk-1', expiresAt: 123, renewed: false }),
      release: () => ({ ok: true, petId: 'main', released: true }),
    },
    ...over,
  };
  return { deps, rec };
}

const at = (path: string): URL => new URL('http://127.0.0.1:3080/dsh-pet-7340/' + path);

describe('投喂 / 气泡 / 锁路由', () => {
  it('不认识的 rest 交给谁都不管', () => {
    const { deps } = makeDeps();
    assert.equal(handleSayRoutes('ear', 'POST', at('ear'), '{}', deps), undefined);
  });

  it('取锁：不是 POST 回 405', () => {
    const { deps } = makeDeps();
    assert.equal(asJson(handleSayRoutes('lock', 'GET', at('lock'), undefined, deps)).status, 405);
  });

  it('取锁成功：回 lockId 与到期时间', () => {
    const { deps } = makeDeps();
    const res = asJson(handleSayRoutes('lock', 'POST', at('lock?pet=main'), '{}', deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: true, lockId: 'lk-1', petId: 'main', expiresAt: 123 });
  });

  it('撞上别人持有的锁：200 + ok:false + expiresAt 让人知道何时重试', () => {
    const { deps } = makeDeps({
      lock: {
        acquire: () => ({ ok: false, reason: 'locked', message: '已被占用', expiresAt: 999 }),
        release: () => ({ ok: true, petId: 'main', released: true }),
      },
    });
    const res = asJson(handleSayRoutes('lock', 'POST', at('lock?pet=main'), '{}', deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'locked', message: '已被占用', expiresAt: 999 });
  });

  it('释放锁不校验 surface：宠物中途被隐藏也撤得掉', () => {
    const { deps, rec } = makeDeps();
    const res = asJson(handleSayRoutes('lock/release', 'POST', at('lock/release?pet=main'), '{}', deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(rec.surfaces, [{ surface: false }]);
  });

  it('丢了锁要说清是怎么丢的（cause 带回去）', () => {
    const { deps } = makeDeps({
      lock: {
        acquire: () => ({ ok: true, petId: 'main', lockId: 'lk-1', expiresAt: 1, renewed: false }),
        release: () => ({ ok: false, reason: 'lock-lost', cause: 'preempted', message: '被用户接管' }),
      },
    });
    const res = asJson(handleSayRoutes('lock/release', 'POST', at('lock/release?pet=main'), '{}', deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'lock-lost', message: '被用户接管', cause: 'preempted' });
  });

  it('在听的时候谁都不许插嘴：不调 say，直接 ear-busy', () => {
    const { deps, rec } = makeDeps({ earPhase: () => 'listen' });
    const res = asJson(handleSayRoutes('broadcast', 'POST', at('broadcast?pet=main'), JSON.stringify({ text: '喂' }), deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'ear-busy', skipped: true });
    assert.equal(rec.said.length, 0);
  });

  it('投喂：请求翻成 SayInput，pet/surface 从查询串取', () => {
    const { deps, rec } = makeDeps();
    const body = JSON.stringify({ text: '喂一句', duration: 3000 });
    const res = asJson(handleSayRoutes('broadcast', 'POST', at('broadcast?pet=main&surface=main'), body, deps));
    assert.equal(res.status, 200);
    assert.equal(rec.said.length, 1);
    assert.deepEqual(rec.said[0].input, {
      petId: 'main',
      text: '喂一句',
      image: undefined,
      url: undefined,
      duration: 3000,
      anim: undefined,
      surface: 'main',
    });
  });

  it('收气泡：判定不过就回原因，且一个字都不写', () => {
    const { deps, rec } = makeDeps({
      decideBubbleClear: () => ({ ok: false, reason: 'unknown-pet', message: '没有这只' }),
    });
    const res = asJson(handleSayRoutes('bubble/clear', 'POST', at('bubble/clear?pet=ghost'), undefined, deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'unknown-pet', message: '没有这只' });
    assert.equal(rec.cleared.length, 0);
  });

  it('收气泡：走唯一入口 clearSayBubble，来源是 chat', () => {
    const { deps, rec } = makeDeps();
    const res = asJson(handleSayRoutes('bubble/clear', 'POST', at('bubble/clear?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(rec.cleared, ['main:chat']);
  });

  it('requirePet 挡下来时原样把那条应答交回去', () => {
    const { deps } = makeDeps({
      requirePet: () => ({ ok: false, res: { kind: 'json', status: 200, obj: { ok: false, reason: 'pet-required' } } }),
    });
    const res = asJson(handleSayRoutes('lock', 'POST', at('lock'), '{}', deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'pet-required' });
  });
});
