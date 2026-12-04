import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpeakCenter, type ClipRequest, type SayRequest, type SpeakCenterDeps, type SpeakOutcome, type SpeakSpec } from './center';

interface Trace {
  notes: string[];
  issues: string[];
  bubNotes: string[];
  bubbles: { petId: string; text: string; image?: string; duration: number; source: string }[];
  cleared: { petId: string; source: string }[];
  marks: number;
  rolls: number;
  stops: number;
  bumps: number;
  carried: string[];
  taken: number;
  drops: string[];
}

const harness = (opts: {
  text?: (spec: SpeakSpec) => Promise<SpeakOutcome>;
  earMuted?: boolean;
  epoch?: () => number;
  carryText?: string;
  guardMs?: number;
} = {}) => {
  const trace: Trace = { notes: [], issues: [], bubNotes: [], bubbles: [], cleared: [], marks: 0, rolls: 0, stops: 0, bumps: 0, carried: [], taken: 0, drops: [] };
  let epochNow = 1;
  const deps: SpeakCenterDeps = {
    epoch: opts.epoch ?? (() => epochNow),
    bump: () => {
      trace.bumps += 1;
      epochNow += 1;
      return epochNow;
    },
    expireMs: () => 15_000,
    queueMax: () => 3,
    earMuted: () => opts.earMuted === true,
    takeCarry: () => {
      trace.taken += 1;
      return opts.carryText ?? '';
    },
    carry: (text) => { trace.carried.push(text); },
    drop: (spec, _outcome, reason) => { trace.drops.push(spec.key + ':' + reason); },
    textJob: (spec) => (opts.text ? opts.text(spec) : Promise.resolve({ ok: true })),
    stopLoud: () => { trace.stops += 1; },
    markEnd: () => { trace.marks += 1; },
    play: async (_audio, _mime, onStart) => { onStart(); },
    writeBubble: (petId, source, bubble) => { trace.bubbles.push({ petId, source, ...bubble }); },
    clearBubble: (petId, source) => { trace.cleared.push({ petId, source }); },
    noteBubble: (line) => { trace.bubNotes.push(line); },
    audioMs: (audio) => audio.byteLength,
    tailMs: 2_000,
    roll: () => { trace.rolls += 1; },
    issue: (line) => { trace.issues.push(line); },
    note: (line) => { trace.notes.push(line); },
    ...(opts.guardMs === undefined ? {} : { guardMs: () => opts.guardMs ?? 1_000 }),
  };
  return { center: createSpeakCenter(deps), trace, bumpEpoch: () => { epochNow += 1; } };
};

const sayReq = (extra: Partial<SayRequest> = {}): SayRequest => ({ text: '你好', ...extra });
const clip = (bytes = 4_000): Uint8Array => new Uint8Array(bytes);

test('空话直接过：不入队、不合成', async () => {
  const { center, trace } = harness();
  assert.deepEqual(await center.say(sayReq({ text: '   ' })), { ok: true });
  assert.equal(trace.marks, 0);
});

test('在听 / 在想：normal 让路，urgent 照说', async () => {
  const { center, trace } = harness({ earMuted: true });
  assert.deepEqual(await center.say(sayReq()), { ok: false, message: 'ear-busy' });
  assert.equal(trace.marks, 0, '被挡的连开念都不该有');
  assert.deepEqual(await center.say(sayReq({ priority: 'urgent' })), { ok: true });
  assert.equal(trace.marks, 1);
});

test('攒着的话并到这一句前面；urgent 不背旧账', async () => {
  const seen: string[] = [];
  const { center, trace } = harness({
    carryText: '刚才那句',
    text: (spec) => { seen.push(spec.text); return Promise.resolve({ ok: true }); },
  });
  await center.say(sayReq({ text: '新的' }));
  await center.say(sayReq({ text: '手动的', priority: 'urgent' }));
  assert.deepEqual(seen, ['刚才那句 新的', '手动的']);
  assert.equal(trace.taken, 1, 'urgent 不该去取攒着的');
});

test('key 前缀按来路分：manual / look / watch / chat', async () => {
  const keys: string[] = [];
  const { center } = harness({ text: (spec) => { keys.push(spec.key); return Promise.resolve({ ok: true }); } });
  await center.say(sayReq({ priority: 'urgent' }));
  await center.say(sayReq({ priority: 'high' }));
  await center.say(sayReq({ source: 'companion' }));
  await center.say(sayReq());
  assert.deepEqual(keys.map((key) => key.split(':')[0]), ['manual', 'look', 'watch', 'chat']);
});

test('念完：记一次收尾、按 say 换卷、发出去的 Promise 兑现', async () => {
  const { center, trace } = harness();
  assert.deepEqual(await center.say(sayReq()), { ok: true });
  assert.equal(trace.marks, 1);
  assert.equal(trace.rolls, 1);
  assert.ok(trace.notes.some((line) => line.startsWith('start key=chat:1')));
  assert.ok(trace.notes.some((line) => line.startsWith('finish key=chat:1 ok=true')));
});

