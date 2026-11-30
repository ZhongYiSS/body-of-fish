import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SENSE_BYTES, type SenseSample, type SenseSensor, type SenseSnapshot } from '../see/sensor';
import type { WatchSheetMeta } from '../watch-mode';
import { createSenseWatch } from './sense.ts';

function sample(at: number, score: number, extra: Partial<SenseSample> = {}): SenseSample {
  return {
    at,
    thumb: new Uint8Array(SENSE_BYTES),
    score,
    changed: score > 0,
    cut: false,
    ...extra,
  };
}

function fakeSensor(): {
  sensor: SenseSensor;
  emit(sample: SenseSample): void;
  owners: string[];
  filters: Array<string | undefined>;
  sheets: Array<{ image: Buffer; meta: WatchSheetMeta }>;
  deferred(): { resolve(): void };
} {
  const listeners = new Set<(sample: SenseSample) => void>();
  const owners: string[] = [];
  const filters: Array<string | undefined> = [];
  const sheets: Array<{ image: Buffer; meta: WatchSheetMeta }> = [];
  let pending: Array<() => void> = [];
  let latest: SenseSample | null = null;
  let hold = false;
  const sensor: SenseSensor = {
    acquire(owner) {
      owners.push(owner);
    },
    release(owner) {
      const at = owners.indexOf(owner);
      if (at >= 0) owners.splice(at, 1);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    latest: () => latest,
    async snapshot(_reason, filter) {
      filters.push(filter);
      if (!hold) return snap();
      await new Promise<void>((resolve) => pending.push(resolve));
      return snap();
    },
    stop() {},
    dispose() {},
    status() {
      return {
        running: owners.length > 0,
        owners,
        samples: 0,
        changes: 0,
        cuts: 0,
        captures: 0,
        lastSampleAt: null,
        lastCaptureAt: null,
        lastScore: 0,
        streamError: null,
      };
    },
  };
  const snap = (): SenseSnapshot => ({
    at: latest?.at ?? 0,
    thumb: latest?.thumb ?? new Uint8Array(SENSE_BYTES),
    score: latest?.score ?? 0,
    image: Buffer.from('watch-jpeg'),
    path: 'C:/tmp/sense.jpg',
  });
  return {
    sensor,
    emit(next) {
      latest = next;
      for (const fn of listeners) fn(next);
    },
    owners,
    filters,
    sheets,
    deferred() {
      hold = true;
      return {
        resolve() {
          const wait = pending;
          pending = [];
          hold = false;
          for (const fn of wait) fn();
        },
      };
    },
  };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function makeWatch(options: {
  now: () => number;
  crop?: boolean;
  onStillStop?: () => void;
}): Promise<{
  fake: ReturnType<typeof fakeSensor>;
  watch: ReturnType<typeof createSenseWatch>;
  sheets: Array<{ image: Buffer; meta: WatchSheetMeta }>;
}> {
  const fake = fakeSensor();
  const sheets: Array<{ image: Buffer; meta: WatchSheetMeta }> = [];
  const watch = createSenseWatch({
    sensor: fake.sensor,
    now: options.now,
    ...(options.crop === true
      ? {
          cropTarget: () => ({
            rect: { x: 100, y: 100, w: 800, h: 600 },
            screenW: 2560,
            screenH: 1600,
          }),
        }
      : {}),
    ...(options.onStillStop === undefined ? {} : { onStillStop: options.onStillStop }),
    onSheet: async (image, meta) => {
      sheets.push({ image, meta });
    },
    log: () => {},
  });
  return { fake, watch, sheets };
}

test('第一张：开跑 20 秒交一张，meta 是 first/单张/整屏', async () => {
  let clock = 1_000;
  const { fake, watch, sheets } = await makeWatch({ now: () => clock });
  watch.start('normal');
  assert.deepEqual(fake.owners, ['watch']);

  clock = 20_000;
  fake.emit(sample(clock, 0));
  await flush();
  assert.equal(sheets.length, 0, '还没到 20 秒');

  clock = 21_000;
  fake.emit(sample(clock, 0));
  await flush();
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0]?.meta.reason, 'first');
  assert.equal(sheets[0]?.meta.kind, 'single');
  assert.equal(sheets[0]?.meta.cropped, false);
  assert.deepEqual(sheets[0]?.meta.offsetsSec, [0]);
  assert.equal(sheets[0]?.meta.index, 1);
  assert.equal(sheets[0]?.image.toString(), 'watch-jpeg');
  assert.equal(watch.status().delivered, 1);

  watch.stop();
  assert.deepEqual(fake.owners, []);
});

test('切点：受档位最短间隔约束，1fps 下不会一秒一张', async () => {
  let clock = 1_000;
  const { fake, watch, sheets } = await makeWatch({ now: () => clock });
  watch.start('normal');

  clock = 10_000;
  fake.emit(sample(clock, 100, { cut: true }));
  await flush();
  assert.equal(sheets.length, 0, '距上次交付不到 15 秒');

  clock = 16_000;
  fake.emit(sample(clock, 100, { cut: true }));
  await flush();
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0]?.meta.reason, 'cut');
  assert.equal(sheets[0]?.meta.score, 100);
  watch.stop();
});

test('累计变化：轻变化攒够积分，过了最短间隔才出图', async () => {
  let clock = 1_000;
  const { fake, watch, sheets } = await makeWatch({ now: () => clock });
  watch.start('normal');

  for (const at of [2_000, 3_000, 4_000, 5_000]) {
    clock = at;
    fake.emit(sample(at, 10));
  }
  await flush();
  assert.equal(sheets.length, 0, '积分够了但还没过 15 秒');

  clock = 16_000;
  fake.emit(sample(clock, 0, { changed: false }));
  await flush();
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0]?.meta.reason, 'mark');
  watch.stop();
});

test('兜底：交付后画面变过一次又静下来，floorSec 才出第二张', async () => {
  let clock = 1_000;
  const { fake, watch, sheets } = await makeWatch({ now: () => clock });
  watch.start('normal');

  clock = 21_000;
  fake.emit(sample(clock, 0));
  await flush();
  assert.equal(sheets.length, 1, 'first');

  clock = 25_000;
  fake.emit(sample(clock, 10));
  await flush();
  assert.equal(sheets.length, 1, '累计还没到 20');

  clock = 70_000;
  fake.emit(sample(clock, 0, { changed: false }));
  await flush();
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1]?.meta.reason, 'floor');
  watch.stop();
});

test('窗口裁剪：cropTarget 变成同一趟 ffmpeg 的 crop 滤镜', async () => {
  let clock = 1_000;
  const { fake, watch, sheets } = await makeWatch({ now: () => clock, crop: true });
  watch.start('normal');
  clock = 21_000;
  fake.emit(sample(clock, 0));
  await flush();
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0]?.meta.cropped, true);
  assert.match(fake.filters[0] ?? '', /^crop=w='min\(/);
  watch.stop();
});

test('取消：出图途中 stop，快照回来后不许再交给 onSheet', async () => {
  let clock = 1_000;
  const { fake, watch, sheets } = await makeWatch({ now: () => clock });
  const hold = fake.deferred();
  watch.start('normal');

  clock = 21_000;
  fake.emit(sample(clock, 100, { cut: true }));
  await flush();
  assert.equal(fake.filters.length, 1, '已经发起快照');

  watch.stop();
  hold.resolve();
  await flush();
  assert.equal(sheets.length, 0);
});
