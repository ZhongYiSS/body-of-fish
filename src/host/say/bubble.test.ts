import test from 'node:test';
import assert from 'node:assert/strict';
import { createSayBubble, type SayBubbleDeps, type SayEarPhase } from './bubble.ts';
import { createTraceStore } from '../core/trace.ts';

interface WriteCall {
  petId: string;
  payload: Record<string, unknown>;
  path: string;
}

function setup(initialPhase: SayEarPhase = 'idle') {
  const state = { phase: initialPhase, now: 1_000 };
  const written: WriteCall[] = [];
  const cleared: Array<{ petId: string; path: string }> = [];
  const companion: Array<{ petId: string; payload: unknown }> = [];
  const companionCleared: string[] = [];
  const notes: string[] = [];
  const trace = createTraceStore({ now: () => state.now });
  const deps: SayBubbleDeps = {
    writeSay: (petId, payload, path) => {
      written.push({ petId, payload, path });
    },
    clearSay: (petId, path) => {
      cleared.push({ petId, path });
    },
    companionSay: async (petId, payload) => {
      companion.push({ petId, payload });
      return {};
    },
    companionClear: async (petId) => {
      companionCleared.push(petId);
      return {};
    },
    earPhaseNow: () => state.phase,
    now: () => state.now,
    note: (line) => {
      notes.push(line);
    },
    trace,
  };
  return { bubble: createSayBubble(deps), state, written, cleared, companion, companionCleared, notes, trace };
}

test('chat：写 host.chat，并记 say.write', () => {
  const s = setup();
  s.bubble.writeSayBubble('main', 'chat', { text: 'hi', duration: 2_000 });
  assert.deepEqual(s.written, [{ petId: 'main', payload: { text: 'hi', duration: 2_000 }, path: 'host.chat' }]);
  // 叶子写入的 trace 在 core/say-bubble.ts 里记；这一层只负责选路
});

test('listen：只跳过，不写叶子也不发给陪伴服务', () => {
  const s = setup('listen');
  s.bubble.writeSayBubble('main', 'chat', { text: 'hi' });
  assert.equal(s.written.length, 0);
  assert.equal(s.companion.length, 0);
  assert.equal(s.trace.count('say.skip', 'host.ear'), 1);
});

test('companion：交给 bubble.say，不直接写 say 叶子', async () => {
  const s = setup();
  s.bubble.writeSayBubble('main', 'companion', { text: '陪', duration: 3_000 });
  await Promise.resolve();
  assert.deepEqual(s.companion, [{ petId: 'main', payload: { text: '陪', duration: 3_000 } }]);
  assert.equal(s.written.length, 0);
  assert.equal(s.trace.count('say.companion', 'host.companion'), 1);
});

test('占位权：低级别碎碎念让位，高级别和过期后放行', () => {
  const s = setup();
  s.bubble.writeSayBubble('main', 'chat', { text: 'long', duration: 5_000 });

  s.bubble.writeSayNow('main', { text: 'mutter' }, 1);
  assert.equal(s.written.length, 1);
  assert.equal(s.trace.count('say.skip', 'host.guard'), 1);
  assert.match(s.notes[0] ?? '', /skip-now/u);

  s.bubble.writeSayNow('main', { text: 'urgent' }, 3);
  assert.equal(s.written.length, 2);
  assert.equal(s.written[1]?.path, 'host.now');

  s.state.now += 7_000;
  s.bubble.writeSayNow('main', { text: 'later' }, 1);
  assert.equal(s.written.length, 3);
});

test('writeSayBubble：低级别碎碎念同样要给占位让路', () => {
  const s = setup();
  s.bubble.writeSayBubble('main', 'chat', { text: 'long', duration: 5_000 });
  s.bubble.writeSayBubble('main', 'chat', { text: 'mutter', level: 1 });
  assert.equal(s.written.length, 1, '碎碎念不该盖掉刚说的话');
  assert.equal(s.trace.count('say.skip', 'host.guard'), 1);
});

test('收气泡：chat 走 clearSay，companion 走服务，clearMain 收主气泡', async () => {
  const s = setup();
  s.bubble.clearSayBubble('main', 'chat');
  assert.deepEqual(s.cleared, [{ petId: 'main', path: 'host.clear' }]);

  s.bubble.clearSayBubble('main', 'companion');
  await Promise.resolve();
  assert.deepEqual(s.companionCleared, ['main']);

  s.bubble.clearMain();
  assert.deepEqual(s.cleared, [
    { petId: 'main', path: 'host.clear' },
    { petId: 'main', path: 'host.ear-clear' },
  ]);
});
