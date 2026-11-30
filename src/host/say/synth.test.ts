import test from 'node:test';
import assert from 'node:assert/strict';
import { createSynthCache, SYNTH_WARM_TTL_MS, type SynthClip } from './synth';

const clip = (bytes = 3_000): SynthClip => ({ audio: new Uint8Array(bytes), mime: 'audio/wav' });

const make = (opts: {
  results?: (SynthClip | null | Error)[];
  ready?: boolean;
  ttlMs?: number;
  now?: () => number;
  onSpeak?: (text: string) => void;
} = {}) => {
  const notes: string[] = [];
  const issues: string[] = [];
  const results = opts.results ? [...opts.results] : [];
  let calls = 0;
  const cache = createSynthCache({
    speak: async (text) => {
      calls += 1;
      opts.onSpeak?.(text);
      if (results.length === 0) return clip();
      const next = results.shift();
      if (next instanceof Error) throw next;
      return next ?? null;
    },
    ready: () => opts.ready !== false,
    note: (line) => { notes.push(line); },
    issue: (line) => { issues.push(line); },
    ttlMs: opts.ttlMs,
    now: opts.now,
  });
  return { cache, notes, issues, calls: () => calls };
};

test('正常合成一句：一次就好', async () => {
  const { cache, calls } = make();
  const said = await cache.synth('你好');
  assert.equal(said?.audio.byteLength, 3_000);
  assert.equal(calls(), 1);
});

test('第一次抛错：重试一次还来得及', async () => {
  const { cache, calls } = make({ results: [new Error('boom'), clip(4_000)] });
  const said = await cache.synth('你好');
  assert.equal(said?.audio.byteLength, 4_000);
  assert.equal(calls(), 2);
});

test('两次都抛错：当没合成出来（返回 null，不冒泡）', async () => {
  const { cache, calls } = make({ results: [new Error('a'), new Error('b')] });
  assert.equal(await cache.synth('你好'), null);
  assert.equal(calls(), 2);
});

test('合成出来的 wav 太短（单字那种只有文件头）：先留痕，再重试一次', async () => {
  const { cache, issues, calls } = make({ results: [clip(46), clip(46)] });
  assert.equal(await cache.synth('嗯'), null);
  assert.equal(calls(), 2);
  assert.deepEqual(issues, ['synth-thin bytes=46 say=嗯', 'synth-thin bytes=46 say=嗯']);
});

test('嗓子没接上：喊预热也不跑', () => {
  const { cache, notes, calls } = make({ ready: false });
  cache.warm('你好');
  assert.equal(calls(), 0);
  assert.deepEqual(notes, []);
  assert.equal(cache.take('你好'), undefined);
});

test('同一句只预热一次：重复喊不重来', () => {
  const seen: string[] = [];
  const { cache, notes } = make({ onSpeak: (text) => { seen.push(text); } });
  cache.warm('你好');
  cache.warm('你好');
  cache.warm('  ');
  assert.deepEqual(seen, ['你好']);
  assert.equal(notes.length, 1);
  assert.ok(notes[0].startsWith('start chars=2'));
});

test('取货：取到就没了（同一句只享受一次提前合成）', async () => {
  const { cache, notes } = make();
  cache.warm('你好');
  const job = cache.take('你好');
  assert.ok(job !== undefined);
  assert.equal((await job)?.audio.byteLength, 3_000);
  assert.equal(cache.take('你好'), undefined);
  assert.ok(notes.some((line) => line.startsWith('hit waited=')));
  assert.ok(notes.some((line) => line.startsWith('miss chars=2')));
});

test('池子过期：60 秒后的那一句会顺手清掉旧的', () => {
  let now = 1_000;
  const { cache } = make({ now: () => now, ttlMs: 100 });
  cache.warm('旧句');
  now += 200;
  cache.warm('新句');
  assert.equal(cache.take('旧句'), undefined, '过期的不能被取到');
  assert.ok(cache.take('新句') !== undefined);
});

test('默认过期时间是 60 秒', () => {
  assert.equal(SYNTH_WARM_TTL_MS, 60_000);
});
