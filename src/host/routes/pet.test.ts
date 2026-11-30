/**
 * 宠物本体三条（routes/pet.ts）的行为测试：/say 直路、/quit 先回响应再退、/pet-display
 * 的整段替换与「只在写盘成功后发变更信号」。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handlePetRoutes, type PetRouteDeps } from './pet';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const DISPLAY = new Set(['web', 'desktop', 'both', 'none']);

function asJson(res: RouteResult | undefined): Json {
  assert.ok(res !== undefined && res.kind === 'json', '应该回 json');
  return res as Json;
}

interface Rec { events: string[]; written: Record<string, unknown>[] }

function makeDeps(over: Partial<PetRouteDeps> = {}): { deps: PetRouteDeps; rec: Rec } {
  const rec: Rec = { events: [], written: [] };
  const deps: PetRouteDeps = {
    touchUser: () => rec.events.push('touch'),
    speakOnce: async () => ({ ok: true }),
    trayQuit: () => undefined,
    readMerged: () => ({ main: { pets: [{ id: 'main', display: 'web' }, { id: 'other', display: 'both' }] } }),
    findLayer: () => ({
      ok: true,
      layer: { path: 'p.jsonc', dir: '.', existing: { keep: 1 } },
      hit: { entry: 'main', conf: { pets: [{ id: 'main', display: 'web' }, { id: 'other', display: 'both' }] } },
    }),
    saveLayer: (input) => ({ pets: input.pets, keep: 1 }),
    writeLayer: async (layer, clean) => {
      rec.written.push({ path: layer.path, clean });
    },
    configChanged: () => rec.events.push('changed'),
    releaseLock: (petId) => rec.events.push('release:' + petId),
    syncDesktop: () => rec.events.push('sync'),
    ...over,
  };
  return { deps, rec };
}

const body = (o: unknown): string => JSON.stringify(o);

describe('宠物本体三条', () => {
  it('/say：先记用户动作，再开口；成功 200 失败 500', async () => {
    const { deps, rec } = makeDeps();
    const res = asJson(await handlePetRoutes('say', 'POST', undefined, DISPLAY, deps));
    assert.equal(res.status, 200);
    assert.deepEqual(rec.events, ['touch']);
    const bad = makeDeps({ speakOnce: async () => ({ ok: false }) });
    const err = asJson(await handlePetRoutes('say', 'POST', undefined, DISPLAY, bad.deps));
    assert.equal(err.status, 500);
  });

  it('/say：只认 POST', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handlePetRoutes('say', 'GET', undefined, DISPLAY, deps)).status, 405);
  });

  it('/quit：插件模式如实说 unsupported', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handlePetRoutes('quit', 'POST', undefined, DISPLAY, deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'unsupported', message: '只有独立版支持从这里退出' });
  });

  it('/quit：独立版先回响应，50ms 后才真退', async () => {
    let quit = 0;
    const { deps } = makeDeps({ trayQuit: () => () => { quit += 1; } });
    const res = asJson(await handlePetRoutes('quit', 'POST', undefined, DISPLAY, deps));
    assert.deepEqual(res.obj, { ok: true, stopping: true });
    assert.equal(quit, 0, '响应返回时还没退');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(quit, 1);
  });

  it('/pet-display：id 必填、display 必须在白名单里', async () => {
    const { deps } = makeDeps();
    const noId = asJson(await handlePetRoutes('pet-display', 'POST', body({ display: 'none' }), DISPLAY, deps));
    assert.deepEqual((noId.obj as { reason: string }).reason, 'pet-required');
    const badDisplay = asJson(await handlePetRoutes('pet-display', 'POST', body({ id: 'main', display: 'everywhere' }), DISPLAY, deps));
    assert.deepEqual((badDisplay.obj as { reason: string }).reason, 'bad-request');
  });

  it('/pet-display：坏 JSON 才是 400（协议层）', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handlePetRoutes('pet-display', 'POST', '{oops', DISPLAY, deps));
    assert.equal(res.status, 400);
  });

  it('/pet-display：整段替换只换目标那只，写完才发变更信号', async () => {
    const { deps, rec } = makeDeps();
    const res = asJson(await handlePetRoutes('pet-display', 'POST', body({ id: 'main', display: 'desktop' }), DISPLAY, deps));
    assert.equal(res.status, 200);
    const clean = rec.written[0].clean as { pets: { id: string; display: string }[] };
    assert.deepEqual(clean.pets, [
      { id: 'main', display: 'desktop' },
      { id: 'other', display: 'both' },
    ]);
    assert.deepEqual(rec.events, ['changed', 'sync'], '改动信号在写盘之后，且不释放锁');
    assert.ok(res.obj !== undefined);
  });

  it('/pet-display：改成 none 等于用户主动隐藏，要撤掉占用', async () => {
    const { deps, rec } = makeDeps();
    await handlePetRoutes('pet-display', 'POST', body({ id: 'main', display: 'none' }), DISPLAY, deps);
    assert.deepEqual(rec.events, ['changed', 'release:main', 'sync']);
  });

  it('/pet-display：写盘失败时不动版本号、不同步桌面', async () => {
    const { deps, rec } = makeDeps({
      writeLayer: async () => {
        throw new Error('磁盘满了');
      },
    });
    const res = asJson(await handlePetRoutes('pet-display', 'POST', body({ id: 'main', display: 'both' }), DISPLAY, deps));
    assert.deepEqual((res.obj as { reason: string; message: string }).reason, 'generate-error');
    assert.deepEqual(rec.events, []);
  });

  it('/pet-display：找不到这只宠物 → 200 + ok:false（业务口径）', async () => {
    const { deps } = makeDeps({
      findLayer: () => ({ ok: false, reason: 'unknown-pet', message: '没有这只' }),
    });
    const res = asJson(await handlePetRoutes('pet-display', 'POST', body({ id: 'ghost', display: 'web' }), DISPLAY, deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'unknown-pet', message: '没有这只' });
  });

  it('三条都不认领 → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handlePetRoutes('chat', 'POST', '{}', DISPLAY, deps), undefined);
  });
});
