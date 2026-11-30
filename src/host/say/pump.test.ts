import assert from 'node:assert/strict';
import test from 'node:test';
import { createSayPump, type PumpDeps, type PumpSpec, type SpeakOutcome } from './pump.ts';

interface Spec extends PumpSpec {
  tag?: string;
}

function harness(overrides: Partial<PumpDeps<Spec>> = {}) {
  let clock = 1_000;
  const started: string[] = [];
  const carried: string[] = [];
  const drops: string[] = [];
  const notes: string[] = [];
  let epoch = 0;
  const pump = createSayPump<Spec>({
    now: () => clock,
    expireMs: () => 15_000,
    queueMax: () => 3,
    bumpEpoch: () => {
      epoch += 1;
      return epoch;
    },
    start: (spec) => {
      started.push(spec.key);
    },
    onDrop: (spec, _outcome: SpeakOutcome, reason) => {
      drops.push(spec.key + ':' + reason);
    },
    carry: (text) => {
      carried.push(text);
    },
    note: (line) => {
      notes.push(line);
    },
    ...overrides,
  });
  return {
    pump,
    started,
    carried,
    drops,
    notes,
    tick: (ms: number) => {
      clock += ms;
    },
    epochNow: () => epoch,
  };
}

const say = (key: string, priority: Spec['priority'], text = key, extra: Partial<Spec> = {}): Spec => ({
  key,
  priority,
  kind: 'say',
  text,
  ...extra,
});

test('正经说完一条，下一条才开念；高等级插队先念', async () => {
  const h = harness();
  const first = h.pump.enqueue(say('chat:1', 'normal'));
  assert.deepEqual(h.started, ['chat:1'], '第一条立刻开念');
  const later = h.pump.enqueue(say('chat:2', 'normal'));
  const high = h.pump.enqueue(say('look:3', 'high'));
  assert.equal(h.pump.pendingCount(), 2, '两条在排队');
  h.pump.finish(say('chat:1', 'normal'), { ok: true });
  assert.deepEqual(h.started, ['chat:1', 'look:3'], 'high 插到 normal 前面');
  h.pump.finish(say('look:3', 'high'), { ok: true });
  assert.deepEqual(h.started, ['chat:1', 'look:3', 'chat:2']);
  h.pump.finish(say('chat:2', 'normal'), { ok: true });
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(await later, { ok: true });
  assert.deepEqual(await high, { ok: true });
});

test('排太久的作废，正文并进下一句（不是白丢）', async () => {
  const h = harness();
  void h.pump.enqueue(say('chat:1', 'normal'));
  const stale = h.pump.enqueue(say('watch:2', 'high', '屏幕上有只猫'));
  h.tick(16_000);
  h.pump.finish(say('chat:1', 'normal'), { ok: true });
  assert.deepEqual(h.carried, ['屏幕上有只猫'], '过期的那句被攒进下一句');
  assert.deepEqual(await stale, { ok: false, message: 'expired' });
  assert.deepEqual(h.drops, ['watch:2:expired']);
});

test('replacePrefix：新对话顶掉排着的旧对话，不同前缀不动', async () => {
  const h = harness();
  void h.pump.enqueue(say('chat:1', 'normal'));
  const oldChat = h.pump.enqueue(say('chat:2', 'normal', '旧对话', { replacePrefix: 'chat:' }));
  const watchKeep = h.pump.enqueue(say('watch:3', 'high', '陪伴那句'));
  assert.equal(h.pump.pendingCount(), 2);
  const newChat = h.pump.enqueue(say('chat:4', 'normal', '新对话', { replacePrefix: 'chat:' }));
  assert.equal(h.pump.pendingCount(), 2, '旧对话被顶掉，陪伴那条还在');
  assert.deepEqual(h.drops, ['chat:2:replaced']);
  assert.deepEqual(await oldChat, { ok: false, message: 'replaced' });
  h.pump.finish(say('chat:1', 'normal'), { ok: true });
  assert.deepEqual(h.started, ['chat:1', 'watch:3'], '被顶掉的那条不会再念');
  assert.equal(h.pump.active()?.key, 'watch:3');
  void newChat;
});

test('正在念的时候来的 low 直接不收，不排队', async () => {
  const h = harness();
  void h.pump.enqueue(say('chat:1', 'normal'));
  const low = h.pump.enqueue(say('mumble:2', 'low'));
  assert.deepEqual(await low, { ok: false, message: 'busy-low' });
  assert.equal(h.pump.pendingCount(), 0);
});

test('clear：正在念的和排着的一律作废，Promise 全部兑现', async () => {
  const h = harness();
  const a = h.pump.enqueue(say('chat:1', 'normal'));
  const b = h.pump.enqueue(say('watch:2', 'high'));
  const dropped = h.pump.clear({ ok: false, interrupted: true, message: 'interrupted:manual' });
  assert.equal(dropped, 2);
  assert.deepEqual(await a, { ok: false, interrupted: true, message: 'interrupted:manual' });
  assert.deepEqual(await b, { ok: false, interrupted: true, message: 'interrupted:manual' });
  assert.equal(h.pump.active(), null);
  assert.equal(h.pump.pendingCount(), 0);
});

test('每开念一条都推一代代号（在途的旧活儿据此闭嘴）', async () => {
  const h = harness();
  void h.pump.enqueue(say('chat:1', 'normal'));
  assert.equal(h.epochNow(), 1);
  void h.pump.enqueue(say('chat:2', 'normal'));
  h.pump.finish(say('chat:1', 'normal'), { ok: true });
  assert.equal(h.epochNow(), 2);
});
