import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpeakLoop, type LoopBubble, type SpeakLoopDeps } from './loop';
import type { SynthCache, SynthClip } from './synth';

const clip = (bytes = 3_000): SynthClip => ({ audio: new Uint8Array(bytes), mime: 'audio/wav' });

interface Trace {
  bubbles: LoopBubble[];
  plays: string[];
  gaps: number;
  ends: number;
  issues: string[];
  notes: string[];
  owners: string[];
  said: string[];
  hints: string[];
  takes: string[];
  synths: string[];
  audios: number[];
  finishes: number;
}

const harness = (opts: {
  sentences: string[];
  clips?: Record<string, SynthClip | null>;
  epoch?: () => number;
  onGap?: () => void;
  onPlay?: (onStart: () => void) => void;
  voiceReady?: boolean;
  warmOf?: (line: string) => Promise<SynthClip | null> | undefined;
}): { deps: SpeakLoopDeps; trace: Trace } => {
  const trace: Trace = {
    bubbles: [], plays: [], gaps: 0, ends: 0, issues: [], notes: [], owners: [], said: [], hints: [], takes: [], synths: [], audios: [], finishes: 0,
  };
  const synth: SynthCache = {
    synth: async (line) => {
      trace.synths.push(line);
      return opts.clips?.[line] ?? null;
    },
    warm: () => {},
    take: (line) => {
      trace.takes.push(line);
      return opts.warmOf?.(line);
    },
  };
  const deps: SpeakLoopDeps = {
    epoch: opts.epoch ?? (() => 1),
    voiceReady: () => opts.voiceReady !== false,
    synth,
    writeBubble: (_petId, _source, bubble) => { trace.bubbles.push(bubble); },
    gap: async () => { trace.gaps += 1; opts.onGap?.(); },
    markEnd: () => { trace.ends += 1; },
    play: async (audio, _mime, onStart) => {
      trace.plays.push(String(audio.byteLength));
      if (opts.onPlay) opts.onPlay(onStart);
      else onStart();
    },
    split: () => opts.sentences,
    audioMs: (audio) => { const ms = audio.byteLength; trace.audios.push(ms); return ms; },
    issue: (line) => { trace.issues.push(line); },
    noteBubble: (line) => { trace.notes.push(line); },
    beforeShow: () => { trace.hints.push('before'); },
    showHint: (line) => { trace.hints.push('show:' + line); },
    claimOwner: (petId, source) => { trace.owners.push(petId + '/' + source); },
    recordSaid: (line) => { trace.said.push(line); },
    finishHint: () => { trace.finishes += 1; },
    tailMs: 2_000,
    memeMs: 4_000,
  };
  return { deps, trace };
};

const spec = (extra: Partial<Parameters<ReturnType<typeof createSpeakLoop>['runText']>[0]> = {}) => ({
  petId: 'main',
  source: 'chat' as const,
  text: '一。二。',
  voice: true,
  ...extra,
});

test('不出声：整段写一个气泡，合成 / 播放 / 间隔都不碰', async () => {
  const { deps, trace } = harness({ sentences: [] });
  const out = await createSpeakLoop(deps).runText(spec({ voice: false, image: 'm.png' }), 1);
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(trace.bubbles, [{ text: '一。二。', image: 'm.png' }]);
  assert.equal(trace.synths.length, 0);
  assert.equal(trace.gaps, 0);
  assert.equal(trace.plays.length, 0);
  assert.equal(trace.finishes, 1, '收尾钩子还得调');
});

test('嗓子没接上：留痕 + 整段写成字，绝不因为没嗓子就吞掉话', async () => {
  const { deps, trace } = harness({ sentences: ['一。'], voiceReady: false });
  const out = await createSpeakLoop(deps).runText(spec(), 1);
  assert.deepEqual(out, { ok: true });
  assert.equal(trace.issues[0], 'synth-skip voice-not-ready pet=main src=chat chars=4 say=一。二。');
  assert.deepEqual(trace.bubbles, [{ text: '一。二。' }]);
});

test('两句：一句一个气泡，按句播、按句记，最后一句挂图', async () => {
  const { deps, trace } = harness({
    sentences: ['你好。', '我在这儿。'],
    clips: { '你好。': clip(1_000), '我在这儿。': clip(2_000) },
  });
  const out = await createSpeakLoop(deps).runText(spec({ image: 'meme.png' }), 1);
  assert.deepEqual(out, { ok: true });
  assert.equal(trace.plays.length, 2);
  assert.equal(trace.gaps, 2, '每一句起念前都要补间隔');
  assert.equal(trace.ends, 2, '念完一句记一次');
  assert.deepEqual(trace.said, ['你好。', '我在这儿。']);
  assert.deepEqual(trace.bubbles, [
    { text: '你好。', duration: 3_000 },
    { image: 'meme.png', imageDuration: 4_000, text: '我在这儿。', duration: 4_000 },
  ]);
  assert.deepEqual(trace.owners, ['main/chat', 'main/chat']);
  assert.equal(trace.finishes, 1);
});

