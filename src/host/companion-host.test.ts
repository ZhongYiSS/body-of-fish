import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SHOT_KEEP, createScreenCapture, pruneShots, shotFileName } from './companion-host';
import { SENSE_BYTES, type SenseSensor } from './see/sensor';

const AT = new Date(2026, 10, 27, 2, 35, 12, 7).getTime();

test('截图名带毫秒时间戳，两次同一毫秒也不撞', () => {
  assert.equal(shotFileName(AT, 1), 'look-20261127-023512-007-001.jpg');
  assert.notEqual(shotFileName(AT, 1), shotFileName(AT, 2));
  assert.notEqual(shotFileName(AT, 1), shotFileName(AT + 1, 1));
});

test('截图名按时间可排序（旧的排前面，prune 靠这个）', () => {
  const scrambled = [shotFileName(AT + 2000, 1), shotFileName(AT, 0), shotFileName(AT + 1000, 2)];
  assert.deepEqual(scrambled.slice().sort(), [
    shotFileName(AT, 0),
    shotFileName(AT + 1000, 2),
    shotFileName(AT + 2000, 1),
  ]);
});

test('有传感器时 capture/captureStill 只走 snapshot，不再自己起 ffmpeg', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shots-'));
  const reasons: string[] = [];
  const paths = ['C:/shots/sense-1.jpg', 'C:/shots/sense-2.jpg'];
  let at = 0;
  const sensor: SenseSensor = {
    acquire() {},
    release() {},
    subscribe() {
      return () => {};
    },
    latest: () => null,
    async snapshot(reason = 'snapshot') {
      reasons.push(reason);
      const path = paths[at] ?? paths[paths.length - 1]!;
      at += 1;
      return {
        at: 1_000,
        thumb: new Uint8Array(SENSE_BYTES).fill(7),
        score: 0,
        image: Buffer.from('jpeg'),
        path,
      };
    },
    stop() {},
    dispose() {},
    status: () => ({
      running: true,
      owners: [],
      samples: 0,
      changes: 0,
      cuts: 0,
      captures: 0,
      lastSampleAt: null,
      lastCaptureAt: null,
      lastScore: 0,
      streamError: null,
    }),
  };
  try {
    const capture = createScreenCapture({ dir, sensor });
    const thumb = await capture.capture();
    assert.equal(thumb.length, SENSE_BYTES);
    assert.equal(thumb[0], 7);
    assert.equal(capture.lastShotPath(), 'C:/shots/sense-1.jpg');
    const still = await capture.captureStill();
    assert.equal(still, 'C:/shots/sense-2.jpg');
    assert.equal(capture.lastShotPath(), still);
    assert.deepEqual(reasons, ['companion', 'look']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prune 只留最新几张，别人的文件不碰', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shots-'));
  try {
    writeFileSync(join(dir, 'shot-1.jpg'), 'old');
    writeFileSync(join(dir, 'thumbs-marker.raw'), 'thumb');
    for (let i = 0; i < SHOT_KEEP + 5; i += 1) {
      writeFileSync(join(dir, shotFileName(AT + i * 1000, i)), 'x');
    }
    pruneShots(dir);
    const left = readdirSync(dir).filter((n) => n.startsWith('look-')).sort();
    assert.equal(left.length, SHOT_KEEP);
    // 留的是最新的那些
    assert.equal(left[left.length - 1], shotFileName(AT + (SHOT_KEEP + 4) * 1000, SHOT_KEEP + 4));
    assert.ok(!left.includes(shotFileName(AT, 0)));
    assert.ok(readdirSync(dir).includes('shot-1.jpg'));
    assert.ok(readdirSync(dir).includes('thumbs-marker.raw'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
