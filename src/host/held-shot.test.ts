import assert from 'node:assert/strict';
import test from 'node:test';
import { createHeldShot, HELD_LAMP_TTL_MS, HELD_TTL_MS, type HeldShotDeps, type HeldShotOptions } from './held-shot.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function make(overrides: Partial<HeldShotDeps> = {}, options: HeldShotOptions = {}) {
  let now = 1_000;
  const counts = { lamps: 0, drops: 0 };
  const notes: string[] = [];
  const deps: HeldShotDeps = {
    capture: async () => 'C:/shots/one.jpg',
    now: () => now,
    note: (line) => notes.push(line),
    pushLamp: () => {
      counts.lamps += 1;
    },
    dropLamp: () => {
      counts.drops += 1;
    },
    ...overrides,
  };
  const held = createHeldShot(deps, options);
  return { held, counts, notes, setNow: (value: number) => (now = value) };
}

test('按下成功：亮一次灯、存一张，取走后变 consumed 且不能反复取', async () => {
  const h = make();
  assert.equal(h.held.phase(), 'idle');
  assert.deepEqual(await h.held.begin(), { ok: true, shot: 'C:/shots/one.jpg' });
  assert.equal(h.counts.lamps, 1);
  assert.equal(h.counts.drops, 0);
  assert.equal(h.held.phase(), 'held');
  assert.ok(h.notes.includes('held-shot C:/shots/one.jpg'));

  const held = await h.held.take();
  assert.equal(held?.shot, 'C:/shots/one.jpg');
  assert.equal(held?.description, '');
  assert.equal(held?.attachImage, true);
  assert.equal(h.held.phase(), 'consumed');
  assert.equal(await h.held.take(), null);
  assert.equal(h.counts.drops, 0);
});

test('取走后的 fallback 只记 held-fallback', async () => {
  const h = make();
  await h.held.begin();
  const held = await h.held.take();
  await held?.fallback();
  assert.ok(h.notes.includes('held-fallback'));
});

test('截图返回空串：收灯、begin 失败、take 为空', async () => {
  const h = make({ capture: async () => '' });
  assert.deepEqual(await h.held.begin(), { ok: false, message: '还没截到图' });
  assert.equal(h.counts.lamps, 1);
  assert.equal(h.counts.drops, 1);
  assert.equal(h.held.phase(), 'failed');
  assert.equal(await h.held.take(), null);
});

test('截图抛错：收灯、记下原文、begin 失败', async () => {
  const h = make({ capture: async () => { throw new Error('ddagrab boom'); } });
  assert.deepEqual(await h.held.begin(), { ok: false, message: '还没截到图' });
  assert.equal(h.counts.drops, 1);
  assert.ok(h.notes.includes('held-shot-fail ddagrab boom'));
  assert.equal(h.held.phase(), 'failed');
});

test('截图还在路上时 take 会等它，不会空手回', async () => {
  const gate = deferred<string>();
  const h = make({ capture: () => gate.promise });
  const begin = h.held.begin();
  const take = h.held.take();
  await Promise.resolve();
  gate.resolve('C:/shots/late.jpg');
  assert.deepEqual(await begin, { ok: true, shot: 'C:/shots/late.jpg' });
  assert.equal((await take)?.shot, 'C:/shots/late.jpg');
});

test('超过 TTL：不拿旧画面，记 held-shot-expired', async () => {
  const h = make();
  await h.held.begin();
  h.setNow(1_000 + HELD_TTL_MS + 1);
  assert.equal(await h.held.take(), null);
  assert.ok(h.notes.includes('held-shot-expired'));
  assert.equal(h.held.phase(), 'failed');
});

test('连按两次：旧截图晚到也不覆盖新截图', async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  let calls = 0;
  const h = make({ capture: () => (++calls === 1 ? first.promise : second.promise) });

  const firstRun = h.held.begin();
  const secondRun = h.held.begin();
  assert.equal(h.counts.lamps, 2);

  second.resolve('C:/shots/new.jpg');
  assert.deepEqual(await secondRun, { ok: true, shot: 'C:/shots/new.jpg' });

  first.resolve('C:/shots/old.jpg');
  assert.deepEqual(await firstRun, { ok: false, message: '被新的按下取代' });
  assert.equal((await h.held.take())?.shot, 'C:/shots/new.jpg');
});

test('旧 take 不偷走连按后的新截图', async () => {
  const first = deferred<string>();
  let calls = 0;
  const h = make({ capture: async () => (++calls === 1 ? first.promise : 'C:/shots/new.jpg') });

  const firstRun = h.held.begin();
  const oldTake = h.held.take();
  const secondRun = h.held.begin();
  assert.deepEqual(await secondRun, { ok: true, shot: 'C:/shots/new.jpg' });

  first.resolve('C:/shots/old.jpg');
  assert.deepEqual(await firstRun, { ok: false, message: '被新的按下取代' });
  assert.equal(await oldTake, null);
  assert.equal((await h.held.take())?.shot, 'C:/shots/new.jpg');
});

test('连按两次：旧截图失败也不收新灯', async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  let calls = 0;
  const h = make({ capture: () => (++calls === 1 ? first.promise : second.promise) });

  const firstRun = h.held.begin();
  const secondRun = h.held.begin();
  first.reject(new Error('old boom'));
  assert.deepEqual(await firstRun, { ok: false, message: '被新的按下取代' });
  assert.equal(h.counts.drops, 0);

  second.resolve('C:/shots/new.jpg');
  assert.deepEqual(await secondRun, { ok: true, shot: 'C:/shots/new.jpg' });
  assert.equal((await h.held.take())?.shot, 'C:/shots/new.jpg');
});

test('默认 TTL 与灯寿命保持 120s / 60s', () => {
  assert.equal(HELD_TTL_MS, 120_000);
  assert.equal(HELD_LAMP_TTL_MS, 60_000);
});
