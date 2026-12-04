/**
 * 说话三条门（routes/voice.ts）的行为测试：/say-loud 空文本 400、找不到宠物 404、
 * 被抢占回 skipped、服务层错按码折状态；/whisper 把手动语义与失败原因透出来。
 * 不出声：playClip / services 都是假的。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleVoiceRoutes, type VoiceRouteDeps, type VoiceClip } from './voice';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;

function asJson(res: RouteResult | undefined): Json {
  assert.ok(res !== undefined && res.kind === 'json', '应该回 json');
  return res as Json;
}

const clip: VoiceClip = { audio: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg' };

interface Rec {
  spoken: string[];
  bubbles: string[];
  played: string[];
  interrupted: string[];
  commands: string[];
  says: string[];
  /** 念出去之后进当天回声的那几句（5.4） */
  remembered: string[];
  /** 交给仲裁中心的那条 clip 请求（气泡 / 尾巴都该在里面） */
  clipReqs: {
    text: string;
    source?: string;
    bubbleText?: string;
    bubbleSource?: string;
    tailImage?: { image: string; delayMs: number };
  }[];
}

function makeDeps(over: Partial<VoiceRouteDeps> = {}): { deps: VoiceRouteDeps; rec: Rec } {
  const rec: Rec = { spoken: [], bubbles: [], played: [], interrupted: [], commands: [], says: [], remembered: [], clipReqs: [] };
  const deps: VoiceRouteDeps = {
    interrupt: (reason) => rec.interrupted.push(reason),
    cfg: () => ({ main: {} }),
    findPet: (_cfg, petId) => (petId === 'main' ? { conf: {}, pet: {} } : undefined),
    requirePet: (params) => {
      const pet = String(params.get('pet') ?? '');
      if (pet === '') return { ok: false, res: { kind: 'json', status: 200, obj: { ok: false, reason: 'pet-required' } } };
      return { ok: true, petId: pet };
    },
    touchUser: () => {},
    rememberSaid: (petId, text) => rec.remembered.push(petId + ':' + text),
    noteCommand: (source, text) => rec.commands.push(source + ':' + text),
    sayLoudLog: () => {},
    services: () => ({
      voice: {
        speak: async (req) => {
          rec.spoken.push(req.text);
          return clip;
        },
      },
      bubble: {
        say: async (req) => {
          rec.bubbles.push(req.text + '@' + String(req.duration));
          return { ok: true };
        },
      },
    }),
    audioMs: () => 1000,
    voiceTailMs: () => 500,
    playClip: async (req) => {
      rec.played.push(req.text);
      rec.clipReqs.push(req);
      req.onStart();
      return {};
    },
    epoch: () => 1,
    pickMeme: () => undefined,
    memeTailDelayMs: () => 1,
    clip: (raw) => raw.slice(0, 150),
    serviceErrorCode: (error) => (error instanceof Error && error.name === 'ServiceError' ? 'not-configured' : 'internal'),
    whisper: async () => ({ ok: true, text: '碎碎念', image: 'meme1' }),
    ...over,
  };
  return { deps, rec };
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const at = (path: string, q = ''): URL => new URL('http://127.0.0.1:3080/dsh-pet-7340/' + path + q);
const post = (text: unknown): string => JSON.stringify({ text });

describe('说话三条门', () => {
  it('/stop-loud：只中断，别的不碰', async () => {
    const { deps, rec } = makeDeps();
    const res = asJson(await handleVoiceRoutes('stop-loud', 'POST', at('stop-loud'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(rec.interrupted, ['user-input']);
  });

  it('/say-loud：空文本/全空白回 400，一个字都不合成', async () => {
    const { deps, rec } = makeDeps();
    const res = asJson(await handleVoiceRoutes('say-loud', 'POST', at('say-loud'), post('   '), deps));
    assert.equal(res.status, 400);
    assert.equal(rec.spoken.length, 0);
  });

  it('/say-loud：宠物不存在回 404（不是 200+ok:false）', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=ghost'), post('念这句'), deps));
    assert.equal(res.status, 404);
  });

  it('/say-loud：念短句 → 过仲裁 → 冒气泡；在听也让路（m24524）', async () => {
    const { deps, rec } = makeDeps();
    const long = '一二三'.repeat(60);
    const res = asJson(await handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post(long), deps));
    assert.equal(res.status, 200);
    assert.equal(res.obj && (res.obj as { ok: boolean }).ok, true);
    assert.equal(rec.spoken[0].length, 150, '只念前 150 字');
    assert.equal(rec.played.length, 1, '必须走仲裁');
    assert.equal(rec.clipReqs.length, 1, '气泡跟着 clip 一起交给中心');
    assert.equal(rec.clipReqs[0]?.bubbleText, rec.spoken[0], '气泡文本就是念出去的那句');
    assert.equal(rec.clipReqs[0]?.bubbleSource, 'chat', 'dsh 的话写主气泡');
    assert.equal(rec.clipReqs[0]?.source, 'dsh');
    assert.deepEqual(rec.commands, ['bridge:' + rec.spoken[0].slice(0, 20)]);
    // 5.4：念出去的那句要进当天回声（不记 = 接入 DSH 期间她的话全漏）
    assert.deepEqual(rec.remembered, ['main:' + rec.spoken[0]], '念出去的短句要记一笔');
  });

  it('/say-loud：表情包作为 clip 尾巴交给中心，不直写', async () => {
    const { deps, rec } = makeDeps({ pickMeme: () => 'C:/memes/abc.png' });
    const res = asJson(await handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('念这句'), deps));
    assert.equal(res.status, 200);
    assert.deepEqual(rec.clipReqs[0]?.tailImage, { image: 'abc', delayMs: 1 });
    assert.equal(rec.says.length, 0, '路由不该再直写气泡');
  });

  it('/say-loud：被更急的一句抢占 → 回 skipped，不冒尾巴表情', async () => {
    const { deps, rec } = makeDeps({ playClip: async () => ({ interrupted: true }) });
    const res = asJson(await handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('念这句'), deps));
    assert.deepEqual(res.obj, { ok: true, skipped: true });
    assert.equal(rec.bubbles.length, 0);
    assert.deepEqual(rec.remembered, [], '被打断 = 没真说出口，不该记账');
  });

  it('/say-loud：服务层说没配好 → 400 且 reason 透出来', async () => {
    const { deps } = makeDeps({
      services: () => ({
        voice: {
          speak: async () => {
            const err = new Error('没有配置嗓子');
            err.name = 'ServiceError';
            throw err;
          },
        },
        bubble: { say: async () => ({ ok: true }) },
      }),
    });
    const res = asJson(await handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('念这句'), deps));
    assert.equal(res.status, 400);
    assert.deepEqual(res.obj, { ok: false, reason: 'not-configured', error: '没有配置嗓子' });
  });

  it('/whisper：pet 没给 → 把 requirePet 的应答原样交回', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleVoiceRoutes('whisper', 'POST', at('whisper'), undefined, deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'pet-required' });
  });

  it('/whisper：成功带上文本与表情', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleVoiceRoutes('whisper', 'POST', at('whisper', '?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, text: '碎碎念', image: 'meme1' });
  });

  it('/whisper：失败原样透出 reason（不再糊成 generate-error）', async () => {
    const { deps } = makeDeps({ whisper: async () => ({ ok: false, reason: 'empty-pool', message: '池子是空的' }) });
    const res = asJson(await handleVoiceRoutes('whisper', 'POST', at('whisper', '?pet=main'), undefined, deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'empty-pool', message: '池子是空的' });
  });

  it('/say-loud：后发那句合成更快，也不许插到先发那句前面（2.14①）', async () => {
    const played: string[] = [];
    const { deps } = makeDeps({
      services: () => ({
        voice: {
          speak: async (req) => {
            // 先发的是长句，合成慢；后发的短句合成快——正是以前会插队的形状。
            if (req.text.startsWith('先发')) await delay(60);
            return clip;
          },
        },
        bubble: { say: async () => ({ ok: true }) },
      }),
      playClip: async (req) => {
        played.push(req.text);
        req.onStart();
        return {};
      },
    });
    const first = handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('先发的那一句长一点'), deps);
    await delay(10);
    const second = handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('后发'), deps);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(asJson(a).status, 200);
    assert.equal(asJson(b).status, 200);
    assert.deepEqual(played, ['先发的那一句长一点', '后发'], '按到达顺序入队，快的等慢的');
  });

  it('/say-loud：先发那句合成失败，也不卡住后一句（票一定交）', async () => {
    const played: string[] = [];
    let calls = 0;
    const { deps } = makeDeps({
      services: () => ({
        voice: {
          speak: async () => {
            calls += 1;
            if (calls === 1) throw new Error('合成炸了');
            return clip;
          },
        },
        bubble: { say: async () => ({ ok: true }) },
      }),
      playClip: async (req) => {
        played.push(req.text);
        req.onStart();
        return {};
      },
    });
    const first = handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('第一句'), deps);
    await delay(5);
    const second = handleVoiceRoutes('say-loud', 'POST', at('say-loud', '?pet=main'), post('第二句'), deps);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(asJson(a).status, 500);
    assert.equal(asJson(b).status, 200);
    assert.deepEqual(played, ['第二句'], '前一句没成，后一句照常念');
  });

  it('三条都不认领 → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleVoiceRoutes('chat', 'POST', at('chat'), '{}', deps), undefined);
  });
});