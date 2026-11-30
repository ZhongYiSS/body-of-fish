/**
 * 出声模块的两道早退闸（voice/playback.ts）。
 *
 * 干什么：钉住「静音时不出声但气泡照常冒」和「代数过期就不播」这两条——
 *   它们都在 spawn 之前返回，所以能不起播放器就测。
 * 什么时候别用：想看真的响不响、看门狗掐不掐，得走真机 accept（--say / --voice），别在这儿造进程。
 * 常见坑：userRoot 指向临时目录，别写成真用户目录，不然会往 D:\ 里落临时音频。
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPlayback } from './playback.ts';

function makeDeps(over: { speakOn?: boolean; epochNo?: number } = {}) {
  const logs: string[] = [];
  const playback = createPlayback({
    userRoot: mkdtempSync(join(tmpdir(), 'playback-')),
    speakOn: () => over.speakOn ?? true,
    volume: () => 100,
    epochNo: () => over.epochNo ?? 0,
    log: (line) => logs.push(line),
  });
  return { playback, logs };
}

test('静音：不出声，但 onStart 照常回调、日志留一行', async () => {
  const { playback, logs } = makeDeps({ speakOn: false });
  let started = 0;
  await playback.play(new Uint8Array([1, 2, 3]), 'audio/mp3', () => {
    started += 1;
  });
  assert.equal(started, 1, '静音也要回调 onStart，否则气泡永远等不到 show()');
  assert.ok(logs.some((line) => line.includes('play-skip muted')), '静音要留痕');
});

test('代数过期：这条不播，留一行 stale-epoch', async () => {
  const { playback, logs } = makeDeps({ speakOn: true, epochNo: 9 });
  let started = 0;
  await playback.play(new Uint8Array([1]), 'audio/mp3', () => {
    started += 1;
  }, 3);
  assert.equal(started, 0, '过期的句子不该再冒');
  assert.ok(logs.some((line) => line.includes('play-skip stale-epoch epoch=3 now=9')), '过期要留痕');
});

test('stopActive：没在播的时候什么都不做，也不抛', () => {
  const { playback } = makeDeps();
  playback.stopActive();
  playback.healStuck();
  playback.dispose();
});
