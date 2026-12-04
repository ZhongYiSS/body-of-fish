/**
 * 跟宠物互动四条（routes/chat.ts）的行为测试：requirePet 的 surface 只在 POST 校验、`?rounds=` 的边界、
 * POST 的三道文本闸（空 / 全空白 / 超 2000 字）、四条都把异常折成 200+ok:false。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleChatRoutes, VOICE_PREFIX, type ChatRouteDeps } from './chat';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<ChatRouteDeps> = {}) {
  const calls: string[] = [];
  const surfaces: (boolean | undefined)[] = [];
  const deps: ChatRouteDeps = {
    requirePet: (params, _cfg, opts) => {
      surfaces.push(opts?.surface);
      const pet = params.get('pet');
      if (pet === null || pet === '') return { ok: false, res: { kind: 'json', status: 400, obj: { ok: false, reason: 'pet-required' } } };
      if (pet === 'ghost') return { ok: false, res: { kind: 'json', status: 404, obj: { ok: false, reason: 'unknown-pet' } } };
      return { ok: true, petId: pet, conf: { chatMemoryRounds: 7 } };
    },
    cfg: () => ({ main: { chatMemoryRounds: 7 } }),
    memoryRounds: (conf) => Number((conf as { chatMemoryRounds?: number }).chatMemoryRounds ?? 3),
    recentMessages: async (_source, rounds) => {
      calls.push('recent:' + String(rounds));
      return rounds === 0 ? [] : [{ role: 'user', text: '你好' }];
    },
    chat: async (petId, text) => {
      calls.push('chat:' + petId + ':' + text);
      return { ok: true, say: '嗯' };
    },
    lookNow: async () => { calls.push('look'); return { ok: true, text: '看到桌面' }; },
    captureLook: async () => { calls.push('capture'); return { ok: true, shot: 'D:/shot.jpg' }; },
    companionTick: async () => { calls.push('tick'); return { ok: true, tick: 'whisper', temporary: true }; },
    ...over,
  };
  return { deps, calls, surfaces };
}

const U = (rest: string, q = '') => new URL('http://x/dsh-pet-7340/' + rest + q);

describe('/chat 读记忆窗口', () => {
  it('不传 rounds 用配置；传 0 就是空历史', async () => {
    const a = makeDeps();
    const res = asJson(await handleChatRoutes('chat', 'GET', U('chat', '?pet=main'), undefined, a.deps));
    assert.deepEqual(res.obj, { ok: true, messages: [{ role: 'user', text: '你好' }], rounds: 7 });

    const b = makeDeps();
    const zero = asJson(await handleChatRoutes('chat', 'GET', U('chat', '?pet=main&rounds=0'), undefined, b.deps));
    assert.deepEqual(zero.obj, { ok: true, messages: [], rounds: 0 });
    assert.deepEqual(b.calls, ['recent:0']);
  });

  it('?rounds= 的边界：非整数 / 负数 / 超 200 → 200+bad-request；空串当没传', async () => {
    for (const bad of ['abc', '-1', '201', '1.5']) {
      const { deps, calls } = makeDeps();
      const res = asJson(await handleChatRoutes('chat', 'GET', U('chat', '?pet=main&rounds=' + bad), undefined, deps));
      assert.equal(res.status, 200);
      assert.equal((res.obj as { reason: string }).reason, 'bad-request', bad);
      assert.deepEqual(calls, [], bad);
    }
    const { deps } = makeDeps();
    const empty = asJson(await handleChatRoutes('chat', 'GET', U('chat', '?pet=main&rounds='), undefined, deps));
    assert.equal((empty.obj as { rounds: number }).rounds, 7);
  });

  it('GET 不校验 surface，POST 才校验', async () => {
    const a = makeDeps();
    await handleChatRoutes('chat', 'GET', U('chat', '?pet=main'), undefined, a.deps);
    assert.deepEqual(a.surfaces, [false]);
    const b = makeDeps();
    await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: '在吗' }), b.deps);
    assert.deepEqual(b.surfaces, [true]);
  });

  it('requirePet 的应答原样交回（缺 pet / 不认识）', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleChatRoutes('chat', 'GET', U('chat'), undefined, deps)).status, 400);
    assert.equal(asJson(await handleChatRoutes('chat', 'GET', U('chat', '?pet=ghost'), undefined, deps)).status, 404);
  });
});

describe('/chat 说一句', () => {
  it('POST 成功：文本去空白后交给 chat', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: '  在吗  ' }), deps));
    assert.deepEqual(res.obj, { ok: true, say: '嗯' });
    assert.deepEqual(calls, ['chat:main:在吗']);
  });

  it('空 / 全空白 / 超 2000 字 → 200+bad-request，不进生成', async () => {
    const { deps, calls } = makeDeps();
    assert.equal((asJson(await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: '   ' }), deps)).obj as { message: string }).message, '消息为空');
    assert.match(String((asJson(await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: '一'.repeat(2001) }), deps)).obj as { message: string }).message), /限 2000 字/);
    assert.deepEqual(calls, []);
  });

  it('当时的 405：PUT 不认', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleChatRoutes('chat', 'PUT', U('chat', '?pet=main'), '{}', deps)).status, 405);
  });

  it('生成抛错 → 200+generate-error（协议层不 500）', async () => {
    const { deps } = makeDeps({ chat: async () => { throw new Error('模型 502'); } });
    const res = asJson(await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: 'hi' }), deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'generate-error', message: '模型 502' });
  });

  it('请求体不是 JSON → 也折成 generate-error', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), '{oops', deps));
    assert.equal((res.obj as { reason: string }).reason, 'generate-error');
  });
});

describe('/look-now 与 /companion-tick', () => {
  it('/look-now：只认 POST，结果原样回；炸了折 look-error', async () => {
    const a = makeDeps();
    assert.equal(asJson(await handleChatRoutes('look-now', 'GET', U('look-now', '?pet=main'), undefined, a.deps)).status, 405);
    const ok = asJson(await handleChatRoutes('look-now', 'POST', U('look-now', '?pet=main'), undefined, a.deps));
    assert.deepEqual(ok.obj, { ok: true, text: '看到桌面' });

    const boom = makeDeps({ lookNow: async () => { throw new Error('截屏失败'); } });
    const bad = asJson(await handleChatRoutes('look-now', 'POST', U('look-now', '?pet=main'), undefined, boom.deps));
    assert.deepEqual(bad.obj, { ok: false, reason: 'look-error', message: '截屏失败' });
  });

  it('/look-now：held=1 才用按下时那张；旧 hold=0 不认', async () => {
    const seen: unknown[][] = [];
    const { deps } = makeDeps({
      lookNow: async (...args: unknown[]) => {
        seen.push(args);
        return { ok: true };
      },
    });
    await handleChatRoutes('look-now', 'POST', U('look-now', '?pet=main&held=1'), undefined, deps);
    await handleChatRoutes('look-now', 'POST', U('look-now', '?pet=main&hold=0'), undefined, deps);
    await handleChatRoutes('look-now', 'POST', U('look-now', '?pet=main'), undefined, deps);
    assert.deepEqual(seen, [[true], [false], [false]]);
  });

  it('/look-capture：只认 POST，结果原样回；炸了折 look-capture-error', async () => {
    const a = makeDeps();
    assert.equal(asJson(await handleChatRoutes('look-capture', 'GET', U('look-capture', '?pet=main'), undefined, a.deps)).status, 405);
    const ok = asJson(await handleChatRoutes('look-capture', 'POST', U('look-capture', '?pet=main'), '{}', a.deps));
    assert.deepEqual(ok.obj, { ok: true, shot: 'D:/shot.jpg' });

    const boom = makeDeps({ captureLook: async () => { throw new Error('截屏失败'); } });
    const bad = asJson(await handleChatRoutes('look-capture', 'POST', U('look-capture', '?pet=main'), '{}', boom.deps));
    assert.deepEqual(bad.obj, { ok: false, reason: 'look-capture-error', message: '截屏失败' });
  });

  it('/companion-tick：成功回 tick 与 temporary 标记', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleChatRoutes('companion-tick', 'POST', U('companion-tick', '?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, tick: 'whisper', temporary: true });
  });

  it('/companion-tick：没在陪伴就临时起一拍，失败时 reason 缺省为 companion-not-ready', async () => {
    const { deps } = makeDeps({ companionTick: async () => ({ ok: false }) });
    const res = asJson(await handleChatRoutes('companion-tick', 'POST', U('companion-tick', '?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'companion-not-ready', message: undefined });
  });

  it('/companion-tick：抛错折 companion-tick-error；没 pet 时不起拍', async () => {
    const boom = makeDeps({ companionTick: async () => { throw new Error('陪伴没起来'); } });
    const res = asJson(await handleChatRoutes('companion-tick', 'POST', U('companion-tick', '?pet=main'), undefined, boom.deps));
    assert.equal((res.obj as { reason: string }).reason, 'companion-tick-error');

    const { deps, calls } = makeDeps();
    const missing = asJson(await handleChatRoutes('companion-tick', 'POST', U('companion-tick'), undefined, deps));
    assert.equal((missing.obj as { reason: string }).reason, 'pet-required');
    assert.deepEqual(calls, []);
  });
});

describe('四条以外', () => {
  it('→ undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleChatRoutes('say', 'POST', U('say'), '{}', deps), undefined);
  });
});

describe('语音转写前缀（哥哥 m07447）', () => {
  it('voice:true → 正文前贴前缀，并把 voice 透传下去', async () => {
    const seen: { text: string; voice?: boolean }[] = [];
    const { deps } = makeDeps({
      chat: async (_petId, text, opts) => {
        seen.push({ text, voice: opts?.voice });
        return { ok: true };
      },
    });
    await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: '帮我看下这个', voice: true }), deps);
    assert.deepEqual(seen, [{ text: VOICE_PREFIX + '帮我看下这个', voice: true }]);
  });

  it('不带 voice（打字）一个字都不加，voice 不是布尔 true 也不算', async () => {
    const seen: { text: string; opts?: unknown }[] = [];
    const { deps } = makeDeps({
      chat: async (_petId, text, opts) => {
        seen.push({ text, opts });
        return { ok: true };
      },
    });
    await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: '帮我看下这个' }), deps);
    assert.deepEqual(seen, [{ text: '帮我看下这个', opts: undefined }]);
    await handleChatRoutes('chat', 'POST', U('chat', '?pet=main'), JSON.stringify({ text: 'x', voice: 'yes' }), deps);
    assert.equal((seen[1] as { text: string }).text, 'x');
  });
});