test('首句先取提前合成，后面的句子排在它后面串行合成', async () => {
  const order: string[] = [];
  const { deps, trace } = harness({
    sentences: ['一。', '二。'],
    clips: { '二。': clip(3_000) },
    warmOf: (line) => { order.push('take:' + line); return Promise.resolve(clip(3_000)); },
  });
  await createSpeakLoop(deps).runText(spec(), 1);
  assert.deepEqual(trace.takes, ['一。'], '只有首句去取池子');
  assert.deepEqual(trace.synths, ['二。'], '第二句走真合成');
  assert.equal(trace.plays.length, 2);
});

test('第二句还没轮到代数就变了：整段让位，只播了第一句', async () => {
  let epochNow = 1;
  let gaps = 0;
  const { deps, trace } = harness({
    sentences: ['一。', '二。'],
    clips: { '一。': clip(3_000), '二。': clip(3_000) },
    epoch: () => epochNow,
    // 第一句的间隔不动它，第二句起念前的间隔里来了一句新的
    onGap: () => { gaps += 1; if (gaps === 2) epochNow = 2; },
  });
  const out = await createSpeakLoop(deps).runText(spec(), 1);
  assert.equal(out.ok, false);
  assert.equal(out.interrupted, true);
  assert.equal(trace.plays.length, 1);
  assert.ok(trace.issues.some((line) => line.startsWith('synth-skip superseded-after-gap')), '间隔里被打断要单独留痕');
});

test('气泡写之前代数变了：字不写、卷不记，但这一句仍算念完', async () => {
  let epochNow = 1;
  const { deps, trace } = harness({
    sentences: ['一。'],
    clips: { '一。': clip(3_000) },
    epoch: () => epochNow,
    onPlay: (onStart) => { epochNow = 9; onStart(); },
  });
  const out = await createSpeakLoop(deps).runText(spec(), 1);
  assert.deepEqual(trace.bubbles, []);
  assert.deepEqual(trace.said, []);
  assert.equal(trace.ends, 1);
  assert.ok(trace.notes.some((line) => line.includes('skip superseded')), '让位要留痕');
  assert.equal(out.interrupted, true);
});

test('某句合成失败：写这一句的字，继续念下一句', async () => {
  const { deps, trace } = harness({
    sentences: ['坏。', '好。'],
    clips: { '好。': clip(3_000) },
  });
  const out = await createSpeakLoop(deps).runText(spec(), 1);
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(trace.bubbles, [
    { text: '坏。', duration: 3_000 },
    { text: '好。', duration: 5_000 },
  ]);
  assert.ok(trace.issues.some((line) => line.startsWith('synth-failed')), '合成失败是「有气泡没声音」的头号嫌疑');
  assert.deepEqual(trace.owners, ['main/chat', 'main/chat']);
  assert.deepEqual(trace.said, ['好。'], '失败那句没出声，不进已说卷');
  assert.equal(trace.plays.length, 1, '失败后面的句子必须继续播');
  assert.equal(trace.ends, 1);
});

test('全都合成失败：每句的字都写出来，不再吞掉后半段', async () => {
  const { deps, trace } = harness({ sentences: ['一。', '二。'], clips: {} });
  const out = await createSpeakLoop(deps).runText(spec(), 1);
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(trace.bubbles, [
    { text: '一。', duration: 3_000 },
    { text: '二。', duration: 3_000 },
  ]);
  assert.deepEqual(trace.owners, ['main/chat', 'main/chat']);
  assert.equal(trace.plays.length, 0);
  assert.equal(trace.finishes, 1);
});

test('播放器没回调「开始了」：还是要冒泡（字不能等声音）', async () => {
  const { deps, trace } = harness({ sentences: ['一。'], clips: { '一。': clip(3_000) }, onPlay: () => {} });
  await createSpeakLoop(deps).runText(spec(), 1);
  assert.equal(trace.bubbles.length, 1);
  assert.ok(trace.notes.some((line) => line.startsWith('fallback no-start-callback')));
});

test('真要出声时把音频时长交回去（保底闸要按它重算）', async () => {
  const seen: number[] = [];
  const { deps } = harness({ sentences: ['一。'], clips: { '一。': clip(5_500) } });
  await createSpeakLoop(deps).runText(spec({ onPlayStart: (ms) => seen.push(ms) }), 1);
  assert.deepEqual(seen, [5_500]);
});

test('气泡时长至少 3 秒，短句也留得住', async () => {
  const { deps, trace } = harness({ sentences: ['嗯。'], clips: { '嗯。': clip(100) } });
  await createSpeakLoop(deps).runText(spec(), 1);
  assert.equal(trace.bubbles[0].duration, 3_000);
});
