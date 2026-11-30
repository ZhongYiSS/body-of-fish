import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CompanionDeps, CompanionHandle } from '../companion';
import type { LateBubble, LateBubblePending } from '../voice/late';
import { estimateBubbleMs } from '../voice/bubble-time';
import { createCompanionFactory, type CompanionWiringDeps } from './wire';

function harness(overrides: Partial<CompanionWiringDeps> = {}) {
  const calls: string[] = [];
  /** 灯的先后（点灯 / 截屏 / 收灯），只在这条线里用 */
  const marks: string[] = [];
  const written: { text: string; image?: string; duration?: number }[] = [];
  const held: { text: string; image?: string }[] = [];
  const failed: { pending: LateBubblePending | null; reason: string }[] = [];
  const played: { text: string; bubbleText?: string; bubbleImage?: string }[] = [];
  const traces: string[] = [];
  const logs: string[] = [];
  const emitted: { text: string; image?: string }[] = [];
  let pending: LateBubblePending | null = null;
  let speakFails = false;
  let playFails = false;
  let shot: string | undefined = 'C:/shots/a.jpg';

  const late: LateBubble = {
    hold: (text, image) => {
      held.push({ text, ...(image === undefined ? {} : { image }) });
      pending = { text, ...(image === undefined ? {} : { image }) };
      calls.push('hold');
    },
    take: () => {
      const taken = pending;
      pending = null;
      calls.push('take');
      return taken;
    },
    fail: (p, reason) => {
      failed.push({ pending: p, reason });
      calls.push('fail:' + reason);
    },
    clear: () => {
      pending = null;
    },
  };

  let captured: CompanionDeps | undefined;
  const deps: CompanionWiringDeps = {
    capture: async () => {
      marks.push('capture');
      return new Uint8Array([1, 2, 3]);
    },
    hint: () => marks.push('hint'),
    lastShotPath: () => shot,
    live: async () => ({ title: '窗口', line: '他在写代码' }),
    eyes: {
      merged: async () => false,
      ready: () => ({ ready: true }),
      look: async () => ({ text: '看到编辑器' }),
    },
    hold: async () => false,
    handoff: async () => false,
    speakAbout: async () => {},
    system: async () => '人设',
    history: async () => [],
    pool: () => [],
    images: async () => [],
    think: async () => ({ ok: true, text: '在看代码' }),
    remember: () => {},
    bridgeImage: () => {},
    dropStatus: () => {
      marks.push('drop');
    },
    late: () => late,
    bubbleSay: async (input) => {
      written.push({ text: input.text, duration: input.duration, ...(input.image === undefined ? {} : { image: input.image }) });
      calls.push('bubbleSay');
      return { ok: true };
    },
    speak: async () => {
      if (speakFails) throw new Error('合成炸了');
      return new Uint8Array([9, 9]);
    },
    play: async (clip) => {
      played.push({ text: clip.text, ...(clip.bubbleText === undefined ? {} : { bubbleText: clip.bubbleText }), ...(clip.bubbleImage === undefined ? {} : { bubbleImage: clip.bubbleImage }) });
      calls.push('play');
      if (playFails) throw new Error('播放炸了');
    },
    pickMeme: () => 'meme1',
    emit: (text, image) => {
      emitted.push({ text, ...(image === undefined ? {} : { image }) });
      calls.push('emit');
    },
    trace: (line) => {
      traces.push(line);
    },
    log: (line) => {
      logs.push(line);
    },
    create: (d) => {
      captured = d;
      return { start: () => {}, stop: () => {}, tickOnce: async () => 'skipped', status: () => ({ running: false, ticks: 0, idle: 0 }) } as CompanionHandle;
    },
    ...overrides,
  };
  const factory = createCompanionFactory(deps);
  return {
    make: (ctx: { speaks: boolean; voiceReady: boolean }) => factory({ ...ctx, config: {} }),
    captured: () => captured,
    calls,
    marks,
    written,
    held,
    failed,
    played,
    traces,
    logs,
    emitted,
    setShot: (v: string | undefined) => {
      shot = v;
    },
    failSpeak: () => {
      speakFails = true;
    },
    failPlay: () => {
      playFails = true;
    },
  };
}

test('不出声：气泡立刻写出去，emit 先记一笔，不走 late', async () => {
  const h = harness();
  h.make({ speaks: false, voiceReady: true });
  await h.captured()!.bubble!('他在写代码', { image: 'meme1' });
  assert.deepEqual(h.calls, ['emit', 'bubbleSay']);
  assert.deepEqual(h.written, [{ text: '他在写代码', image: 'meme1', duration: 10000 }]);
  assert.deepEqual(h.held, []);
});

