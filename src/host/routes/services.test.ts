/**
 * 对外服务五条（routes/services.ts）的行为测试：常驻耳朵的判定、五条的状态码口径、
 * 气泡入参的「跳过 undefined」、念话落 .wav/.mp3 的扩展名跟随。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleServicesRoutes, type ServicesRouteDeps } from './services';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<ServicesRouteDeps> = {}) {
  const calls: string[] = [];
  const bubbles: unknown[] = [];
  const written: { file: string; size: number }[] = [];
  const deps: ServicesRouteDeps = {
    petConf: () => ({ ear: { resident: false } }),
    hasPet: (id) => id === 'main',
    watchRunning: () => false,
    services: () => ({
      snapshot: () => ({ say: null }),
      voice: { speak: async () => ({ audio: new Uint8Array([1, 2, 3]), mime: 'audio/wav' }) },
      eyes: { look: async (input: { image: unknown; prompt?: string }) => { calls.push('look'); return { text: '看到一只猫', backend: 'vision' }; } },
    }) as never,
    writeBubble: (petId, input) => {
      calls.push('bubble:' + petId);
      bubbles.push(input);
    },
    voiceDir: () => 'C:/user/voice',
    mkdirp: (dir) => calls.push('mkdir:' + dir),
    writeFile: (file, data) => {
      calls.push('write:' + file);
      written.push({ file, size: data.length });
    },
    errorCode: (e) => (e as { code?: string }).code ?? 'failed',
    ...over,
  };
  return { deps, calls, bubbles, written };
}

const U = (rest: string, q = '') => new URL('http://x/dsh-pet-7340/' + rest + q);

describe('常驻耳朵的问询', () => {
  it('手动开 / 陪伴开 / 都没开 三种组合都如实回，且带 no-cache', async () => {
    const empty = { ok: true, resident: false, manual: false, watch: false, inputDevice: '', asr: {} };
    const a = asJson(await handleServicesRoutes('services/asr', 'GET', U('services/asr', '?pet=main'), undefined, makeDeps().deps));
    assert.deepEqual(a.obj, empty);
    assert.deepEqual(a.headers, { 'cache-control': 'no-cache, no-store' });

    const manual = makeDeps({ petConf: () => ({ ear: { resident: true, inputDevice: '麦克风 (K3)' }, asr: { mode: 'local', localModel: 'D:/models/whisper-small' } }) });
    assert.deepEqual(asJson(await handleServicesRoutes('services/asr', 'GET', U('services/asr', '?pet=main'), undefined, manual.deps)).obj, {
      ok: true, resident: true, manual: true, watch: false,
      inputDevice: '麦克风 (K3)', asr: { mode: 'local', localModel: 'D:/models/whisper-small' },
    });

    const watch = makeDeps({ watchRunning: () => true });
    assert.deepEqual(asJson(await handleServicesRoutes('services/asr', 'GET', U('services/asr'), undefined, watch.deps)).obj, { ...empty, resident: true, watch: true });
  });

  it('读不到配置就当没开（不 500）；只认 GET', async () => {
    const { deps } = makeDeps({ petConf: () => undefined });
    assert.equal(asJson(await handleServicesRoutes('services/asr', 'GET', U('services/asr'), undefined, deps)).status, 200);
    assert.equal(asJson(await handleServicesRoutes('services/asr', 'POST', U('services/asr'), '{}', deps)).status, 405);
  });
});

describe('对外服务五条', () => {
  it('认不出的 /services/* → undefined（连 hasPet 都不问）', async () => {
    const { deps, calls } = makeDeps({ hasPet: () => { calls.push('hasPet'); return true; } });
    assert.equal(await handleServicesRoutes('services/nope', 'GET', U('services/nope'), undefined, deps), undefined);
    assert.deepEqual(calls, []);
  });

  it('宠物不存在 → 404（五条都先问这个）', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleServicesRoutes('services/snapshot', 'GET', U('services/snapshot', '?pet=ghost'), undefined, deps));
    assert.equal(res.status, 404);
    assert.match(String((res.obj as { error: string }).error), /unknown pet: ghost/);
  });

  it('/services/snapshot：GET 回状态 + no-cache，POST 405', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleServicesRoutes('services/snapshot', 'GET', U('services/snapshot', '?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, state: { say: null } });
    assert.deepEqual(res.headers, { 'cache-control': 'no-cache, no-store' });
    assert.equal(asJson(await handleServicesRoutes('services/snapshot', 'POST', U('services/snapshot'), '{}', deps)).status, 405);
  });

  it('/services/bubble：只带给了的字段（sticky 只有 true 才写，duration 缺省不写）', async () => {
    const { deps, bubbles } = makeDeps();
    const res = asJson(await handleServicesRoutes('services/bubble', 'POST', U('services/bubble', '?pet=main'), JSON.stringify({ text: '  ', image: 'm1', sticky: false }), deps));
    assert.equal(res.status, 200);
    assert.match(String((res.obj as { id: string }).id), /^say-\d+$/);
    assert.deepEqual(bubbles, [{ text: '  ', image: 'm1' }]);
  });

  it('/services/bubble：写气泡抛 busy → 409，reason 与原文都透出', async () => {
    const { deps } = makeDeps({
      writeBubble: () => {
        throw Object.assign(new Error('她正在说'), { code: 'busy' });
      },
    });
    const res = asJson(await handleServicesRoutes('services/bubble', 'POST', U('services/bubble', '?pet=main'), '{}', deps));
    assert.equal(res.status, 409);
    assert.deepEqual(res.obj, { ok: false, reason: 'busy', error: '她正在说' });
  });

  it('/services/bubble：坏 JSON 400，GET 405', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleServicesRoutes('services/bubble', 'POST', U('services/bubble'), '{', deps)).status, 400);
    assert.equal(asJson(await handleServicesRoutes('services/bubble', 'GET', U('services/bubble'), undefined, deps)).status, 405);
  });

  it('/services/voice：wav 落 .wav、mp3 落 .mp3，先建目录再写文件', async () => {
    const wav = makeDeps();
    const resWav = await handleServicesRoutes('services/voice', 'POST', U('services/voice', '?pet=main'), JSON.stringify({ text: '念一句' }), wav.deps);
    assert.ok(resWav !== undefined && resWav.kind === 'file');
    assert.equal((resWav as { contentType: string }).contentType, 'audio/wav');
    assert.match((resWav as { file: string }).file, /\.wav$/);
    assert.equal(wav.calls[0], 'mkdir:C:/user/voice');
    assert.match(wav.calls[1], /^write:/);
    assert.equal(wav.written[0].size, 3);

    const mp3 = makeDeps({
      services: () => ({ voice: { speak: async () => ({ audio: new Uint8Array([9]), mime: 'audio/mpeg' }) } }) as never,
    });
    const resMp3 = await handleServicesRoutes('services/voice', 'POST', U('services/voice', '?pet=main'), JSON.stringify({ text: 'x' }), mp3.deps);
    assert.match((resMp3 as { file: string }).file, /\.mp3$/);
  });

  it('/services/voice：not-configured → 400 且不出文件', async () => {
    const { deps, written } = makeDeps({
      services: () => ({ voice: { speak: async () => { throw Object.assign(new Error('没配嗓子'), { code: 'not-configured' }); } } }) as never,
    });
    const res = asJson(await handleServicesRoutes('services/voice', 'POST', U('services/voice', '?pet=main'), JSON.stringify({ text: 'x' }), deps));
    assert.equal(res.status, 400);
    assert.deepEqual(res.obj, { ok: false, reason: 'not-configured', error: '没配嗓子' });
    assert.equal(written.length, 0);
  });

  it('/services/eyes：没给 image 就用空字节；成功回文本与后端', async () => {
    const seen: unknown[] = [];
    const { deps } = makeDeps({
      services: () => ({ eyes: { look: async (input: { image: unknown }) => { seen.push(input.image); return { text: '一只猫', backend: 'vision' }; } } }) as never,
    });
    const res = asJson(await handleServicesRoutes('services/eyes', 'POST', U('services/eyes', '?pet=main'), JSON.stringify({}), deps));
    assert.deepEqual(res.obj, { ok: true, text: '一只猫', backend: 'vision' });
    assert.ok(seen[0] instanceof Uint8Array);
  });

  it('/services/eyes：识图炸了 → 500 并透出原文', async () => {
    const { deps } = makeDeps({
      services: () => ({ eyes: { look: async () => { throw new Error('接口 502'); } } }) as never,
    });
    const res = asJson(await handleServicesRoutes('services/eyes', 'POST', U('services/eyes', '?pet=main'), JSON.stringify({}), deps));
    assert.equal(res.status, 500);
    assert.deepEqual(res.obj, { ok: false, reason: 'failed', error: '接口 502' });
  });
});