test('合成一直不回来：保底闸到点强行撒手（不推代数的 stopLoud）', async () => {
  const { center, trace } = harness({ guardMs: 25, text: () => new Promise<SpeakOutcome>(() => {}) });
  const outcome = await center.say(sayReq());
  assert.deepEqual(outcome, { ok: false, message: 'stuck' });
  assert.equal(trace.stops, 1, '卡死要真的闭嘴');
  assert.equal(trace.rolls, 1, '换卷检查照旧（跟改之前一样：每条 say 收尾都查）');
  assert.ok(trace.issues.some((line) => line.startsWith('speak-stuck key=chat:1')));
});

test('念到一半被打断：Promise 以 interrupted 兑现，队列清空', async () => {
  const { center, trace } = harness({ text: () => new Promise<SpeakOutcome>(() => {}) });
  const first = center.say(sayReq());
  const second = center.say(sayReq({ text: '第二句', priority: 'high' }));
  assert.equal(center.busy(), true);
  assert.ok(center.pendingCount() >= 1, '第二句在排队');
  const bumpsBefore = trace.bumps;
  center.interrupt('manual');
  const a = await first;
  const b = await second;
  assert.equal(a.interrupted, true);
  assert.equal(b.interrupted, true);
  assert.equal(trace.bumps, bumpsBefore + 1, '打断要推一代（在途的立刻作废）');
  assert.equal(trace.stops, 1);
  assert.equal(center.busy(), false);
  assert.ok(trace.notes.some((line) => line.startsWith('interrupt reason=manual dropped=2')));
});

test('播一段音频：开始那一刻写气泡（时长 = 音频 + 尾巴，最少 3 秒）', async () => {
  const { center, trace } = harness();
  const req: ClipRequest = { audio: clip(500), mime: 'audio/wav', text: '（陪伴）', bubbleText: ' 窗外下雨了 ', bubbleImage: 'm.png' };
  assert.deepEqual(await center.playClip(req), { ok: true });
  assert.deepEqual(trace.bubbles, [{ petId: 'main', source: 'chat', text: '窗外下雨了', image: 'm.png', duration: 3_000 }]);
  assert.ok(trace.bubNotes.some((line) => line.startsWith('clip-write pet=main chars=5')), '写气泡要留痕');
});

test('碎碎念走中心：不背旧账、带 level=1', async () => {
  const seen: SpeakSpec[] = [];
  const { center, trace } = harness({
    carryText: '旧话',
    text: (spec) => { seen.push(spec); return Promise.resolve({ ok: true }); },
  });
  await center.say(sayReq({ text: '碎碎念', source: 'mutter', level: 1, voice: false }));
  assert.equal(seen[0]?.text, '碎碎念', '碎碎念不该把攒着的话背过来');
  assert.equal(seen[0]?.level, 1);
  assert.equal(trace.taken, 0);
});

test('打断时把正在显示的气泡一起收掉（不留残句）', async () => {
  let release: (() => void) | undefined;
  const { center, trace } = harness({
    text: () => new Promise<SpeakOutcome>((resolve) => { release = () => resolve({ ok: true }); }),
  });
  const pending = center.say(sayReq());
  await Promise.resolve();
  assert.equal(center.busy(), true);
  center.interrupt('manual');
  assert.deepEqual(trace.cleared, [{ petId: 'main', source: 'chat' }]);
  release?.();
  await pending;
});

test('音频够长时气泡时长跟着音频走', async () => {
  const { center, trace } = harness();
  await center.playClip({ audio: clip(9_000), mime: 'audio/wav', text: '长句', bubbleText: '长句' });
  assert.equal(trace.bubbles[0].duration, 11_000);
});

test('收尾表情包只显示短时，不拿整句时长续命', async () => {
  const { center, trace } = harness();
  await center.playClip({
    audio: clip(2_000),
    mime: 'audio/wav',
    text: '长句',
    bubbleText: '长句',
    tailImage: { image: 'm.png', delayMs: 0 },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(trace.bubbles[1]?.image, 'm.png');
  assert.equal(trace.bubbles[1]?.duration, 3_000);
});

test('播完了代数变了：当被打断（气泡照写，但不算说成功）', async () => {
  let epochNow = 1;
  const { center } = harness({ epoch: () => epochNow });
  const req: ClipRequest = { audio: clip(500), mime: 'audio/wav', text: 'x' };
  const pending = center.playClip(req);
  epochNow = 7;
  assert.deepEqual(await pending, { ok: false, interrupted: true });
});

test('clip 不收在听时的普通音频；urgent 直接播', async () => {
  const { center } = harness({ earMuted: true });
  const req: ClipRequest = { audio: clip(500), mime: 'audio/wav', text: 'x', priority: 'low' };
  assert.deepEqual(await center.playClip(req), { ok: false, message: 'ear-busy' });
});

test('active 能拿到正在念的那条（打断 / 卡死要靠它认人）', async () => {
  const { center } = harness({ text: () => new Promise<SpeakOutcome>(() => {}) });
  void center.say(sayReq({ petId: 'pet2' }));
  assert.equal(center.active()?.petId, 'pet2');
  assert.equal(center.busy(), true);
  center.interrupt('shutdown');
  assert.equal(center.busy(), false);
});