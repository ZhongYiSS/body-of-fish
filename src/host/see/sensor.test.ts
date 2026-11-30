import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  SENSE_BYTES,
  SenseCancelled,
  createSenseSensor,
  frameScore,
  type SenseDriver,
} from './sensor.ts';

function frame(gray: number): Uint8Array {
  return new Uint8Array(SENSE_BYTES).fill(gray);
}

function fakeDriver(): {
  driver: SenseDriver;
  emit(thumb: Uint8Array, at: number): void;
  fail(message: string): void;
  started(): number;
  stopped(): number;
  captures(): number;
} {
  let onSample: ((thumb: Uint8Array, at: number) => void) | null = null;
  let onError: ((message: string) => void) | null = null;
  let starts = 0;
  let stops = 0;
  let captureCount = 0;
  const driver: SenseDriver = {
    start(nextSample, nextError) {
      starts += 1;
      onSample = nextSample;
      onError = nextError;
    },
    stop() {
      stops += 1;
      onSample = null;
      onError = null;
    },
    async capture() {
      captureCount += 1;
      return Buffer.from('jpeg-bytes');
    },
  };
  return {
    driver,
    emit(thumb, at) {
      onSample?.(thumb, at);
    },
    fail(message) {
      onError?.(message);
    },
    started: () => starts,
    stopped: () => stops,
    captures: () => captureCount,
  };
}

async function withDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'sense-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('frameScore：按变了多少格算面积分，整屏切换满分', () => {
  assert.equal(frameScore(null, frame(0)), 0);
  assert.equal(frameScore(frame(0), frame(0)), 0);
  assert.equal(frameScore(frame(0), frame(255)), 255);

  const half = frame(0);
  half.fill(255, 0, SENSE_BYTES / 2);
  assert.equal(frameScore(frame(0), half), 128);

  // 小于 SENSE_PIXEL_DELTA 的抖动不算变化
  const close = frame(100);
  close.fill(108, 0, 10);
  assert.equal(frameScore(frame(100), close), 0);
});

test('采样：owner 引用计数只起一条流，stop 后迟到样本不进账', async () => {
  await withDir(async (dir) => {
    const fake = fakeDriver();
    let clock = 1_000;
    const sensor = createSenseSensor({ driver: fake.driver, dir, now: () => clock });
    const seen: number[] = [];
    sensor.subscribe((sample) => seen.push(sample.score));

    sensor.acquire('watch');
    assert.equal(fake.started(), 1);
    sensor.acquire('companion');
    assert.equal(fake.started(), 1);

    fake.emit(frame(0), 1_000);
    assert.equal(sensor.latest()?.changed, false);
    fake.emit(frame(255), 2_000);
    assert.equal(sensor.latest()?.score, 255);
    assert.equal(sensor.latest()?.cut, true);
    assert.deepEqual(seen, [0, 255]);
    assert.equal(sensor.status().samples, 2);
    assert.equal(sensor.status().changes, 1);
    assert.equal(sensor.status().cuts, 1);

    sensor.release('watch');
    assert.equal(fake.stopped(), 0);
    sensor.release('companion');
    assert.equal(fake.stopped(), 1);

    // 驱动停流后可能还有一帧在路上：传感器必须当没看见
    fake.emit(frame(0), 3_000);
    assert.equal(sensor.status().samples, 2);
    assert.equal(seen.length, 2);

    fake.fail('流断了');
    assert.equal(sensor.status().streamError, null, '停流后错误不该再记');
    sensor.dispose();
  });
});

test('快照：同一滤镜合并一次抓屏，不同滤镜各抓一次', async () => {
  await withDir(async (dir) => {
    const fake = fakeDriver();
    const sensor = createSenseSensor({ driver: fake.driver, dir });
    fake.emit(frame(0), 1_000);

    const [a, b] = await Promise.all([
      sensor.snapshot('watch', "crop=w='1':h='1':x='0':y='0'"),
      sensor.snapshot('watch', "crop=w='1':h='1':x='0':y='0'"),
    ]);
    assert.equal(fake.captures(), 1);
    assert.equal(a.image.toString(), 'jpeg-bytes');
    assert.equal(a.path, b.path);
    assert.equal((await readFile(a.path)).toString(), 'jpeg-bytes');
    assert.equal(a.thumb.length, SENSE_BYTES);

    await sensor.snapshot('look');
    assert.equal(fake.captures(), 2);
    assert.equal(sensor.status().captures, 2);
    sensor.dispose();
  });
});

test('dispose：在途快照被取消，不会把旧图交给调用方', async () => {
  await withDir(async (dir) => {
    let release: (value: Buffer) => void = () => {};
    const fake = fakeDriver();
    const sensor = createSenseSensor({
      driver: {
        start() {},
        stop() {},
        capture: () => new Promise<Buffer>((resolve) => {
          release = resolve;
        }),
      },
      dir,
    });
    const pending = sensor.snapshot('look');
    sensor.dispose();
    release(Buffer.from('late'));
    await assert.rejects(pending, (error: unknown) => error instanceof SenseCancelled);
  });
});