test('不出声时气泡按字数补下限：80 字不吃默认 10 秒', async () => {
  const h = harness();
  h.make({ speaks: false, voiceReady: true });
  const text = '这句很长'.repeat(20);
  await h.captured()!.bubble!(text);
  assert.deepEqual(h.written, [{ text, duration: estimateBubbleMs(text) }]);
  assert.equal(estimateBubbleMs(text), 80 * 180 + 3_000);
  assert.deepEqual(h.held, []);
});

test('出声：只记账不写气泡，等播放来取', async () => {
  const h = harness();
  h.make({ speaks: true, voiceReady: true });
  await h.captured()!.bubble!('他在写代码');
  assert.deepEqual(h.calls, ['emit', 'hold']);
  assert.deepEqual(h.written, []);
  assert.deepEqual(h.held, [{ text: '他在写代码' }]);
});

test('嗓子没就绪：不注入 speak/play（不出声也不留失败日志）', () => {
  const h = harness();
  h.make({ speaks: false, voiceReady: false });
  assert.equal(h.captured()!.speak, undefined);
  assert.equal(h.captured()!.play, undefined);
});

test('合成失败：把字补出来再抛', async () => {
  const h = harness();
  h.failSpeak();
  h.make({ speaks: true, voiceReady: true });
  await h.captured()!.bubble!('他说了句话');
  await assert.rejects(() => h.captured()!.speak!('他说了句话'), /合成炸了/u);
  assert.deepEqual(h.failed, [{ pending: { text: '他说了句话' }, reason: 'speak-failed' }]);
});

test('播放成功：气泡字和图都带到喇叭，并留一句「出声完成」', async () => {
  const h = harness();
  h.make({ speaks: true, voiceReady: true });
  await h.captured()!.bubble!('他在写代码', { image: 'meme1' });
  await h.captured()!.play!(new Uint8Array([1, 2, 3, 4]));
  assert.deepEqual(h.played, [{ text: '他在写代码', bubbleText: '他在写代码', bubbleImage: 'meme1' }]);
  assert.ok(h.traces.includes('[companion] 出声完成 4 字节'));
});

test('播放失败：字补上再抛', async () => {
  const h = harness();
  h.failPlay();
  h.make({ speaks: true, voiceReady: true });
  await h.captured()!.bubble!('他在写代码');
  await assert.rejects(() => h.captured()!.play!(new Uint8Array([1])), /播放炸了/u);
  assert.deepEqual(h.failed, [{ pending: { text: '他在写代码' }, reason: 'play-failed' }]);
});

test('没有截图路径：这一拍不说话，只留痕', async () => {
  const h = harness();
  h.setShot(undefined);
  h.make({ speaks: false, voiceReady: false });
  assert.equal(await h.captured()!.look!(new Uint8Array(), '随便'), '');
  assert.ok(h.traces.includes('[look] 没有截图路径（capture 没落盘？）'));
});

test('log：两路都写（debugTrace 带前缀、console 原样）', () => {
  const h = harness();
  h.make({ speaks: false, voiceReady: false });
  h.captured()!.log!('这一拍没变');
  assert.deepEqual(h.traces, ['[companion] 这一拍没变']);
  assert.deepEqual(h.logs, ['这一拍没变']);
});

test('定时一眼看也亮【在看】：先点灯（早于截屏），这一拍结束再撤', async () => {
  // 【汐儿 · 11-27】以前只有手动一眼看点灯，定时的整轮不声不响——哥哥看到的「偷看时一声不响」。
  const h = harness();
  h.make({ speaks: false, voiceReady: false });
  await h.captured()!.capture!();
  await h.captured()!.look!(new Uint8Array([1]), '随便');
  // 进门点灯 → 截屏 → （看的时候再兜一次）→ 这一拍最后收灯
  assert.deepEqual(h.marks, ['hint', 'capture', 'hint', 'drop'], '点灯要在截屏之前，收灯要在这一拍最后');
});

test('pickMeme / capture 都透传宿主', async () => {
  const h = harness();
  h.make({ speaks: false, voiceReady: false });
  assert.equal(h.captured()!.pickMeme!(), 'meme1');
  assert.deepEqual([...(await h.captured()!.capture!())], [1, 2, 3]);
});
