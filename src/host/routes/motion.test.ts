/**
 * 动作与实况五条（routes/motion.ts）的行为测试：门禁顺序、夹取后的回值、叶子最小形状。
 * 纯逻辑（decideAnim / decidePosition / decideThrow / normalizePoseInput）用真的，只把副作用与门禁换成记录器。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleMotionRoutes, type MotionRouteDeps, type MotionPetOk } from './motion';
import type { RouteResult } from './types';
import type { PoseSnapshot } from '../pose';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

const CFG = { main: { pets: [{ id: 'main', display: 'desktop' }] } };

function makeDeps(over: Partial<MotionRouteDeps> = {}) {
  const calls: string[] = [];
  const leaves: { petId: string; leaf: string; data: unknown }[] = [];
  const deps: MotionRouteDeps = {
    cfg: () => CFG,
    surfaceBlocked: (_cfg, petId) => {
      calls.push('surface:' + petId);
      return null;
    },
    lockBlocked: (petId) => {
      calls.push('lock:' + petId);
      return null;
    },
    requirePet: (params): MotionPetOk | { ok: false; res: RouteResult } => {
      const id = params.get('pet');
      const found = id === 'main' ? { id: 'main', display: 'desktop' } : id === 'mini' ? { id: 'mini', display: 'web' } : undefined;
      if (!found) return { ok: false, res: { kind: 'json', status: 400, obj: { ok: false, reason: 'pet-required' } } };
      return { ok: true, petId: String(found.id), entry: 'main', conf: CFG.main, pet: found };
    },
    writePet: (petId, leaf, data) => {
      calls.push('write:' + leaf);
      leaves.push({ petId, leaf, data });
    },
    createPlayback: (petId, name) => {
      calls.push('playback:' + name);
      return { playbackId: 'pb-1' };
    },
    poseGet: () => undefined,
    poseSet: () => {
      calls.push('poseSet');
    },
    ...over,
  };
  return { deps, calls, leaves };
}

const url = (q = '') => new URL('http://x/dsh-pet-7340/anim' + q);

describe('动作路由', () => {
  it('/anim：非 POST → 405，且不读配置', () => {
    const { deps, calls } = makeDeps({ cfg: () => { throw new Error('不该读配置'); } });
    const res = asJson(handleMotionRoutes('anim', 'GET', url('?pet=main'), undefined, deps));
    assert.equal(res.status, 405);
    assert.deepEqual(calls, []);
  });

  it('/anim：坏 JSON → 400（协议层错误早于一切）', () => {
    const { deps, calls } = makeDeps();
    const res = asJson(handleMotionRoutes('anim', 'POST', url('?pet=main'), '{', deps));
    assert.equal(res.status, 400);
    assert.deepEqual(res.obj, { error: 'invalid JSON body' });
    assert.deepEqual(calls, []);
  });

  it('/anim：name 与 url 都给 → 200 ok:false，门禁一次都不走', () => {
    const { deps, calls } = makeDeps();
    const res = asJson(handleMotionRoutes('anim', 'POST', url('?pet=main'), JSON.stringify({ name: 'walk', url: 'http://a/b.webm' }), deps));
    assert.equal(res.status, 200);
    assert.equal((res.obj as { reason: string }).reason, 'bad-request');
    assert.deepEqual(calls, []);
  });

  it('/anim：没给 pet → pet-required（绝不默认第一只）', () => {
    const { deps, calls } = makeDeps();
    const res = asJson(handleMotionRoutes('anim', 'POST', url(), JSON.stringify({ url: 'http://a/b.webm' }), deps));
    assert.equal((res.obj as { reason: string }).reason, 'pet-required');
    assert.deepEqual(calls, []);
  });

  it('/anim：显示端挡住就先回它，锁门禁连问都不问', () => {
    const { deps, calls, leaves } = makeDeps({
      surfaceBlocked: (_cfg, petId) => {
        calls.push('surface:' + petId);
        return { kind: 'json', status: 200, obj: { ok: false, reason: 'pet-not-displayed' } };
      },
    });
    const res = asJson(handleMotionRoutes('anim', 'POST', url('?pet=main'), JSON.stringify({ url: 'http://a/b.webm' }), deps));
    assert.equal((res.obj as { reason: string }).reason, 'pet-not-displayed');
    assert.deepEqual(calls, ['surface:main']);
    assert.equal(leaves.length, 0);
  });

  it('/anim：被占用挡住就回锁的应答，不建回执也不写叶子', () => {
    const { deps, calls, leaves } = makeDeps({
      lockBlocked: (petId) => {
        calls.push('lock:' + petId);
        return { kind: 'json', status: 409, obj: { ok: false, reason: 'locked' } };
      },
    });
    const res = asJson(handleMotionRoutes('anim', 'POST', url('?pet=main'), JSON.stringify({ url: 'http://a/b.webm' }), deps));
    assert.equal(res.status, 409);
    assert.deepEqual(calls, ['surface:main', 'lock:main']);
    assert.equal(leaves.length, 0);
  });

  it('/anim：url 形态受理 → 建回执 + 叶子带 playbackId，没给 facing 就不带这个字段', () => {
    const { deps, calls, leaves } = makeDeps();
    const res = asJson(handleMotionRoutes('anim', 'POST', url('?pet=main'), JSON.stringify({ url: 'http://a/b.webm' }), deps));
    assert.deepEqual(res.obj, { ok: true, playbackId: 'pb-1' });
    assert.deepEqual(calls, ['surface:main', 'lock:main', 'playback:http://a/b.webm', 'write:anim']);
    assert.deepEqual(leaves[0], { petId: 'main', leaf: 'anim', data: { url: 'http://a/b.webm', playbackId: 'pb-1' } });
  });

  it('/anim：显式给了 facing 才写进叶子', () => {
    const { deps, leaves } = makeDeps();
    handleMotionRoutes('anim', 'POST', url('?pet=main'), JSON.stringify({ url: 'http://a/b.webm', facing: 'left' }), deps);
    assert.deepEqual(leaves[0].data, { url: 'http://a/b.webm', playbackId: 'pb-1', facing: 'left' });
  });

  it('/anim：读配置炸了 → 200 + generate-error（不静默）', () => {
    const { deps } = makeDeps({ cfg: () => { throw new Error('配置坏了'); } });
    const res = asJson(handleMotionRoutes('anim', 'POST', url('?pet=main'), JSON.stringify({ url: 'http://a/b.webm' }), deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'generate-error', message: '配置坏了' });
  });

  it('/position：越界夹取并把实际生效值回给调用方；instant 不带 duration', () => {
    const { deps, leaves } = makeDeps();
    const res = asJson(handleMotionRoutes('position', 'POST', new URL('http://x/position?pet=main'), JSON.stringify({ x: 5, y: -2, mode: 'instant' }), deps));
    assert.deepEqual(res.obj, { ok: true, x: 1, y: 0 });
    assert.deepEqual(leaves[0].data, { x: 1, y: 0, mode: 'instant' });
  });

  it('/position：line 模式缺 duration → bad-request，不写叶子', () => {
    const { deps, leaves } = makeDeps();
    const res = asJson(handleMotionRoutes('position', 'POST', new URL('http://x/position?pet=main'), JSON.stringify({ x: 0.2, y: 0.3, mode: 'line' }), deps));
    assert.equal((res.obj as { reason: string }).reason, 'bad-request');
    assert.equal(leaves.length, 0);
  });

  it('/position：line 模式带 duration 才进叶子', () => {
    const { deps, leaves } = makeDeps();
    handleMotionRoutes('position', 'POST', new URL('http://x/position?pet=main'), JSON.stringify({ x: 0.2, y: 0.3, mode: 'line', duration: 250 }), deps);
    assert.deepEqual(leaves[0].data, { x: 0.2, y: 0.3, mode: 'line', duration: 250 });
  });

  it('/throw：power 必须大于 0，合法才写叶子', () => {
    const { deps, leaves } = makeDeps();
    const bad = asJson(handleMotionRoutes('throw', 'POST', new URL('http://x/throw?pet=main'), JSON.stringify({ angle: 45, power: 0 }), deps));
    assert.equal((bad.obj as { reason: string }).reason, 'bad-request');
    const ok = asJson(handleMotionRoutes('throw', 'POST', new URL('http://x/throw?pet=main'), JSON.stringify({ angle: 45, power: 1.5 }), deps));
    assert.deepEqual(ok.obj, { ok: true });
    assert.deepEqual(leaves[0], { petId: 'main', leaf: 'throw', data: { angle: 45, power: 1.5 } });
  });
});

describe('实况路由', () => {
  it('/pose：只认 GET', () => {
    const { deps } = makeDeps();
    assert.equal(asJson(handleMotionRoutes('pose', 'POST', new URL('http://x/pose?pet=main'), undefined, deps)).status, 405);
  });

  it('/pose：不在桌面显示 → pet-not-displayed 并附实际 display', () => {
    const { deps } = makeDeps();
    const res = asJson(handleMotionRoutes('pose', 'GET', new URL('http://x/pose?pet=mini'), undefined, deps));
    const obj = res.obj as { reason: string; display: string };
    assert.equal(obj.reason, 'pet-not-displayed');
    assert.equal(obj.display, 'web');
  });

  it('/pose：桌面端还没上报过 → pose-unavailable', () => {
    const { deps } = makeDeps();
    const res = asJson(handleMotionRoutes('pose', 'GET', new URL('http://x/pose?pet=main'), undefined, deps));
    assert.equal((res.obj as { reason: string }).reason, 'pose-unavailable');
  });

  it('/pose：有快照就把 petId 与三元组一起摊平回出去', () => {
    const snap: PoseSnapshot = { x: 0.4, y: 0.6, facing: 'right', updatedAt: 123 };
    const { deps } = makeDeps({ poseGet: () => snap });
    const res = asJson(handleMotionRoutes('pose', 'GET', new URL('http://x/pose?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, petId: 'main', x: 0.4, y: 0.6, facing: 'right', updatedAt: 123 });
  });

  it('/pose/report：只认 POST，坏 JSON 400', () => {
    const { deps } = makeDeps();
    assert.equal(asJson(handleMotionRoutes('pose/report', 'GET', new URL('http://x/pose/report?pet=main'), undefined, deps)).status, 405);
    assert.equal(asJson(handleMotionRoutes('pose/report', 'POST', new URL('http://x/pose/report?pet=main'), 'x', deps)).status, 400);
  });

  it('/pose/report：形状不对 → 200 bad-request，不落快照', () => {
    const { deps, calls } = makeDeps();
    const res = asJson(handleMotionRoutes('pose/report', 'POST', new URL('http://x/pose/report?pet=main'), JSON.stringify({ x: 0.5, y: 0.5, facing: 'up' }), deps));
    assert.equal((res.obj as { reason: string }).reason, 'bad-request');
    assert.deepEqual(calls, []);
  });

  it('/pose/report：合法就写进快照', () => {
    const set: unknown[] = [];
    const { deps } = makeDeps({ poseSet: (petId, pose) => { set.push([petId, pose]); } });
    const res = asJson(handleMotionRoutes('pose/report', 'POST', new URL('http://x/pose/report?pet=main'), JSON.stringify({ x: 0.5, y: 0.25, facing: 'left' }), deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(set, [['main', { x: 0.5, y: 0.25, facing: 'left' }]]);
  });

  it('五条以外 → undefined（交下一条路由）', () => {
    const { deps } = makeDeps();
    assert.equal(handleMotionRoutes('chat', 'GET', new URL('http://x/chat'), undefined, deps), undefined);
  });
});
